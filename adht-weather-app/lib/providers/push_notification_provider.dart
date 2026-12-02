import 'dart:async';
import 'dart:developer' as dev;

import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../core/constants/push_constants.dart';
import '../data/models/push_alert_message.dart';
import '../data/network/push_notification_service.dart';
import '../data/storage/push_preferences_storage.dart';

/// Mặc định là no-op; `main.dart` override bằng bản Firebase khi chạy trên Android.
final pushNotificationServiceProvider = Provider<PushNotificationService>((ref) {
  return const NoopPushNotificationService();
});

final pushPreferencesStorageProvider = Provider<PushPreferencesStorage>((ref) {
  return SharedPrefsPushPreferencesStorage();
});

final pushNotificationProvider =
    StateNotifierProvider<PushNotificationController, PushNotificationState>((ref) {
  return PushNotificationController(
    service: ref.watch(pushNotificationServiceProvider),
    storage: ref.watch(pushPreferencesStorageProvider),
  );
});

enum PushSubscriptionStatus { idle, syncing, subscribed, unsubscribed, failed }

class PushNotificationState {
  final bool supported;
  final bool initialized;

  /// Lựa chọn của người dùng trên điện thoại này; `null` = chưa từng chọn.
  final bool? enabled;
  final PushPermissionStatus permission;
  final PushSubscriptionStatus subscription;

  /// Tin nhận trong phiên này (mới nhất trước, tối đa [maxRecentAlerts]); chỉ giữ trong bộ nhớ,
  /// không phải lịch sử cảnh báo hay trạng thái cảnh báo hiện tại của trạm.
  final List<PushAlertMessage> recentAlerts;

  /// Số tin foreground chưa xem (chấm đỏ trên chuông).
  final int unreadCount;

  /// Tin đang hiện toast nổi; `null` khi không có toast.
  final PushAlertMessage? toastAlert;

  /// Notification người dùng vừa chạm, chờ tầng UI điều hướng tới Dashboard/trạm.
  final PushAlertMessage? pendingOpen;

  static const int maxRecentAlerts = 20;

  const PushNotificationState({
    required this.supported,
    this.initialized = false,
    this.enabled,
    this.permission = PushPermissionStatus.unknown,
    this.subscription = PushSubscriptionStatus.idle,
    this.recentAlerts = const [],
    this.unreadCount = 0,
    this.toastAlert,
    this.pendingOpen,
  });

  bool get isReceiving =>
      enabled == true &&
      permission == PushPermissionStatus.granted &&
      subscription == PushSubscriptionStatus.subscribed;

  bool get shouldPromptOptIn => supported && initialized && enabled == null;

  PushNotificationState copyWith({
    bool? initialized,
    bool? enabled,
    PushPermissionStatus? permission,
    PushSubscriptionStatus? subscription,
    List<PushAlertMessage>? recentAlerts,
    int? unreadCount,
    PushAlertMessage? toastAlert,
    PushAlertMessage? pendingOpen,
    bool clearToast = false,
    bool clearPendingOpen = false,
  }) {
    return PushNotificationState(
      supported: supported,
      initialized: initialized ?? this.initialized,
      enabled: enabled ?? this.enabled,
      permission: permission ?? this.permission,
      subscription: subscription ?? this.subscription,
      recentAlerts: recentAlerts ?? this.recentAlerts,
      unreadCount: unreadCount ?? this.unreadCount,
      toastAlert: clearToast ? null : (toastAlert ?? this.toastAlert),
      pendingOpen: clearPendingOpen ? null : (pendingOpen ?? this.pendingOpen),
    );
  }
}

/// Quản lý quyền, đăng ký topic và message FCM ở tầng app root,
/// độc lập với WebSocket/live lease của Dashboard và với `auto_warning` của trạm.
class PushNotificationController extends StateNotifier<PushNotificationState> {
  PushNotificationController({
    required PushNotificationService service,
    required PushPreferencesStorage storage,
    Duration syncTimeout = PushConstants.topicSyncTimeout,
  })  : _service = service,
        _storage = storage, // ignore: prefer_initializing_formals
        _syncTimeout = syncTimeout, // ignore: prefer_initializing_formals
        super(PushNotificationState(supported: service.isSupported));

  final PushNotificationService _service;
  final PushPreferencesStorage _storage;
  final Duration _syncTimeout;
  final List<StreamSubscription<Object?>> _subscriptions = [];
  final Set<String> _seenForegroundIds = {};
  final Set<String> _seenOpenedIds = {};
  bool _initStarted = false;
  int _syncGeneration = 0;

  /// Gọi một lần sau frame đầu tiên. Không tự hiện popup quyền.
  Future<void> initialize() async {
    if (_initStarted || !_service.isSupported) return;
    _initStarted = true;

    _subscriptions
      ..add(_service.onForegroundMessage.listen(_onForegroundMessage))
      ..add(_service.onMessageOpenedApp.listen(_onMessageOpened))
      ..add(_service.onTokenRefresh.listen((_) => _syncTopic()));

    bool? enabled;
    try {
      enabled = await _storage.readEnabled();
    } catch (e) {
      dev.log('Không đọc được tùy chọn push: ${e.runtimeType}');
    }
    final permission = await _safePermissionStatus();
    if (!mounted) return;
    state = state.copyWith(initialized: true, enabled: enabled, permission: permission);

    try {
      final initial = await _service.getInitialMessage();
      if (initial != null) _onMessageOpened(initial);
    } catch (e) {
      dev.log('Không đọc được initial message: ${e.runtimeType}');
    }
    await _syncTopic();
  }

