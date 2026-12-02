import 'dart:developer' as dev;

import 'package:firebase_core/firebase_core.dart';
import 'package:flutter/foundation.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'core/theme/app_theme.dart';
import 'data/network/firebase_push_notification_service.dart';
import 'providers/push_notification_provider.dart';
import 'providers/theme_mode_provider.dart';
import 'views/screens/main_dashboard_screen.dart';
import 'views/widgets/common/push_notification_host.dart';

Future<void> main() async {
  WidgetsFlutterBinding.ensureInitialized();
  runApp(
    ProviderScope(
      overrides: await _pushOverrides(),
      child: const WeatherMonitoringApp(),
    ),
  );
}

/// Cảnh báo đẩy chỉ hỗ trợ Android; nền tảng khác (và khi Firebase lỗi) dùng bản no-op.
Future<List<Override>> _pushOverrides() async {
  if (kIsWeb || defaultTargetPlatform != TargetPlatform.android) return const [];
  try {
    await Firebase.initializeApp();
    return [
      pushNotificationServiceProvider.overrideWithValue(FirebasePushNotificationService()),
    ];
  } catch (e) {
    dev.log('Khởi tạo Firebase thất bại, tắt cảnh báo đẩy: ${e.runtimeType}');
    return const [];
  }
}

/// Gốc ứng dụng Weather Monitoring Mobile App
class WeatherMonitoringApp extends ConsumerStatefulWidget {
  const WeatherMonitoringApp({super.key});

  @override
  ConsumerState<WeatherMonitoringApp> createState() => _WeatherMonitoringAppState();
}

class _WeatherMonitoringAppState extends ConsumerState<WeatherMonitoringApp> {
  final _navigatorKey = GlobalKey<NavigatorState>();

  @override
  Widget build(BuildContext context) {
    final themeMode = ref.watch(themeModeProvider);

    return MaterialApp(
      title: 'Weather Monitoring',
      debugShowCheckedModeBanner: false,
      navigatorKey: _navigatorKey,
      theme: AppTheme.lightTheme,
      darkTheme: AppTheme.darkTheme,
      themeMode: themeMode,
      builder: (context, child) => PushNotificationHost(
        navigatorKey: _navigatorKey,
        child: child ?? const SizedBox.shrink(),
      ),
      home: const MainDashboardScreen(),
    );
  }
}
