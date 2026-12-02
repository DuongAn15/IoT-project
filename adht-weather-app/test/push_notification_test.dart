import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:weather_monitoring/data/models/device_command_model.dart';
import 'package:weather_monitoring/data/models/device_config_model.dart';
import 'package:weather_monitoring/data/models/device_operation_model.dart';
import 'package:weather_monitoring/data/models/push_alert_message.dart';
import 'package:weather_monitoring/data/models/station_info.dart';
import 'package:weather_monitoring/data/network/push_notification_service.dart';
import 'package:weather_monitoring/data/repositories/device_repository.dart';
import 'package:weather_monitoring/data/storage/push_preferences_storage.dart';
import 'package:weather_monitoring/providers/device_settings_provider.dart';
import 'package:weather_monitoring/providers/push_notification_provider.dart';
import 'package:weather_monitoring/providers/station_catalogue_provider.dart';
import 'package:weather_monitoring/providers/weather_dashboard_provider.dart';
import 'package:weather_monitoring/providers/weather_dashboard_state.dart';
import 'package:weather_monitoring/views/screens/settings_screen.dart';
import 'package:weather_monitoring/views/widgets/common/push_alert_banner.dart';
import 'package:weather_monitoring/views/widgets/common/push_notification_host.dart';
import 'package:weather_monitoring/views/widgets/settings/push_notification_settings_card.dart';

PushAlertMessage _alert(String? id, {String? deviceId, String type = 'HIGH_TEMP'}) {
  return PushAlertMessage.fromPayload(
    messageId: id,
    title: 'Cảnh báo nhiệt độ cao',
    body: 'Trạm ${deviceId ?? '?'}: 39 °C (ngưỡng 38 °C)',
    data: {
      'device_id': ?deviceId,
      'alert_type': type,
      'value': '39',
      'threshold': '38',
    },
    now: DateTime(2026, 12, 2, 9, 30),
  );
}

PushNotificationController _controller(
  _FakePushService service,
  _FakePushStorage storage, {
  Duration syncTimeout = const Duration(seconds: 5),
}) {
  return PushNotificationController(
    service: service,
    storage: storage,
    syncTimeout: syncTimeout,
  );
}

