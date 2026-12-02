/// Hằng số cho cảnh báo đẩy FCM (chỉ Android).
abstract class PushConstants {
  /// Topic FCM chung mà backend gửi cảnh báo tới (khớp `FIREBASE_ALERT_TOPIC` của backend).
  static const String alertTopic = String.fromEnvironment(
    'FCM_ALERT_TOPIC',
    defaultValue: 'adht_weather_alerts',
  );

  /// Channel Android mặc định; phải khớp `push_alert_channel_id` trong `res/values/push_notifications.xml`.
  static const String androidChannelId = 'adht_weather_alerts';

  /// MethodChannel do `MainActivity.kt` cung cấp (mở cài đặt thông báo, kiểm tra channel).
  static const String methodChannel = 'adht_weather/notifications';

  /// Thời gian tối đa chờ đăng ký/hủy đăng ký topic trước khi coi là thất bại (thử lại sau).
  static const Duration topicSyncTimeout = Duration(seconds: 20);
}
