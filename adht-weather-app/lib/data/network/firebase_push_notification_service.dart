import 'dart:developer' as dev;

import 'package:firebase_messaging/firebase_messaging.dart';
import 'package:flutter/services.dart';

import '../../core/constants/push_constants.dart';
import '../models/push_alert_message.dart';
import 'push_notification_service.dart';

/// Triển khai Android bằng Firebase Cloud Messaging + MethodChannel của `MainActivity.kt`.
///
/// Chỉ khởi tạo sau khi `Firebase.initializeApp()` thành công.
class FirebasePushNotificationService implements PushNotificationService {
  FirebasePushNotificationService({
    FirebaseMessaging? messaging,
    this.topic = PushConstants.alertTopic,
  }) : _messaging = messaging ?? FirebaseMessaging.instance;

  static const MethodChannel _channel = MethodChannel(PushConstants.methodChannel);

  final FirebaseMessaging _messaging;
  final String topic;

  @override
  bool get isSupported => true;

  @override
  Future<PushPermissionStatus> getPermissionStatus() async {
    final settings = await _messaging.getNotificationSettings();
    return _withChannelCheck(settings);
  }

  @override
  Future<PushPermissionStatus> requestPermission() async {
    final settings = await _messaging.requestPermission();
    return _withChannelCheck(settings);
  }

  Future<PushPermissionStatus> _withChannelCheck(NotificationSettings settings) async {
    final status = settings.authorizationStatus;
    if (status != AuthorizationStatus.authorized &&
        status != AuthorizationStatus.provisional) {
      return PushPermissionStatus.denied;
    }
    try {
      final channelEnabled = await _channel.invokeMethod<bool>('isAlertChannelEnabled');
      return channelEnabled == false ? PushPermissionStatus.denied : PushPermissionStatus.granted;
    } on Exception catch (e) {
      dev.log('Không kiểm tra được channel thông báo: ${e.runtimeType}');
      return PushPermissionStatus.granted;
    }
  }

  @override
  Future<void> subscribe() => _messaging.subscribeToTopic(topic);

  @override
  Future<void> unsubscribe() => _messaging.unsubscribeFromTopic(topic);

  @override
  Stream<PushAlertMessage> get onForegroundMessage => FirebaseMessaging.onMessage.map(_toAlert);

  @override
  Stream<PushAlertMessage> get onMessageOpenedApp =>
      FirebaseMessaging.onMessageOpenedApp.map(_toAlert);

  @override
  Future<PushAlertMessage?> getInitialMessage() async {
    final message = await _messaging.getInitialMessage();
    return message == null ? null : _toAlert(message);
  }

  /// Chỉ dùng làm tín hiệu đăng ký lại topic khi token đổi (bỏ giá trị token).
  /// `onRegistered` mới phục vụ gửi trực tiếp theo FID, không thay được cho topic;
  /// nếu API này bị gỡ, việc subscribe lại mỗi lần khởi động vẫn khôi phục đăng ký.
  @override
  // ignore: deprecated_member_use
  Stream<void> get onTokenRefresh => _messaging.onTokenRefresh.map((_) {});

  @override
  Future<bool> openNotificationSettings() async {
    try {
      return await _channel.invokeMethod<bool>('openNotificationSettings') ?? false;
    } on Exception catch (e) {
      dev.log('Không mở được cài đặt thông báo: ${e.runtimeType}');
      return false;
    }
  }

  static PushAlertMessage _toAlert(RemoteMessage message) {
    return PushAlertMessage.fromPayload(
      messageId: message.messageId,
      title: message.notification?.title,
      body: message.notification?.body,
      data: message.data,
      sentTime: message.sentTime,
    );
  }
}