void main() {
  group('PushAlertMessage.fromPayload', () {
    test('parse đầy đủ payload cảnh báo thật từ backend', () {
      final alert = _alert('m1', deviceId: 'adht_weather_02', type: 'STRONG_WIND');
      expect(alert.messageId, 'm1');
      expect(alert.deviceId, 'adht_weather_02');
      expect(alert.type, PushAlertType.strongWind);
      expect(alert.value, 39);
      expect(alert.threshold, 38);
      expect(alert.title, 'Cảnh báo nhiệt độ cao');
    });

    test('thông báo thử không có data/notification dùng chuỗi dự phòng an toàn', () {
      final alert = PushAlertMessage.fromPayload(title: '  ', body: null, data: null);
      expect(alert.deviceId, isNull);
      expect(alert.type, PushAlertType.generic);
      expect(alert.title, PushAlertType.generic.labelVi);
      expect(alert.body, PushAlertMessage.fallbackBody);
      expect(alert.value, isNull);
    });

    test('device_id sai định dạng bị bỏ qua, alert_type lạ thành generic', () {
      final alert = PushAlertMessage.fromPayload(
        data: {'device_id': '../evil station', 'alert_type': 'TSUNAMI', 'value': 'abc', 'threshold': 'NaN'},
      );
      expect(alert.deviceId, isNull);
      expect(alert.type, PushAlertType.generic);
      expect(alert.value, isNull);
      expect(alert.threshold, isNull);
    });

    test('device_id được trim và alert_type không phân biệt hoa thường', () {
      final alert = PushAlertMessage.fromPayload(
        data: {'device_id': ' adht_weather_01 ', 'alert_type': 'sensor_fault'},
      );
      expect(alert.deviceId, 'adht_weather_01');
      expect(alert.type, PushAlertType.sensorFault);
    });
  });

  group('PushNotificationController', () {
    test('nền tảng không hỗ trợ: không khởi tạo, không hỏi người dùng', () async {
      final service = _FakePushService(supported: false);
      final controller = _controller(service, _FakePushStorage());
      await controller.initialize();
      expect(controller.state.supported, isFalse);
      expect(controller.state.shouldPromptOptIn, isFalse);
      expect(service.subscribeCalls, 0);
    });

    test('lần đầu (chưa chọn): cần hỏi, không tự xin quyền hay đăng ký topic', () async {
      final service = _FakePushService();
      final controller = _controller(service, _FakePushStorage());
      await controller.initialize();
      expect(controller.state.shouldPromptOptIn, isTrue);
      expect(service.requestCalls, 0);
      expect(service.subscribeCalls, 0);
      expect(service.unsubscribeCalls, 0);
    });

    test('đã bật từ trước: đăng ký lại topic khi khởi động, không hiện popup quyền', () async {
      final service = _FakePushService();
      final controller = _controller(service, _FakePushStorage(true));
      await controller.initialize();
      expect(service.subscribeCalls, 1);
      expect(service.requestCalls, 0);
      expect(controller.state.isReceiving, isTrue);
    });

    test('bật: lưu lựa chọn, xin quyền, đăng ký; tắt: hủy đăng ký, không xin quyền', () async {
      final service = _FakePushService();
      final storage = _FakePushStorage();
      final controller = _controller(service, storage);
      await controller.initialize();

      await controller.setEnabled(true);
      expect(storage.value, isTrue);
      expect(service.requestCalls, 1);
      expect(service.subscribeCalls, 1);
      expect(controller.state.subscription, PushSubscriptionStatus.subscribed);

      await controller.setEnabled(false);
      expect(storage.value, isFalse);
      expect(service.requestCalls, 1);
      expect(service.unsubscribeCalls, 1);
      expect(controller.state.subscription, PushSubscriptionStatus.unsubscribed);
      expect(controller.state.isReceiving, isFalse);
    });

    test('quyền bị từ chối: vẫn giữ lựa chọn bật nhưng không coi là đang nhận', () async {
      final service = _FakePushService()..permissionAfterRequest = PushPermissionStatus.denied;
      final controller = _controller(service, _FakePushStorage());
      await controller.initialize();
      await controller.setEnabled(true);
      expect(controller.state.enabled, isTrue);
      expect(controller.state.permission, PushPermissionStatus.denied);
      expect(controller.state.isReceiving, isFalse);
    });

    test('quyền đổi bên ngoài app được cập nhật khi resumed', () async {
      final service = _FakePushService();
      final controller = _controller(service, _FakePushStorage(true));
      await controller.initialize();
      service.permission = PushPermissionStatus.denied;
      await controller.onAppResumed();
      expect(controller.state.permission, PushPermissionStatus.denied);
    });

    test('mất mạng khi đăng ký → failed, thử lại khi resumed thì thành công', () async {
      final service = _FakePushService()..subscribeError = Exception('offline');
      final controller = _controller(service, _FakePushStorage(true));
      await controller.initialize();
      expect(controller.state.subscription, PushSubscriptionStatus.failed);

      service.subscribeError = null;
      await controller.onAppResumed();
      expect(controller.state.subscription, PushSubscriptionStatus.subscribed);
      expect(service.subscribeCalls, 2);
    });

    test('đăng ký treo quá thời gian chờ → failed', () async {
      final service = _FakePushService()..subscribeGate = Completer<void>();
      final controller = _controller(
        service,
        _FakePushStorage(true),
        syncTimeout: const Duration(milliseconds: 20),
      );
      await controller.initialize();
      expect(controller.state.subscription, PushSubscriptionStatus.failed);
    });

    test('token đổi → đăng ký lại topic', () async {
      final service = _FakePushService();
      final controller = _controller(service, _FakePushStorage(true));
      await controller.initialize();
      service.tokenRefresh.add(null);
      await pumpEventQueue();
      expect(service.subscribeCalls, 2);
    });

    test('tin foreground: hiện tin mới nhất, bỏ tin trùng messageId, không gộp tin khác ID', () async {
      final service = _FakePushService();
      final controller = _controller(service, _FakePushStorage(true));
      await controller.initialize();

      service.foreground.add(_alert('a', deviceId: 'adht_weather_01'));
      await pumpEventQueue();
      expect(controller.state.latestAlert?.messageId, 'a');

      controller.dismissAlert();
      service.foreground.add(_alert('a', deviceId: 'adht_weather_01'));
      await pumpEventQueue();
      expect(controller.state.latestAlert, isNull, reason: 'trùng messageId không hiện lại');

      service.foreground.add(_alert('b', deviceId: 'adht_weather_01'));
      service.foreground.add(_alert('c', deviceId: 'adht_weather_02'));
      await pumpEventQueue();
      expect(controller.state.latestAlert?.messageId, 'c');
      expect(controller.state.pendingOpen, isNull, reason: 'tin foreground không tự điều hướng');
    });

    test('đã tắt nhận cảnh báo: bỏ qua tin foreground còn sót', () async {
      final service = _FakePushService();
      final controller = _controller(service, _FakePushStorage(false));
      await controller.initialize();
      service.foreground.add(_alert('x'));
      await pumpEventQueue();
      expect(controller.state.latestAlert, isNull);
    });

    test('chạm notification (nền và lúc khởi động) tạo yêu cầu điều hướng một lần', () async {
      final service = _FakePushService()..initialMessage = _alert('init', deviceId: 'adht_weather_03');
      final controller = _controller(service, _FakePushStorage(true));
      await controller.initialize();
      expect(controller.state.pendingOpen?.messageId, 'init');
      expect(controller.takePendingOpen()?.deviceId, 'adht_weather_03');
      expect(controller.takePendingOpen(), isNull);

      service.opened.add(_alert('tap', deviceId: 'adht_weather_02'));
      service.opened.add(_alert('tap', deviceId: 'adht_weather_02'));
      await pumpEventQueue();
      expect(controller.takePendingOpen()?.messageId, 'tap');
      expect(controller.takePendingOpen(), isNull);
      expect(controller.state.latestAlert?.messageId, 'tap');
    });
  });

  group('PushSettingsStatus', () {
    PushNotificationState s({
      bool supported = true,
      bool? enabled = true,
      PushPermissionStatus permission = PushPermissionStatus.granted,
      PushSubscriptionStatus subscription = PushSubscriptionStatus.subscribed,
    }) =>
        PushNotificationState(
          supported: supported,
          initialized: true,
          enabled: enabled,
          permission: permission,
          subscription: subscription,
        );

    test('diễn giải đúng từng trạng thái', () {
      expect(PushSettingsStatus.from(s(supported: false)).message, contains('Android'));
      expect(PushSettingsStatus.from(s(enabled: false)).message, contains('Đang tắt'));
      expect(PushSettingsStatus.from(s(enabled: null)).message, contains('Đang tắt'));
      expect(
        PushSettingsStatus.from(s(permission: PushPermissionStatus.denied)).action,
        PushSettingsAction.openSettings,
      );
      expect(
        PushSettingsStatus.from(s(subscription: PushSubscriptionStatus.failed)).action,
        PushSettingsAction.retry,
      );
      expect(PushSettingsStatus.from(s()).message, contains('Đang nhận'));
    });
  });

  group('PushAlertBannerSlot', () {
    Future<ProviderContainer> pumpSlot(WidgetTester tester, _FakePushService service) async {
      final container = ProviderContainer(
        overrides: [
          pushNotificationServiceProvider.overrideWithValue(service),
          pushPreferencesStorageProvider.overrideWithValue(_FakePushStorage(true)),
          stationCatalogueProvider.overrideWith((ref) async => StationInfo.fallbackCatalogue()),
        ],
      );
      addTearDown(container.dispose);
      await tester.pumpWidget(
        UncontrolledProviderScope(
          container: container,
          child: const MaterialApp(home: Scaffold(body: PushAlertBannerSlot())),
        ),
      );
      await container.read(pushNotificationProvider.notifier).initialize();
      return container;
    }

    testWidgets('ẩn khi chưa có tin; hiện tên trạm, nút xem trạm khác và đóng được', (tester) async {
      final service = _FakePushService();
      final container = await pumpSlot(tester, service);
      expect(find.byType(PushAlertBanner), findsNothing);

      service.foreground.add(_alert('m1', deviceId: 'adht_weather_02'));
      await tester.pumpAndSettle();
      expect(find.text('Cảnh báo nhiệt độ cao'), findsOneWidget);
      expect(find.textContaining('Trạm IoT 02'), findsOneWidget);
      expect(find.textContaining('Nhận lúc 09:30'), findsOneWidget, reason: 'giờ 24h như phần còn lại của app');

      await tester.tap(find.text('Xem trạm này'));
      await tester.pumpAndSettle();
      expect(container.read(selectedDeviceIdProvider), 'adht_weather_02');
      expect(find.text('Xem trạm này'), findsNothing, reason: 'đang xem đúng trạm');

      await tester.tap(find.byTooltip('Đóng thông báo'));
      await tester.pumpAndSettle();
      expect(find.byType(PushAlertBanner), findsNothing);
    });

    testWidgets('tin thử không có device_id: hiện banner, không có nút chuyển trạm', (tester) async {
      final service = _FakePushService();
      await pumpSlot(tester, service);
      service.foreground.add(PushAlertMessage.fromPayload(messageId: 't', title: 'Test', body: 'Xin chào'));
      await tester.pumpAndSettle();
      expect(find.text('Test'), findsOneWidget);
      expect(find.text('Xem trạm này'), findsNothing);
    });
  });

  group('SettingsScreen – Thông báo trên điện thoại', () {
    testWidgets('bật push không gửi cấu hình trạm và không đổi Auto Alert', (tester) async {
      final service = _FakePushService();
      final storage = _FakePushStorage(false);
      final repo = _RecordingDeviceRepo();
      final container = ProviderContainer(
        overrides: [
          deviceRepositoryProvider.overrideWithValue(repo),
          pushNotificationServiceProvider.overrideWithValue(service),
          pushPreferencesStorageProvider.overrideWithValue(storage),
          stationCatalogueProvider.overrideWith((ref) async => StationInfo.fallbackCatalogue()),
        ],
      );
      addTearDown(container.dispose);
      await tester.pumpWidget(
        UncontrolledProviderScope(
          container: container,
          child: const MaterialApp(home: SettingsScreen()),
        ),
      );
      await container.read(pushNotificationProvider.notifier).initialize();
      await tester.pumpAndSettle();
      final autoWarningBefore = container.read(deviceConfigProvider).config.autoWarning;

      await tester.scrollUntilVisible(find.text('Nhận cảnh báo đẩy'), 300,
          scrollable: find.byType(Scrollable).first);
      expect(find.text('Auto Alert'), findsOneWidget);
      await tester.tap(find.text('Nhận cảnh báo đẩy'));
      await tester.pumpAndSettle();

      expect(storage.value, isTrue);
      expect(service.subscribeCalls, 1);
      expect(find.textContaining('Đang nhận cảnh báo'), findsOneWidget);
      expect(repo.configWrites, 0);
      expect(container.read(deviceConfigProvider).config.autoWarning, autoWarningBefore);
    });

    testWidgets('quyền bị chặn: có nút mở cài đặt thông báo Android', (tester) async {
      final service = _FakePushService()..permission = PushPermissionStatus.denied;
      await tester.pumpWidget(
        ProviderScope(
          overrides: [
            deviceRepositoryProvider.overrideWithValue(_RecordingDeviceRepo()),
            pushNotificationServiceProvider.overrideWithValue(service),
            pushPreferencesStorageProvider.overrideWithValue(_FakePushStorage(true)),
          ],
          child: const MaterialApp(home: Scaffold(body: PushNotificationSettingsCard())),
        ),
      );
      final element = tester.element(find.byType(PushNotificationSettingsCard));
      await ProviderScope.containerOf(element).read(pushNotificationProvider.notifier).initialize();
      await tester.pumpAndSettle();

      await tester.tap(find.text('Mở cài đặt thông báo Android'));
      await tester.pump();
      expect(service.openSettingsCalls, 1);
    });
  });

  group('PushNotificationHost', () {
    Future<ProviderContainer> pumpHost(
      WidgetTester tester,
      _FakePushService service,
      _FakePushStorage storage,
      _FakeDashboardNotifier dashboard,
    ) async {
      final navigatorKey = GlobalKey<NavigatorState>();
      final container = ProviderContainer(
        overrides: [
          pushNotificationServiceProvider.overrideWithValue(service),
          pushPreferencesStorageProvider.overrideWithValue(storage),
          stationCatalogueProvider.overrideWith((ref) async => StationInfo.fallbackCatalogue()),
          weatherDashboardProvider.overrideWith(() => dashboard),
        ],
      );
      addTearDown(container.dispose);
      await tester.pumpWidget(
        UncontrolledProviderScope(
          container: container,
          child: MaterialApp(
            navigatorKey: navigatorKey,
            builder: (context, child) => PushNotificationHost(navigatorKey: navigatorKey, child: child!),
            home: Builder(
              builder: (context) => Scaffold(
                body: TextButton(
                  onPressed: () => Navigator.of(context).push(
                    MaterialPageRoute(builder: (_) => const Scaffold(body: Text('Màn phụ'))),
                  ),
                  child: const Text('Mở màn phụ'),
                ),
              ),
            ),
          ),
        ),
      );
      await tester.pumpAndSettle();
      return container;
    }

    testWidgets('chạm notification: về Dashboard và chọn đúng trạm', (tester) async {
      final service = _FakePushService();
      final dashboard = _FakeDashboardNotifier();
      final container = await pumpHost(tester, service, _FakePushStorage(true), dashboard);

      await tester.tap(find.text('Mở màn phụ'));
      await tester.pumpAndSettle();
      expect(find.text('Màn phụ'), findsOneWidget);

      service.opened.add(_alert('o1', deviceId: 'adht_weather_03'));
      await tester.pumpAndSettle();
      expect(find.text('Màn phụ'), findsNothing);
      expect(container.read(selectedDeviceIdProvider), 'adht_weather_03');
    });

    testWidgets('device_id không có trong catalogue: giữ trạm hiện tại và làm mới', (tester) async {
      final service = _FakePushService();
      final dashboard = _FakeDashboardNotifier();
      final container = await pumpHost(tester, service, _FakePushStorage(true), dashboard);
      final before = container.read(selectedDeviceIdProvider);

      service.opened.add(_alert('o2', deviceId: 'adht_weather_99'));
      await tester.pumpAndSettle();
      expect(container.read(selectedDeviceIdProvider), before);
      expect(dashboard.refreshCalls, 1);
    });

    testWidgets('lần đầu: hỏi đồng ý trước khi xin quyền; "Bật cảnh báo" thì đăng ký', (tester) async {
      final service = _FakePushService();
      final storage = _FakePushStorage();
      await pumpHost(tester, service, storage, _FakeDashboardNotifier());

      expect(find.text('Nhận cảnh báo thời tiết?'), findsOneWidget);
      expect(service.requestCalls, 0);
      await tester.tap(find.text('Bật cảnh báo'));
      await tester.pumpAndSettle();

      expect(storage.value, isTrue);
      expect(service.requestCalls, 1);
      expect(service.subscribeCalls, 1);
    });

    testWidgets('lần đầu chọn "Để sau": lưu tắt, không xin quyền', (tester) async {
      final service = _FakePushService();
      final storage = _FakePushStorage();
      await pumpHost(tester, service, storage, _FakeDashboardNotifier());

      await tester.tap(find.text('Để sau'));
      await tester.pumpAndSettle();
      expect(storage.value, isFalse);
      expect(service.requestCalls, 0);
      expect(service.subscribeCalls, 0);
    });
  });
}

