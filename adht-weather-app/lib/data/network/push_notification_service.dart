import '../models/push_alert_message.dart';

/// Trạng thái quyền hiển thị thông báo của hệ điều hành.
enum PushPermissionStatus {
  /// App và channel cảnh báo đều được phép hiển thị.
  granted,

  /// Bị từ chối/chặn (quyền app hoặc channel bị tắt trong cài đặt Android).
  denied,

  /// Chưa kiểm tra được.
  unknown,
}

/// Lớp trừu tượng quản lý FCM: quyền, đăng ký topic, luồng message.
///
/// Không log token hay payload. UI/provider chỉ phụ thuộc interface này để có thể
/// thay bằng bản giả trong test và bản no-op trên nền tảng không hỗ trợ.
abstract class PushNotificationService {
  /// `false` trên iOS/Web/Desktop hoặc khi Firebase khởi tạo thất bại.
  bool get isSupported;

  Future<PushPermissionStatus> getPermissionStatus();

  /// Hiện popup xin quyền (Android 13+). Chỉ gọi khi người dùng chủ động bật nhận cảnh báo.
  Future<PushPermissionStatus> requestPermission();

  /// Đăng ký topic cảnh báo chung (idempotent, gọi lại mỗi lần khởi động/đổi token).
  Future<void> subscribe();

  Future<void> unsubscribe();

  /// Message đến khi app đang mở (Android không tự hiện notification hệ thống lúc này).
  Stream<PushAlertMessage> get onForegroundMessage;

  /// Người dùng chạm notification khi app đang chạy nền.
  Stream<PushAlertMessage> get onMessageOpenedApp;

  /// Notification đã mở app từ trạng thái bị đóng hoàn toàn.
  Future<PushAlertMessage?> getInitialMessage();

  /// Phát sự kiện khi token FCM đổi (không kèm giá trị token).
  Stream<void> get onTokenRefresh;

  /// Mở màn hình cài đặt thông báo của app trong Android.
  Future<bool> openNotificationSettings();
}

/// Dùng cho nền tảng không hỗ trợ (iOS/Web/Desktop) và trong test.
class NoopPushNotificationService implements PushNotificationService {
  const NoopPushNotificationService();

  @override
  bool get isSupported => false;

  @override
  Future<PushPermissionStatus> getPermissionStatus() async => PushPermissionStatus.unknown;

  @override
  Future<PushPermissionStatus> requestPermission() async => PushPermissionStatus.unknown;

  @override
  Future<void> subscribe() async {}

  @override
  Future<void> unsubscribe() async {}

  @override
  Stream<PushAlertMessage> get onForegroundMessage => const Stream.empty();

  @override
  Stream<PushAlertMessage> get onMessageOpenedApp => const Stream.empty();

  @override
  Future<PushAlertMessage?> getInitialMessage() async => null;

  @override
  Stream<void> get onTokenRefresh => const Stream.empty();

  @override
  Future<bool> openNotificationSettings() async => false;
}
