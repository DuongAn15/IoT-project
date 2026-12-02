import 'package:flutter/material.dart';

import '../../../core/constants/api_constants.dart';
import '../../../core/constants/app_colors.dart';
import '../../../data/models/push_alert_message.dart';
import '../../../data/models/station_info.dart';

/// Màu nhấn theo loại cảnh báo (dùng chung cho toast và danh sách tin).
Color pushAlertAccent(PushAlertType type) {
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

/// Trạm trong catalogue ứng với `device_id` của tin; `null` nếu thiếu/không có trong catalogue.
StationInfo? pushAlertStation(PushAlertMessage alert, List<StationInfo> catalogue) {
  final id = alert.deviceId;
  if (id == null) return null;
  return catalogue.where((s) => s.deviceId == id).firstOrNull;
}

/// Tên hiển thị của trạm trong tin (catalogue → bảng tĩnh → chính `device_id`).
String? pushAlertStationName(PushAlertMessage alert, List<StationInfo> catalogue) {
  final id = alert.deviceId;
  if (id == null) return null;
  return pushAlertStation(alert, catalogue)?.name ?? ApiConstants.deviceStationMap[id] ?? id;
}

/// Ô icon tròn theo loại cảnh báo.
class PushAlertIcon extends StatelessWidget {
  final PushAlertType type;
  final double size;

  const PushAlertIcon({super.key, required this.type, this.size = 20});

  @override
  Widget build(BuildContext context) {
    final accent = pushAlertAccent(type);
    return Container(
      padding: EdgeInsets.all(size * 0.4),
      decoration: BoxDecoration(
        color: accent.withValues(alpha: 0.12),
        shape: BoxShape.circle,
      ),
      child: Icon(type.icon, color: accent, size: size),
    );
  }
}
