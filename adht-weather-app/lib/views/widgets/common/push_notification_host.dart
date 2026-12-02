import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../../data/models/push_alert_message.dart';
import '../../../data/models/station_info.dart';
import '../../../providers/device_settings_provider.dart';
import '../../../providers/push_notification_provider.dart';
import '../../../providers/station_catalogue_provider.dart';
import '../../../providers/weather_dashboard_provider.dart';
import '../push/push_alert_toast.dart';

/// Đặt ở `MaterialApp.builder`: khởi tạo FCM một lần ở tầng app root, độc lập với
/// WebSocket/live lease của Dashboard; kiểm tra lại quyền khi app quay lại foreground;
/// hỏi đồng ý nhận cảnh báo lần đầu; xử lý chạm notification.
class PushNotificationHost extends ConsumerStatefulWidget {
  final GlobalKey<NavigatorState> navigatorKey;
  final Widget child;

  const PushNotificationHost({
    super.key,
    required this.navigatorKey,
    required this.child,
  });

  @override
  ConsumerState<PushNotificationHost> createState() => _PushNotificationHostState();
}

class _PushNotificationHostState extends ConsumerState<PushNotificationHost>
    with WidgetsBindingObserver {
  bool _optInPrompted = false;

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
    ref.listenManual<PushAlertMessage?>(
      pushNotificationProvider.select((s) => s.pendingOpen),
      (_, next) {
        if (next != null) scheduleMicrotask(_handlePendingOpen);
      },
      fireImmediately: true,
    );
    ref.listenManual<bool>(
      pushNotificationProvider.select((s) => s.shouldPromptOptIn),
      (_, next) {
        if (next) WidgetsBinding.instance.addPostFrameCallback((_) => _showOptInPrompt());
      },
    );
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (mounted) ref.read(pushNotificationProvider.notifier).initialize();
    });
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    super.dispose();
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    if (state == AppLifecycleState.resumed) {
      ref.read(pushNotificationProvider.notifier).onAppResumed();
    }
  }

  /// Về Dashboard; chọn trạm theo `device_id` nếu nằm trong catalogue, rồi làm mới dữ liệu.
  /// Chờ catalogue tải xong nên yêu cầu không bị mất khi app vừa khởi động từ notification.
  Future<void> _handlePendingOpen() async {
    if (!mounted) return;
    final message = ref.read(pushNotificationProvider.notifier).takePendingOpen();
    if (message == null) return;

    widget.navigatorKey.currentState?.popUntil((route) => route.isFirst);

    List<StationInfo> catalogue;
    try {
      catalogue = await ref.read(stationCatalogueProvider.future);
    } catch (_) {
      catalogue = StationInfo.fallbackCatalogue();
    }
    if (!mounted) return;

    final deviceId = message.deviceId;
    final isKnownStation = deviceId != null && catalogue.any((s) => s.deviceId == deviceId);
    if (isKnownStation && ref.read(selectedDeviceIdProvider) != deviceId) {
      // Dashboard watch selectedDeviceIdProvider nên tự tải lại dữ liệu trạm mới.
      ref.read(selectedDeviceIdProvider.notifier).state = deviceId;
    } else {
      unawaited(ref.read(weatherDashboardProvider.notifier).refresh());
    }
  }

  Future<void> _showOptInPrompt() async {
    if (_optInPrompted || !mounted) return;
    final navigatorContext = widget.navigatorKey.currentContext;
    if (navigatorContext == null) return;
    _optInPrompted = true;

    final accepted = await showDialog<bool>(
      context: navigatorContext,
      builder: (dialogContext) => const _PushOptInDialog(),
    );
    // Đóng hộp thoại mà không chọn → hỏi lại ở lần mở app sau.
    if (!mounted || accepted == null) return;
    await ref.read(pushNotificationProvider.notifier).setEnabled(accepted);
  }

  @override
  Widget build(BuildContext context) {
    return Stack(
      children: [
        widget.child,
        const PushAlertToastOverlay(),
      ],
    );
  }
}

/// Giải thích mục đích trước khi Android hiện popup xin quyền.
class _PushOptInDialog extends StatelessWidget {
  const _PushOptInDialog();

  @override
  Widget build(BuildContext context) {
    return AlertDialog(
      icon: const Icon(Icons.notifications_active_rounded),
      title: const Text('Nhận cảnh báo thời tiết?'),
      content: const Text(
        'Ứng dụng có thể gửi thông báo khi một trạm vượt ngưỡng nhiệt độ, độ ẩm, '
        'gió, mưa hoặc gặp lỗi cảm biến — kể cả khi bạn không mở ứng dụng.\n\n'
        'Bạn có thể đổi lựa chọn bất cứ lúc nào trong Cài đặt.',
      ),
      actions: [
        TextButton(
          onPressed: () => Navigator.of(context).pop(false),
          child: const Text('Để sau'),
        ),
        FilledButton(
          onPressed: () => Navigator.of(context).pop(true),
          child: const Text('Bật cảnh báo'),
        ),
      ],
    );
  }
}
