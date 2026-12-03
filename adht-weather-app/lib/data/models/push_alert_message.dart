import 'package:flutter/material.dart';

/// Loại cảnh báo backend gửi trong `data.alert_type`. Giá trị lạ → [generic].
enum PushAlertType {
  highTemp('HIGH_TEMP', 'Nhiệt độ cao', Icons.thermostat_rounded, '°C'),
  lowTemp('LOW_TEMP', 'Nhiệt độ thấp', Icons.ac_unit_rounded, '°C'),
  highHumidity('HIGH_HUMIDITY', 'Độ ẩm cao', Icons.water_drop_rounded, '%'),
  strongWind('STRONG_WIND', 'Gió mạnh', Icons.air_rounded, 'm/s'),
  heavyRain('HEAVY_RAIN', 'Mưa lớn', Icons.thunderstorm_rounded, 'mm/h'),
  sensorFault('SENSOR_FAULT', 'Lỗi cảm biến', Icons.sensors_off_rounded),
  generic('', 'Cảnh báo thời tiết', Icons.warning_amber_rounded);

  final String code;
  final String labelVi;
  final IconData icon;
  final String? unit;

  const PushAlertType(this.code, this.labelVi, this.icon, [this.unit]);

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
  final String? stationName;
  final PushAlertType type;
  final double? value;
  final double? threshold;
  final DateTime sentAt;

  const PushAlertMessage({
    required this.title,
    required this.body,
    required this.type,
    required this.sentAt,
    this.messageId,
    this.deviceId,
    this.stationName,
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
    final deviceId = _parseDeviceId(payload['device_id']);
    final rawStationName = payload['station_name'];
    final stationName = rawStationName is String ? _nonEmpty(rawStationName) : null;
    final value = _parseDouble(payload['value']);
    final threshold = _parseDouble(payload['threshold']);
    final unit = type.unit;
    var displayBody = _nonEmpty(body);
    // Tin từ backend cũ có thể lặp mã trạm ở đầu nội dung.
    final legacyPrefix = deviceId == null ? null : 'Trạm $deviceId:';
    if (legacyPrefix != null && displayBody != null && displayBody.startsWith(legacyPrefix)) {
      displayBody = _nonEmpty(displayBody.substring(legacyPrefix.length));
    }
    if (unit != null && value != null) {
      displayBody = _formatMeasurement(value, unit);
      if (threshold != null) {
        displayBody += ' · Ngưỡng ${_formatMeasurement(threshold, unit)}';
      }
    }
    return PushAlertMessage(
      messageId: _nonEmpty(messageId),
      title: type == PushAlertType.generic ? _nonEmpty(title) ?? type.labelVi : type.labelVi,
      body: displayBody ?? fallbackBody,
      deviceId: deviceId,
      stationName: stationName == deviceId ? null : stationName,
      type: type,
      value: value,
      threshold: threshold,
      sentAt: (sentTime ?? now ?? DateTime.now()).toLocal(),
    );
  }

  static String _formatMeasurement(double value, String unit) {
    final text = value.toString().replaceFirst(RegExp(r'\.0$'), '');
    return '$text $unit';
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
