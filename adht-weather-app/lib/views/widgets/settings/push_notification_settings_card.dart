import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../../core/constants/app_colors.dart';
import '../../../core/constants/app_dimensions.dart';
import '../../../data/network/push_notification_service.dart';
import '../../../providers/push_notification_provider.dart';

/// Bật/tắt nhận cảnh báo đẩy trên **điện thoại này**.
/// Khác với "Auto Alert" (cấu hình `auto_warning` của trạm).
class PushNotificationSettingsCard extends ConsumerWidget {
  const PushNotificationSettingsCard({super.key});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final theme = Theme.of(context);
    final state = ref.watch(pushNotificationProvider);
    final notifier = ref.read(pushNotificationProvider.notifier);
    final status = PushSettingsStatus.from(state);
    final busy = state.subscription == PushSubscriptionStatus.syncing;

    return Card(
      elevation: 1,
      shape: RoundedRectangleBorder(
        borderRadius: BorderRadius.circular(AppDimensions.radiusLg),
      ),
      child: Padding(
        padding: const EdgeInsets.all(AppDimensions.spaceMd),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            SwitchListTile(
              contentPadding: EdgeInsets.zero,
              secondary: Container(
                padding: const EdgeInsets.all(AppDimensions.spaceSm),
                decoration: BoxDecoration(
                  color: status.color.withValues(alpha: 0.12),
                  shape: BoxShape.circle,
                ),
                child: Icon(status.icon, color: status.color, size: AppDimensions.iconMd),
              ),
              title: const Text(
                'Nhận cảnh báo đẩy',
                style: TextStyle(fontWeight: FontWeight.w600, fontSize: 15),
              ),
              subtitle: Text(
                status.message,
                style: theme.textTheme.bodySmall?.copyWith(color: status.color),
              ),
              value: state.enabled == true,
              onChanged: (!state.supported || !state.initialized || busy)
                  ? null
                  : notifier.setEnabled,
            ),
            if (status.action != PushSettingsAction.none)
              Align(
                alignment: Alignment.centerLeft,
                child: TextButton.icon(
                  onPressed: status.action == PushSettingsAction.openSettings
                      ? notifier.openSystemSettings
                      : notifier.retrySync,
                  icon: Icon(
                    status.action == PushSettingsAction.openSettings
                        ? Icons.settings_rounded
                        : Icons.refresh_rounded,
                    size: AppDimensions.iconSm,
                  ),
                  label: Text(
                    status.action == PushSettingsAction.openSettings
                        ? 'Mở cài đặt thông báo Android'
                        : 'Thử lại',
                  ),
                ),
              ),
            const SizedBox(height: AppDimensions.spaceXs),
            Text(
              'Áp dụng cho điện thoại này và nhận cảnh báo của mọi trạm. '
              'Khác với "Auto Alert" — cấu hình cho trạm có tự sinh cảnh báo hay không.',
              style: theme.textTheme.labelSmall,
            ),
          ],
        ),
      ),
    );
  }
}

enum PushSettingsAction { none, openSettings, retry }

/// Diễn giải trạng thái push thành nội dung hiển thị (tách riêng để dễ test).
class PushSettingsStatus {
  final String message;
  final IconData icon;
  final Color color;
  final PushSettingsAction action;

  const PushSettingsStatus(this.message, this.icon, this.color, this.action);

  factory PushSettingsStatus.from(PushNotificationState state) {
    if (!state.supported) {
      return const PushSettingsStatus(
        'Chỉ hỗ trợ trên ứng dụng Android.',
        Icons.notifications_off_rounded,
        AppColors.textMutedLight,
        PushSettingsAction.none,
      );
    }
    if (state.enabled == false &&
        state.subscription != PushSubscriptionStatus.unsubscribed) {
      if (state.subscription == PushSubscriptionStatus.failed) {
        return const PushSettingsStatus(
          'Chưa hủy được đăng ký. Điện thoại có thể vẫn nhận thông báo.',
          Icons.sync_problem_rounded,
          AppColors.warning,
          PushSettingsAction.retry,
        );
      }
      return const PushSettingsStatus(
        'Đang chờ hủy đăng ký cảnh báo...',
        Icons.sync_rounded,
        AppColors.primaryLight,
        PushSettingsAction.none,
      );
    }
    if (state.enabled != true) {
      return const PushSettingsStatus(
        'Đang tắt — điện thoại này sẽ không nhận cảnh báo.',
        Icons.notifications_off_rounded,
        AppColors.textMutedLight,
        PushSettingsAction.none,
      );
    }
    if (state.permission == PushPermissionStatus.denied) {
      return const PushSettingsStatus(
        'Android đang chặn thông báo của ứng dụng nên chưa hiện được cảnh báo.',
        Icons.notifications_paused_rounded,
        AppColors.warning,
        PushSettingsAction.openSettings,
      );
    }
    if (state.permission == PushPermissionStatus.unknown) {
      if (state.subscription == PushSubscriptionStatus.syncing) {
        return const PushSettingsStatus(
          'Đang kiểm tra quyền thông báo Android...',
          Icons.sync_rounded,
          AppColors.primaryLight,
          PushSettingsAction.none,
        );
      }
      return const PushSettingsStatus(
        'Chưa xác định được quyền thông báo Android.',
        Icons.notifications_paused_rounded,
        AppColors.warning,
        PushSettingsAction.retry,
      );
    }
    switch (state.subscription) {
      case PushSubscriptionStatus.syncing:
      case PushSubscriptionStatus.idle:
      case PushSubscriptionStatus.unsubscribed:
        return const PushSettingsStatus(
          'Đang đăng ký nhận cảnh báo...',
          Icons.sync_rounded,
          AppColors.primaryLight,
          PushSettingsAction.none,
        );
      case PushSubscriptionStatus.failed:
        return const PushSettingsStatus(
          'Chưa đăng ký được (có thể do mất mạng). Sẽ tự thử lại khi mở lại ứng dụng.',
          Icons.sync_problem_rounded,
          AppColors.warning,
          PushSettingsAction.retry,
        );
      case PushSubscriptionStatus.subscribed:
        return const PushSettingsStatus(
          'Đang nhận cảnh báo từ tất cả các trạm.',
          Icons.notifications_active_rounded,
          AppColors.success,
          PushSettingsAction.none,
        );
    }
  }
}
