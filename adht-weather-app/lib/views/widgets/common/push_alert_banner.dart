import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../../core/constants/api_constants.dart';
import '../../../core/constants/app_colors.dart';
import '../../../core/constants/app_dimensions.dart';
import '../../../core/utils/date_time_formatter.dart';
import '../../../data/models/push_alert_message.dart';
import '../../../data/models/station_info.dart';
import '../../../providers/device_settings_provider.dart';
import '../../../providers/push_notification_provider.dart';
import '../../../providers/station_catalogue_provider.dart';

/// Vị trí đặt banner trong Dashboard: tự đọc provider, ẩn khi không có thông báo vừa nhận.
class PushAlertBannerSlot extends ConsumerWidget {
  const PushAlertBannerSlot({super.key});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final alert = ref.watch(pushNotificationProvider.select((s) => s.latestAlert));
    if (alert == null) return const SizedBox.shrink();

    final selectedId = ref.watch(selectedDeviceIdProvider);
    final catalogue = ref.watch(stationCatalogueProvider).valueOrNull ??
        StationInfo.fallbackCatalogue();
    final deviceId = alert.deviceId;
    final station = deviceId == null
        ? null
        : catalogue.where((s) => s.deviceId == deviceId).firstOrNull;
    final canSwitch = station != null && station.deviceId != selectedId;

    return Padding(
      padding: const EdgeInsets.only(bottom: AppDimensions.spaceSm),
      child: PushAlertBanner(
        alert: alert,
        stationName: station?.name ??
            (deviceId == null ? null : ApiConstants.deviceStationMap[deviceId] ?? deviceId),
        onDismiss: () => ref.read(pushNotificationProvider.notifier).dismissAlert(),
        onViewStation: canSwitch
            ? () => ref.read(selectedDeviceIdProvider.notifier).state = station.deviceId
            : null,
      ),
    );
  }
}

/// Banner "thông báo vừa nhận" khi app đang mở. Không thay thế số liệu thời tiết hiện tại.
class PushAlertBanner extends StatelessWidget {
  final PushAlertMessage alert;
  final String? stationName;
  final VoidCallback onDismiss;

  /// `null` khi thông báo thuộc trạm đang xem hoặc không xác định được trạm.
  final VoidCallback? onViewStation;

  const PushAlertBanner({
    super.key,
    required this.alert,
    required this.onDismiss,
    this.stationName,
    this.onViewStation,
  });

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final accent = _accentFor(alert.type);
    final time = DateTimeFormatter.formatTime(alert.receivedAt);
    final meta = [?stationName, 'Nhận lúc $time'].join(' • ');

    return Semantics(
      liveRegion: true,
      container: true,
      child: Container(
        decoration: BoxDecoration(
          color: accent.withValues(alpha: 0.10),
          borderRadius: BorderRadius.circular(AppDimensions.radiusMd),
          border: Border.all(color: accent.withValues(alpha: 0.35)),
        ),
        padding: const EdgeInsets.fromLTRB(
          AppDimensions.spaceMd,
          AppDimensions.spaceSm,
          AppDimensions.spaceXs,
          AppDimensions.spaceSm,
        ),
        child: Row(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Padding(
              padding: const EdgeInsets.only(top: AppDimensions.spaceXs),
              child: Icon(alert.type.icon, color: accent, size: AppDimensions.iconLg),
            ),
            const SizedBox(width: AppDimensions.spaceSm),
            Expanded(
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text(
                    alert.title,
                    style: theme.textTheme.titleSmall?.copyWith(
                      fontWeight: FontWeight.w700,
                      color: accent,
                    ),
                  ),
                  const SizedBox(height: AppDimensions.space2xs),
                  Text(alert.body, style: theme.textTheme.bodySmall, maxLines: 3, overflow: TextOverflow.ellipsis),
                  const SizedBox(height: AppDimensions.spaceXs),
                  Text(
                    meta,
                    style: theme.textTheme.labelSmall?.copyWith(fontWeight: FontWeight.w600),
                  ),
                  if (onViewStation != null)
                    TextButton(
                      onPressed: onViewStation,
                      style: TextButton.styleFrom(
                        padding: EdgeInsets.zero,
                        minimumSize: const Size(0, 32),
                        tapTargetSize: MaterialTapTargetSize.shrinkWrap,
                        foregroundColor: accent,
                      ),
                      child: const Text('Xem trạm này'),
                    ),
                ],
              ),
            ),
            IconButton(
              tooltip: 'Đóng thông báo',
              icon: const Icon(Icons.close_rounded, size: AppDimensions.iconMd),
              onPressed: onDismiss,
            ),
          ],
        ),
      ),
    );
  }

  static Color _accentFor(PushAlertType type) {
    switch (type) {
      case PushAlertType.highTemp:
      case PushAlertType.heavyRain:
      case PushAlertType.strongWind:
      case PushAlertType.sensorFault:
        return AppColors.error;
      case PushAlertType.lowTemp:
      case PushAlertType.highHumidity:
      case PushAlertType.generic:
        return AppColors.warning;
    }
  }
}
