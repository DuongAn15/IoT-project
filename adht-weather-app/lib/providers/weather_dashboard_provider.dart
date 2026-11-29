import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../core/constants/api_constants.dart';
import '../data/models/device_operation_model.dart';
import '../data/models/weather_current_model.dart';
import '../data/models/weather_daily_summary.dart';
import '../data/models/weather_point.dart';
import '../data/network/weather_api_service.dart';
import '../data/network/weather_socket_service.dart';
import '../data/repositories/app_weather_repository.dart';
import '../data/repositories/weather_repository.dart';
import 'database_provider.dart';
import 'device_settings_provider.dart';
import 'weather_dashboard_state.dart';

/// Provider cung cấp dịch vụ mạng WeatherApiService
final weatherApiServiceProvider = Provider<WeatherApiService>((ref) {
  final dioClient = ref.watch(dioClientProvider);
  return WeatherApiService(dioClient);
});

/// Provider quản lý WebSocket `/ws/telemetry` & Live Lease
final weatherSocketServiceProvider = Provider<WeatherSocketService>((ref) {
  final svc = WeatherSocketService();
  ref.onDispose(svc.dispose);
  return svc;
});

final liveSocketEnabledProvider = Provider<bool>((ref) => true);

/// Provider cung cấp WeatherRepository kết nối dữ liệu thực, SQLite cache và file cache
final weatherRepositoryProvider = Provider<WeatherRepository>((ref) {
  final apiService = ref.watch(weatherApiServiceProvider);
  final dao = ref.watch(weatherMonitoringDaoProvider);
  final fileStorage = ref.watch(latestWeatherFileStorageProvider);
  final selectedStationId = ref.watch(selectedDeviceIdProvider);

  return AppWeatherRepository(
    apiService: apiService,
    dao: dao,
    fileStorage: fileStorage,
    currentDeviceId: selectedStationId,
  );
});

/// AsyncNotifier quản lý trạng thái tải dữ liệu và làm mới cho Dashboard
class WeatherDashboardNotifier extends AsyncNotifier<WeatherDashboardState> {
  int _activeRequestId = 0;

  @override
  Future<WeatherDashboardState> build() async {
    final targetDeviceId = ref.watch(selectedDeviceIdProvider);
    final repo = ref.watch(weatherRepositoryProvider);
    final requestId = ++_activeRequestId;

    if (ref.read(liveSocketEnabledProvider)) {
      final socket = ref.read(weatherSocketServiceProvider);
      socket.onTelemetry = applyLiveTelemetry;
      socket.onStatus = applyLiveStatus;
      socket.subscribeStation(targetDeviceId);
    }

    return _fetchDataForStation(repo, targetDeviceId, requestId);
  }

  Future<StationAvailability?> _fetchInitialAvailability(String deviceId) async {
    try {
      final snapshot = await ref
          .read(deviceApiServiceProvider)
          .fetchStationState(deviceId);
      return snapshot.availability;
    } catch (_) {
      return null;
    }
  }

  Future<WeatherDashboardState> _fetchDataForStation(
    WeatherRepository repo,
    String targetDeviceId,
    int requestId,
  ) async {
    final results = await Future.wait([
      repo.getCurrentWeather(),
      repo.getIntraDayData(),
      repo.get7DaysSummary(),
      _fetchInitialAvailability(targetDeviceId),
    ]);

    if (requestId != _activeRequestId ||
        ref.read(selectedDeviceIdProvider) != targetDeviceId) {
      throw StateError('Stale weather response discarded for $targetDeviceId');
    }

    final current = results[0] as WeatherCurrentModel;
    final availability = results[3] as StationAvailability?;
    return WeatherDashboardState(
      current: current,
      intraDayPoints: results[1] as List<WeatherPoint>,
      weeklySummaries: results[2] as List<WeatherDailySummary>,
      lastUpdated: DateTime.now(),
      isOffline: !current.isOnline,
      stationOnline: availability?.isOnline,
      dhtFault: availability?.dhtFault ?? false,
    );
  }

