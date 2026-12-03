import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../../core/constants/app_dimensions.dart';
import '../../../core/utils/date_time_formatter.dart';
import '../../../data/models/push_alert_message.dart';
import '../../../providers/push_notification_provider.dart';
import 'push_alert_style.dart';

/// Lớp phủ toast cảnh báo khi app đang mở: nổi đè lên nội dung (không đẩy layout),
/// ẩn khi chạm, vuốt lên hoặc sau [autoHideAfter]. Tin vẫn còn trong danh sách ở nút chuông.
class PushAlertToastOverlay extends ConsumerStatefulWidget {
  static const Duration autoHideAfter = Duration(seconds: 8);

  const PushAlertToastOverlay({super.key});

  @override
  ConsumerState<PushAlertToastOverlay> createState() => _PushAlertToastOverlayState();
}

class _PushAlertToastOverlayState extends ConsumerState<PushAlertToastOverlay> {
  Timer? _hideTimer;

  @override
  void dispose() {
    _hideTimer?.cancel();
    super.dispose();
  }

  void _dismiss(PushAlertMessage alert) {
    ref.read(pushNotificationProvider.notifier).dismissToast(expectedAlert: alert);
  }

  @override
  Widget build(BuildContext context) {
    ref.listen<PushAlertMessage?>(
      pushNotificationProvider.select((s) => s.toastAlert),
      (_, next) {
        _hideTimer?.cancel();
        if (next != null) {
          _hideTimer = Timer(PushAlertToastOverlay.autoHideAfter, () => _dismiss(next));
        }
      },
    );
    final alert = ref.watch(pushNotificationProvider.select((s) => s.toastAlert));

    return Align(
      alignment: Alignment.topCenter,
      child: SafeArea(
        child: Padding(
          padding: const EdgeInsets.symmetric(
            horizontal: AppDimensions.spaceMd,
            vertical: AppDimensions.spaceSm,
          ),
          child: AnimatedSwitcher(
            duration: const Duration(milliseconds: 250),
            transitionBuilder: (child, animation) => FadeTransition(
              opacity: animation,
              child: SlideTransition(
                position: Tween(begin: const Offset(0, -0.4), end: Offset.zero).animate(animation),
                child: child,
              ),
            ),
            child: alert == null
                ? const SizedBox.shrink()
                : Dismissible(
                    key: ObjectKey(alert),
                    direction: DismissDirection.up,
                    onDismissed: (_) => _dismiss(alert),
                    child: PushAlertToast(alert: alert, onTap: () => _dismiss(alert)),
                  ),
          ),
        ),
      ),
    );
  }
}

/// Thẻ toast gọn: icon, tiêu đề + giờ, nội dung tối đa 2 dòng.
class PushAlertToast extends StatelessWidget {
  final PushAlertMessage alert;
  final VoidCallback onTap;

  const PushAlertToast({super.key, required this.alert, required this.onTap});

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    return Semantics(
      liveRegion: true,
      button: true,
      hint: 'Chạm để ẩn',
      child: Material(
        color: theme.colorScheme.surfaceContainerHigh,
        elevation: AppDimensions.elevationMedium,
        shadowColor: Colors.black.withValues(alpha: 0.25),
        borderRadius: BorderRadius.circular(AppDimensions.radiusLg),
        clipBehavior: Clip.antiAlias,
        child: InkWell(
          onTap: onTap,
          child: Padding(
            padding: const EdgeInsets.all(AppDimensions.spaceSm + AppDimensions.spaceXs),
            child: Row(
              children: [
                PushAlertIcon(type: alert.type),
                const SizedBox(width: AppDimensions.spaceSm + AppDimensions.spaceXs),
                Expanded(
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    mainAxisSize: MainAxisSize.min,
                    children: [
                      Row(
                        children: [
                          Expanded(
                            child: Text(
                              alert.title,
                              maxLines: 1,
                              overflow: TextOverflow.ellipsis,
                              style: theme.textTheme.titleSmall?.copyWith(fontWeight: FontWeight.w700),
                            ),
                          ),
                          const SizedBox(width: AppDimensions.spaceSm),
                          Text(
                            DateTimeFormatter.formatTime(alert.receivedAt),
                            style: theme.textTheme.labelSmall,
                          ),
                        ],
                      ),
                      const SizedBox(height: AppDimensions.space2xs),
                      Text(
                        alert.body,
                        maxLines: 2,
                        overflow: TextOverflow.ellipsis,
                        style: theme.textTheme.bodySmall,
                      ),
                    ],
                  ),
                ),
              ],
            ),
          ),
        ),
      ),
    );
  }
}
