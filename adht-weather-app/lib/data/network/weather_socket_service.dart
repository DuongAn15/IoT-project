import 'dart:async';

import 'package:flutter/foundation.dart';
import 'package:socket_io_client/socket_io_client.dart' as io;

import '../../core/constants/api_constants.dart';

/// Quản lý kết nối WebSocket `/ws/telemetry` và vòng đời Live Lease ở chế độ foreground.
class WeatherSocketService {
  io.Socket? _socket;
  Timer? _renewTimer;
  String? _activeDeviceId;
  bool _isForeground = true;
  bool _disposed = false;

  void Function(Map<String, dynamic> payload)? onTelemetry;
  void Function(Map<String, dynamic> payload)? onStatus;
  void Function(Map<String, dynamic> payload)? onEvent;

  String? get activeDeviceId => _activeDeviceId;
  bool get isForeground => _isForeground;
  bool get isConnected => _socket?.connected ?? false;

  /// Kết nối và đăng ký nhận dữ liệu live cho [deviceId] nếu app đang ở foreground.
  void subscribeStation(String deviceId) {
    final trimmed = deviceId.trim();
    if (trimmed.isEmpty || _disposed) return;

    if (_activeDeviceId != null && _activeDeviceId != trimmed) {
      _emitUnsubscribe(_activeDeviceId!);
    }
    _activeDeviceId = trimmed;

    if (_isForeground) {
      _ensureConnected();
      _emitSubscribe(trimmed);
    }
  }

  /// Giải phóng live lease khi app vào nền hoặc người dùng thoát/đổi phiên.
  void setForeground(bool foreground) {
    if (_disposed || _isForeground == foreground) return;
    _isForeground = foreground;

    if (!foreground) {
      if (_activeDeviceId != null) {
        _emitUnsubscribe(_activeDeviceId!);
      }
      _stopRenewTimer();
      _disconnect();
    } else if (_activeDeviceId != null) {
      _ensureConnected();
      _emitSubscribe(_activeDeviceId!);
    }
  }

  void _ensureConnected() {
    if (_socket != null) {
      if (!_socket!.connected) {
        _socket!.connect();
      }
      return;
    }

    final baseUri = Uri.parse(ApiConstants.defaultBaseUrl);
    final origin =
        '${baseUri.scheme}://${baseUri.host}${baseUri.hasPort ? ':${baseUri.port}' : ''}';

    final opts = io.OptionBuilder()
        .setTransports(['websocket', 'polling'])
        .setPath('/ws/telemetry')
        .disableAutoConnect()
        .enableReconnection()
        .setReconnectionDelay(2000)
        .setReconnectionDelayMax(15000);

    if (ApiConstants.apiAuthToken.isNotEmpty) {
      opts.setAuth({'token': ApiConstants.apiAuthToken});
    }

    final socket = io.io(origin, opts.build());
    socket.onConnect((_) {
      if (_isForeground && _activeDeviceId != null) {
        _emitSubscribe(_activeDeviceId!);
        _startRenewTimer();
      }
    });
    socket.onDisconnect((_) {
      _stopRenewTimer();
    });
    socket.on('telemetry', (data) {
      if (data is Map) {
        onTelemetry?.call(Map<String, dynamic>.from(data));
      }
    });
    socket.on('status', (data) {
      if (data is Map) {
        onStatus?.call(Map<String, dynamic>.from(data));
      }
    });
    socket.on('event', (data) {
      if (data is Map) {
        onEvent?.call(Map<String, dynamic>.from(data));
      }
    });
    socket.onConnectError((err) {
      debugPrint('[WS] Connect error: $err');
    });

    _socket = socket;
    socket.connect();
  }

  void _emitSubscribe(String deviceId) {
    if (_socket?.connected == true) {
      _socket!.emit('subscribe_station', deviceId);
      _startRenewTimer();
    }
  }

  void _emitUnsubscribe(String deviceId) {
    if (_socket?.connected == true) {
      _socket!.emit('unsubscribe_station', deviceId);
    }
  }

  void _startRenewTimer() {
    _renewTimer?.cancel();
    _renewTimer = Timer.periodic(const Duration(seconds: 20), (_) {
      if (_isForeground &&
          _activeDeviceId != null &&
          _socket?.connected == true) {
        _socket!.emit('renew_live_lease', _activeDeviceId);
      }
    });
  }

  void _stopRenewTimer() {
    _renewTimer?.cancel();
    _renewTimer = null;
  }

  void _disconnect() {
    _socket?.disconnect();
  }

  void dispose() {
    _disposed = true;
    _stopRenewTimer();
    if (_activeDeviceId != null) {
      _emitUnsubscribe(_activeDeviceId!);
    }
    _socket?.dispose();
    _socket = null;
  }
}
