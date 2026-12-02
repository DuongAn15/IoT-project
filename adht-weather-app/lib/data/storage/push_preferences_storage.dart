import 'package:shared_preferences/shared_preferences.dart';

/// Lưu lựa chọn "nhận cảnh báo đẩy trên điện thoại này" (khác `auto_warning` của trạm).
abstract class PushPreferencesStorage {
  /// `null` = người dùng chưa từng chọn.
  Future<bool?> readEnabled();

  Future<void> writeEnabled(bool enabled);
}

class SharedPrefsPushPreferencesStorage implements PushPreferencesStorage {
  static const String enabledKey = 'push_alerts_enabled';

  SharedPrefsPushPreferencesStorage({SharedPreferencesAsync? prefs}) : _instance = prefs;

  SharedPreferencesAsync? _instance;

  /// Tạo lười: constructor của SharedPreferencesAsync cần plugin native, không có trên
  /// nền tảng dùng bản no-op (và trong widget test) — nơi storage không bao giờ được đọc/ghi.
  SharedPreferencesAsync get _prefs => _instance ??= SharedPreferencesAsync();

  @override
  Future<bool?> readEnabled() => _prefs.getBool(enabledKey);

  @override
  Future<void> writeEnabled(bool enabled) => _prefs.setBool(enabledKey, enabled);
}
