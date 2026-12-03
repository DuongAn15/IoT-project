import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../../core/constants/app_dimensions.dart';
import '../../../core/utils/date_time_formatter.dart';
import '../../../data/models/push_alert_message.dart';
import '../../../data/models/station_info.dart';
import '../../../providers/device_settings_provider.dart';
import '../../../providers/push_notification_provider.dart';
import '../../../providers/station_catalogue_provider.dart';
import 'push_alert_style.dart';

/// Nút chuông ở header: chấm đỏ khi có tin chưa xem; bấm mở danh sách tin trong phiên.
/// Ẩn trên nền tảng không hỗ trợ push.
class PushAlertBellButton extends ConsumerWidget {
  const PushAlertBellButton({super.key});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final supported = ref.watch(pushNotificationProvider.select((s) => s.supported));
    if (!supported) return const SizedBox.shrink();
    final unread = ref.watch(pushNotificationProvider.select((s) => s.unreadCount));

    return IconButton(
      tooltip: unread > 0 ? 'Cảnh báo vừa nhận ($unread mới)' : 'Cảnh báo vừa nhận',
      visualDensity: VisualDensity.compact,
      icon: Badge(
        isLabelVisible: unread > 0,
        smallSize: 8,
        child: Icon(
          unread > 0 ? Icons.notifications_active_rounded : Icons.notifications_none_rounded,
          size: AppDimensions.iconMd,
        ),
      ),
      onPressed: () {
        final notifier = ref.read(pushNotificationProvider.notifier)
          ..markAllRead()
          ..dismissToast();
        showModalBottomSheet<void>(
          context: context,
          showDragHandle: true,
          builder: (_) => const PushAlertsSheet(),
        ).whenComplete(notifier.markAllRead);
      },
    );
  }
}

/// Danh sách tin nhận trong phiên (chỉ trong bộ nhớ, không phải lịch sử cảnh báo).
class PushAlertsSheet extends ConsumerWidget {
  const PushAlertsSheet({super.key});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final theme = Theme.of(context);
    final alerts = ref.watch(pushNotificationProvider.select((s) => s.recentAlerts));
    final selectedId = ref.watch(selectedDeviceIdProvider);
    final catalogue =
        ref.watch(stationCatalogueProvider).valueOrNull ?? StationInfo.fallbackCatalogue();

    return SafeArea(
      child: Padding(
        padding: const EdgeInsets.fromLTRB(
          AppDimensions.spaceMd,
          0,
          AppDimensions.spaceMd,
          AppDimensions.spaceMd,
        ),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Row(
              children: [
                const Expanded(child: SizedBox.shrink()),
                Expanded(
                  flex: 2,
                  child: Text(
                    'CẢNH BÁO',
                    textAlign: TextAlign.center,
                    style: theme.textTheme.titleMedium?.copyWith(
                      fontWeight: FontWeight.w700,
                    ),
                  ),
                ),
                Expanded(
                  child: alerts.isEmpty
                      ? const SizedBox.shrink()
                      : Align(
                          alignment: Alignment.centerRight,
                          child: TextButton(
                            onPressed: ref
                                .read(pushNotificationProvider.notifier)
                                .clearRecentAlerts,
                            child: const Text('Xóa hết'),
                          ),
                        ),
                ),
              ],
            ),
            const SizedBox(height: AppDimensions.spaceSm),
            if (alerts.isEmpty)
              Padding(
                padding: const EdgeInsets.symmetric(vertical: AppDimensions.spaceLg),
                child: Center(
                  child: Text('Chưa có cảnh báo nào.', style: theme.textTheme.bodyMedium),
                ),
              )
            else
              Flexible(
                child: ListView.separated(
                  shrinkWrap: true,
                  itemCount: alerts.length,
                  separatorBuilder: (_, _) => const Divider(height: 1),
                  itemBuilder: (context, index) {
                    final alert = alerts[index];
                    final station = pushAlertStation(alert, catalogue);
                    return PushAlertTile(
                      alert: alert,
                      stationName: pushAlertStationName(alert, catalogue),
                      onViewStation: station != null && station.deviceId != selectedId
                          ? () {
                              ref.read(selectedDeviceIdProvider.notifier).state = station.deviceId;
                              Navigator.of(context).pop();
                            }
                          : null,
                    );
                  },
                ),
              ),
          ],
        ),
      ),
    );
  }
}

class PushAlertTile extends StatelessWidget {
  final PushAlertMessage alert;
  final String? stationName;

  /// `null` khi tin thuộc trạm đang xem hoặc không xác định được trạm.
  final VoidCallback? onViewStation;

  const PushAlertTile({
    super.key,
    required this.alert,
    this.stationName,
    this.onViewStation,
  });

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final meta = [?stationName, DateTimeFormatter.formatTime(alert.sentAt)].join(' · ');
    return Padding(
      padding: const EdgeInsets.symmetric(vertical: AppDimensions.spaceSm),
      child: Row(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          PushAlertIcon(type: alert.type, size: 18),
          const SizedBox(width: AppDimensions.spaceSm + AppDimensions.spaceXs),
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(
                  alert.title,
                  style: theme.textTheme.titleSmall?.copyWith(fontWeight: FontWeight.w600),
                ),
                const SizedBox(height: AppDimensions.space2xs),
                Text(alert.body, style: theme.textTheme.bodySmall),
                const SizedBox(height: AppDimensions.spaceXs),
                Text(meta, style: theme.textTheme.labelSmall),
              ],
            ),
          ),
          if (onViewStation != null)
            TextButton(onPressed: onViewStation, child: const Text('Xem trạm')),
        ],
      ),
    );
  }
}