class _FakePushService implements PushNotificationService {
  _FakePushService({this.supported = true});

  final bool supported;
  PushPermissionStatus permission = PushPermissionStatus.granted;
  PushPermissionStatus permissionAfterRequest = PushPermissionStatus.granted;
  Object? subscribeError;
  Completer<void>? subscribeGate;
  PushAlertMessage? initialMessage;
  int requestCalls = 0;
  int subscribeCalls = 0;
  int unsubscribeCalls = 0;
  int openSettingsCalls = 0;

  final foreground = StreamController<PushAlertMessage>.broadcast();
  final opened = StreamController<PushAlertMessage>.broadcast();
  final tokenRefresh = StreamController<void>.broadcast();

  @override
  bool get isSupported => supported;

  @override
  Future<PushPermissionStatus> getPermissionStatus() async => permission;

  @override
  Future<PushPermissionStatus> requestPermission() async {
    requestCalls++;
    permission = permissionAfterRequest;
    return permission;
  }

  @override
  Future<void> subscribe() async {
    subscribeCalls++;
    if (subscribeGate != null) await subscribeGate!.future;
    if (subscribeError != null) throw subscribeError!;
  }

  @override
  Future<void> unsubscribe() async => unsubscribeCalls++;

  @override
  Stream<PushAlertMessage> get onForegroundMessage => foreground.stream;