  /// App quay lại foreground: quyền có thể đã bị đổi trong cài đặt Android; thử lại đăng ký lỗi.
  Future<void> onAppResumed() async {
    if (!state.initialized) return;
    final permission = await _safePermissionStatus();
    if (!mounted) return;
    state = state.copyWith(permission: permission);
    if (state.subscription == PushSubscriptionStatus.failed) {
      await _syncTopic();
    }
  }

  /// Người dùng bật/tắt nhận cảnh báo trên điện thoại này.
  Future<void> setEnabled(bool enabled) async {
    if (!state.supported) return;
    try {
      await _storage.writeEnabled(enabled);
    } catch (e) {
      dev.log('Không lưu được tùy chọn push: ${e.runtimeType}');
    }
    if (!mounted) return;
    state = state.copyWith(enabled: enabled, initialized: true);
    if (enabled) {
      final permission = await _safeRequestPermission();
      if (!mounted) return;
      state = state.copyWith(permission: permission);
    }
    await _syncTopic();
  }

  Future<void> retrySync() => _syncTopic();

  Future<bool> openSystemSettings() => _service.openNotificationSettings();

  void dismissToast() {
    if (state.toastAlert != null) state = state.copyWith(clearToast: true);
  }

  /// Gọi khi người dùng mở danh sách tin (chuông) → tắt chấm đỏ.
  void markAllRead() {
    if (state.unreadCount != 0) state = state.copyWith(unreadCount: 0);
  }

  void clearRecentAlerts() {
    state = state.copyWith(recentAlerts: const [], unreadCount: 0, clearToast: true);
  }

  /// UI lấy yêu cầu điều hướng ra để xử lý đúng một lần.
  PushAlertMessage? takePendingOpen() {
    final pending = state.pendingOpen;
    if (pending != null) state = state.copyWith(clearPendingOpen: true);
    return pending;
  }

  Future<void> _syncTopic() async {
    final enabled = state.enabled;
    if (!state.supported || enabled == null) return;
    final generation = ++_syncGeneration;
    state = state.copyWith(subscription: PushSubscriptionStatus.syncing);
    try {
      if (enabled) {
        await _service.subscribe().timeout(_syncTimeout);
      } else {
        await _service.unsubscribe().timeout(_syncTimeout);
      }
      if (!mounted || generation != _syncGeneration) return;
      state = state.copyWith(
        subscription:
            enabled ? PushSubscriptionStatus.subscribed : PushSubscriptionStatus.unsubscribed,
      );
    } catch (e) {
      if (!mounted || generation != _syncGeneration) return;
      dev.log('Đồng bộ topic cảnh báo thất bại: ${e.runtimeType}');
      state = state.copyWith(subscription: PushSubscriptionStatus.failed);
    }
  }

  void _onForegroundMessage(PushAlertMessage message) {
    if (!mounted || state.enabled == false) return;
    if (!_markSeen(_seenForegroundIds, message)) return;
    state = state.copyWith(
      recentAlerts: _prepend(message),
      unreadCount: state.unreadCount + 1,
      toastAlert: message,
    );
  }

  /// Tin người dùng đã chạm từ khay thông báo: đưa vào danh sách (đã xem), không hiện toast.
  void _onMessageOpened(PushAlertMessage message) {
    if (!mounted || !_markSeen(_seenOpenedIds, message)) return;
    state = state.copyWith(recentAlerts: _prepend(message), pendingOpen: message);
  }

  List<PushAlertMessage> _prepend(PushAlertMessage message) {
    return [message, ...state.recentAlerts]
        .take(PushNotificationState.maxRecentAlerts)
        .toList(growable: false);
  }

  /// `false` nếu message đã được xử lý (cùng messageId). Không gộp tin khác ID dù trùng nội dung.
  bool _markSeen(Set<String> seen, PushAlertMessage message) {
    final id = message.messageId;
    if (id == null) return true;
    return seen.add(id);
  }

  Future<PushPermissionStatus> _safePermissionStatus() async {
    try {
      return await _service.getPermissionStatus();
    } catch (e) {
      dev.log('Không kiểm tra được quyền thông báo: ${e.runtimeType}');
      return PushPermissionStatus.unknown;
    }
  }

  Future<PushPermissionStatus> _safeRequestPermission() async {
    try {
      return await _service.requestPermission();
    } catch (e) {
      dev.log('Không xin được quyền thông báo: ${e.runtimeType}');
      return PushPermissionStatus.unknown;
    }
  }

  @override
  void dispose() {
    for (final sub in _subscriptions) {
      sub.cancel();
    }
    super.dispose();
  }
}
