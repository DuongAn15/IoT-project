import 'device_config_model.dart';

enum OperationLifecycleStatus {
  queued,
  published,
  accepted,
  persisted,
  applied,
  failed,
  expired,
  unknown;

  static OperationLifecycleStatus fromRaw(String? raw) {
    switch (raw) {
      case 'queued':
        return OperationLifecycleStatus.queued;
      case 'published':
        return OperationLifecycleStatus.published;
      case 'accepted':
        return OperationLifecycleStatus.accepted;
      case 'persisted':
        return OperationLifecycleStatus.persisted;
      case 'applied':
        return OperationLifecycleStatus.applied;
      case 'failed':
      case 'rejected':
        return OperationLifecycleStatus.failed;
      case 'expired':
        return OperationLifecycleStatus.expired;
      default:
        return OperationLifecycleStatus.unknown;
    }
  }

  bool get isTerminal =>
      this == OperationLifecycleStatus.applied ||
      this == OperationLifecycleStatus.failed ||
      this == OperationLifecycleStatus.expired;

  String get labelVi => commandLabelVi;

  String get commandLabelVi {
    switch (this) {
      case OperationLifecycleStatus.queued:
        return 'Đang gửi lệnh...';
      case OperationLifecycleStatus.published:
        return 'Đang chờ trạm phản hồi...';
      case OperationLifecycleStatus.accepted:
        return 'Trạm đã nhận lệnh';
      case OperationLifecycleStatus.persisted:
        return 'Trạm đã tiếp nhận';
      case OperationLifecycleStatus.applied:
        return 'Đã thực thi lệnh';
      case OperationLifecycleStatus.failed:
        return 'Không thể thực hiện';
      case OperationLifecycleStatus.expired:
        return 'Hết thời gian chờ';
      case OperationLifecycleStatus.unknown:
        return 'Đang kiểm tra...';
    }
  }

  String get configLabelVi {
    switch (this) {
      case OperationLifecycleStatus.queued:
        return 'Đang lưu cấu hình...';
      case OperationLifecycleStatus.published:
        return 'Đang chờ trạm cập nhật cấu hình...';
      case OperationLifecycleStatus.accepted:
        return 'Trạm đã nhận cấu hình';
      case OperationLifecycleStatus.persisted:
        return 'Trạm đã lưu cấu hình';
      case OperationLifecycleStatus.applied:
        return 'Đã áp dụng cấu hình';
      case OperationLifecycleStatus.failed:
        return 'Không thể thực hiện';
      case OperationLifecycleStatus.expired:
        return 'Hết thời gian chờ';
      case OperationLifecycleStatus.unknown:
        return 'Đang kiểm tra...';
    }
  }
}

class DeviceOperationResult {
  final String? operationId;
  final OperationLifecycleStatus status;
  final int? desiredVersion;
  final String? expiresAt;
  final String? errorMessage;

  const DeviceOperationResult({
    this.operationId,
    required this.status,
    this.desiredVersion,
    this.expiresAt,
    this.errorMessage,
  });

  factory DeviceOperationResult.fromJson(Map<String, dynamic> json) {
    final rawStatus =
        (json['operation_status'] as String?) ?? (json['status'] as String?);
    return DeviceOperationResult(
      operationId: json['operation_id'] as String?,
      status: OperationLifecycleStatus.fromRaw(rawStatus),
      desiredVersion: (json['desired_version'] as num?)?.toInt(),
      expiresAt: json['expires_at'] as String?,
      errorMessage: json['error_message'] as String?,
    );
  }
}

class StationAvailability {
  final bool isOnline;
  final bool sensorOk;
  final bool dhtFault;
  final DateTime? lastSeenAt;

  const StationAvailability({
    required this.isOnline,
    this.sensorOk = true,
    this.dhtFault = false,
    this.lastSeenAt,
  });

  factory StationAvailability.fromJson(Map<String, dynamic> json) {
    final rawLastSeen = json['last_seen_at'] as String?;
    return StationAvailability(
      isOnline: json['status'] == 'online',
      sensorOk: json['sensor_ok'] != false,
      dhtFault: json['dht_fault'] == true || json['sensor_ok'] == false,
      lastSeenAt: rawLastSeen != null ? DateTime.tryParse(rawLastSeen)?.toLocal() : null,
    );
  }
}

class StationStateSnapshot {
  final String deviceId;
  final int desiredVersion;
  final DeviceConfigModel desiredConfig;
  final int reportedVersion;
  final DeviceConfigModel? reportedConfig;
  final StationAvailability? availability;

  const StationStateSnapshot({
    required this.deviceId,
    required this.desiredVersion,
    required this.desiredConfig,
    required this.reportedVersion,
    this.reportedConfig,
    this.availability,
  });

  factory StationStateSnapshot.fromJson(Map<String, dynamic> json) {
    final desiredJson = json['desired_config'] as Map<String, dynamic>?;
    final reportedJson = json['reported_config'] as Map<String, dynamic>?;
    final availabilityJson = json['availability'] as Map<String, dynamic>?;
    return StationStateSnapshot(
      deviceId: json['device_id'] as String? ?? '',
      desiredVersion: (json['desired_version'] as num?)?.toInt() ?? 0,
      desiredConfig: desiredJson != null
          ? DeviceConfigModel.fromJson(desiredJson)
          : DeviceConfigModel.initialDefault(),
      reportedVersion: (json['reported_version'] as num?)?.toInt() ?? 0,
      reportedConfig:
          reportedJson != null ? DeviceConfigModel.fromJson(reportedJson) : null,
      availability: availabilityJson != null
          ? StationAvailability.fromJson(availabilityJson)
          : null,
    );
  }
}