  @override
  Stream<PushAlertMessage> get onMessageOpenedApp => opened.stream;

  @override
  Future<PushAlertMessage?> getInitialMessage() async {
    final message = initialMessage;
    initialMessage = null;
    return message;
  }

  @override
  Stream<void> get onTokenRefresh => tokenRefresh.stream;

  @override
  Future<bool> openNotificationSettings() async {
    openSettingsCalls++;
    return true;
  }
}

class _FakePushStorage implements PushPreferencesStorage {
  _FakePushStorage([this.value]);

  bool? value;

  @override
  Future<bool?> readEnabled() async => value;

  @override
  Future<void> writeEnabled(bool enabled) async => value = enabled;
}

class _FakeDashboardNotifier extends WeatherDashboardNotifier {
  int refreshCalls = 0;

  @override
  Future<WeatherDashboardState> build() => Completer<WeatherDashboardState>().future;

  @override
  Future<void> refresh() async => refreshCalls++;
}

class _RecordingDeviceRepo implements DeviceRepository {
  int configWrites = 0;

  @override
  Future<bool> sendCommand({required String deviceId, required DeviceCommandModel command}) async =>
      true;

  @override
  Future<bool> updateConfig({required String deviceId, required DeviceConfigModel config}) async {
    configWrites++;
    return true;
  }

  @override
  Future<DeviceOperationResult> sendCommandOperation({
    required String deviceId,
    required DeviceCommandModel command,
    String? requestId,
  }) async =>
      DeviceOperationResult(operationId: 'cmd', status: OperationLifecycleStatus.published);

  @override
  Future<DeviceOperationResult> updateConfigOperation({
    required String deviceId,
    required DeviceConfigModel config,
    int? expectedVersion,
    String? requestId,
  }) async {
    configWrites++;
    return DeviceOperationResult(operationId: 'cfg', status: OperationLifecycleStatus.published);
  }

  @override
  Future<StationStateSnapshot> getStationState(String deviceId) async => StationStateSnapshot(
        deviceId: deviceId,
        desiredVersion: 0,
        desiredConfig: DeviceConfigModel.initialDefault(),
        reportedVersion: 0,
      );

  @override
  Future<DeviceOperationResult> getOperationStatus({
    required String deviceId,
    required String operationId,
  }) async =>
      DeviceOperationResult(operationId: operationId, status: OperationLifecycleStatus.applied);
}
