import 'package:flutter/material.dart';

/// Loại cảnh báo backend gửi trong `data.alert_type`. Giá trị lạ → [generic].
enum PushAlertType {
  highTemp('HIGH_TEMP', 'Nhiệt độ cao', Icons.thermostat_rounded),
  lowTemp('LOW_TEMP', 'Nhiệt độ thấp', Icons.ac_unit_rounded),
  highHumidity('HIGH_HUMIDITY', 'Độ ẩm cao', Icons.water_drop_rounded),
  strongWind('STRONG_WIND', 'Gió mạnh', Icons.air_rounded),
  heavyRain('HEAVY_RAIN', 'Mưa lớn', Icons.thunderstorm_rounded),
  sensorFault('SENSOR_FAULT', 'Lỗi cảm biến', Icons.sensors_off_rounded),
  generic('', 'Cảnh báo thời tiết', Icons.warning_amber_rounded);

  final String code;
  final String labelVi;
  final IconData icon;

  const PushAlertType(this.code, this.labelVi, this.icon);

  static PushAlertType fromCode(Object? raw) {
    final code = raw is String ? raw.trim().toUpperCase() : '';
    if (code.isEmpty) return PushAlertType.generic;
    return PushAlertType.values.firstWhere(
      (t) => t.code == code,
      orElse: () => PushAlertType.generic,
    );
  }
}

/// Một thông báo đẩy đã được chuẩn hóa, độc lập với SDK Firebase để dễ test.
///
/// Chỉ là "thông báo vừa nhận": không phải trạng thái cảnh báo hiện tại của trạm,
/// `value`/`threshold` chỉ là dữ liệu phụ để hiển thị.
class PushAlertMessage {
  static const String fallbackBody = 'Mở ứng dụng để xem số liệu mới nhất của trạm.';
  static final RegExp _deviceIdPattern = RegExp(r'^[A-Za-z0-9_\-]{1,64}$');

  final String? messageId;
  final String title;
  final String body;
  final String? deviceId;
  final PushAlertType type;
  final double? value;
  final double? threshold;
  final DateTime receivedAt;

  const PushAlertMessage({
    required this.title,
    required this.body,
    required this.type,
    required this.receivedAt,
    this.messageId,
    this.deviceId,
    this.value,
    this.threshold,
  });

  /// Parse an toàn từ payload FCM: `notification.title/body` + `data` (mọi giá trị là chuỗi).
  factory PushAlertMessage.fromPayload({
    String? messageId,
    String? title,
    String? body,
    Map<String, dynamic>? data,
    DateTime? sentTime,
    DateTime? now,
  }) {
    final payload = data ?? const <String, dynamic>{};
    final type = PushAlertType.fromCode(payload['alert_type']);
    return PushAlertMessage(
      messageId: _nonEmpty(messageId),
      title: _nonEmpty(title) ?? type.labelVi,
      body: _nonEmpty(body) ?? fallbackBody,
      deviceId: _parseDeviceId(payload['device_id']),
      type: type,
      value: _parseDouble(payload['value']),
      threshold: _parseDouble(payload['threshold']),
      receivedAt: (sentTime ?? now ?? DateTime.now()).toLocal(),
    );
  }

  static String? _nonEmpty(String? raw) {
    final trimmed = raw?.trim();
    return (trimmed == null || trimmed.isEmpty) ? null : trimmed;
  }

  static String? _parseDeviceId(Object? raw) {
    if (raw is! String) return null;
    final id = raw.trim();
    return _deviceIdPattern.hasMatch(id) ? id : null;
  }

  static double? _parseDouble(Object? raw) {
    final parsed = raw is num ? raw.toDouble() : double.tryParse('${raw ?? ''}'.trim());
    return (parsed == null || !parsed.isFinite) ? null : parsed;
  }
}