  /// Làm mới dữ liệu khi người dùng kích hoạt Pull-to-refresh
  Future<void> refresh() async {
    final targetDeviceId = ref.read(selectedDeviceIdProvider);
    final repo = ref.read(weatherRepositoryProvider);
    final requestId = ++_activeRequestId;

    if (!state.hasValue) {
      state = const AsyncValue.loading();
    }
    final next = await AsyncValue.guard(() async {
      return _fetchDataForStation(repo, targetDeviceId, requestId);
    });

    if (requestId == _activeRequestId &&
        ref.read(selectedDeviceIdProvider) == targetDeviceId) {
      final previous = state.valueOrNull;
      final fetched = next.valueOrNull;
      if (previous != null &&
          fetched != null &&
          previous.current.timestamp.isAfter(fetched.current.timestamp)) {
        state = AsyncValue.data(
          fetched.copyWith(
            current: previous.current,
            isOffline: fetched.stationOnline == false ? true : previous.isOffline,
            lastUpdated: previous.lastUpdated,
            stationOnline: fetched.stationOnline ?? previous.stationOnline,
            dhtFault: fetched.stationOnline != null
                ? fetched.dhtFault
                : previous.dhtFault,
          ),
        );
      } else {
        state = next;
      }
    }
  }

  /// Chuyển đổi sang trạm quan trắc khác theo station ID thật (tương thích fallback tên hiển thị)
  Future<void> changeStation(String stationIdOrName) async {
    final newDeviceId = ApiConstants.resolveDeviceIdFromStationName(
      stationIdOrName,
    );
    if (ref.read(selectedDeviceIdProvider) == newDeviceId && state.hasValue) {
      return;
    }
    ref.read(selectedDeviceIdProvider.notifier).state = newDeviceId;
  }

  /// Cập nhật dữ liệu tức thời từ WebSocket (chỉ áp dụng cho đúng trạm đang chọn, không ghi history SQLite).
  void applyLiveTelemetry(Map<String, dynamic> payload) {
    final activeId = ref.read(selectedDeviceIdProvider);
    final deviceId = (payload['device_id'] as String?)?.trim();
    if (deviceId == null || deviceId != activeId) return;

    final currentState = state.valueOrNull;
    if (currentState == null) return;

    final temp = (payload['temp'] as num?)?.toDouble();
    final humi = (payload['humi'] as num?)?.toDouble();
    final rain = (payload['rain_rate'] as num?)?.toDouble();
    final wind = (payload['wind_speed'] as num?)?.toDouble();
    if (temp == null || humi == null || rain == null || wind == null) return;

    final hasSensorHealth = payload.containsKey('dht_fault') || payload.containsKey('dht_ok');
    final dhtFault = hasSensorHealth
        ? payload['dht_fault'] == true || payload['dht_ok'] == false
        : currentState.dhtFault;
    final now = DateTime.now();
    state = AsyncValue.data(
      currentState.copyWith(
        current: currentState.current.copyWith(
          temperature: temp,
          humidity: humi,
          rainfall: rain,
          windSpeed: wind,
          timestamp: now,
          isOnline: true,
        ),
        lastUpdated: now,
        isOffline: false,
        stationOnline: true,
        dhtFault: dhtFault,
      ),
    );
  }

  /// Cập nhật trạng thái availability/fault từ WebSocket `status`.
  void applyLiveStatus(Map<String, dynamic> payload) {
    final activeId = ref.read(selectedDeviceIdProvider);
    final deviceId =
        ((payload['device_id'] ?? payload['device']) as String?)?.trim();
    if (deviceId == null || deviceId != activeId) return;

    final currentState = state.valueOrNull;
    if (currentState == null) return;

    final status = payload['status']?.toString();
    final isOnline = status == 'online' ? true : (status == 'offline' ? false : currentState.stationOnline);
    final dhtFault = payload['dht_fault'] == true || payload['sensor_ok'] == false;

    state = AsyncValue.data(
      currentState.copyWith(
        stationOnline: isOnline,
        dhtFault: dhtFault,
        isOffline: isOnline == false ? true : currentState.isOffline,
      ),
    );
  }

  /// Quản lý vòng đời foreground: chỉ giữ WS & live lease khi app hiển thị.
  Future<void> setForegroundActive(bool active) async {
    if (!ref.read(liveSocketEnabledProvider)) return;
    final socket = ref.read(weatherSocketServiceProvider);
    socket.setForeground(active);
    if (active) {
      await refresh();
    }
  }
}

final weatherDashboardProvider =
    AsyncNotifierProvider<WeatherDashboardNotifier, WeatherDashboardState>(() {
      return WeatherDashboardNotifier();
    });
