# Kế hoạch triển khai P07 — Live, WebSocket và Alerts

**Tài liệu đối chiếu:** [`docs/plans/07-live-alerts-and-websocket.md`](plans/07-live-alerts-and-websocket.md)  
**Trạng thái:** Proposed (chờ review trước khi triển khai)  
**Phạm vi:** Supabase Postgres, Backend (`adht-weather-backend`), Flutter App (`adht-weather-app`), Firmware ESP32 (`adht-weather-firmware`), Simulator (`tools/simulate_nodes.py`).

---

## 1. Khảo sát hiện trạng trước P07

### 1.1 Backend (`adht-weather-backend`)
- **WebSocket ([`telemetry.gateway.ts`](../adht-weather-backend/src/modules/websocket/telemetry.gateway.ts)):**
  - Đã có xác thực token ở `handleConnection` (`API_AUTH_TOKEN`, P01) và `subscribe_station` (join room `station:{device_id}`).
  - **Hạn chế:**
    1. `broadcastStatus(data)` (dòng 107–109) vẫn dùng `this.server?.emit('status', data)` tới **mọi socket**, chưa lọc theo `station:{device_id}`.
    2. `broadcastTelemetry(data)` (dòng 99–104) vẫn gửi telemetry cho socket chưa subscribe phòng nào (`stationRooms.length === 0`).
    3. `handleSubscribeStation` (dòng 72–85) chưa kiểm tra `auth.allowedDevices` (quyền truy cập trạm) và chưa có `unsubscribe_station` / cleanup lease khi disconnect hoặc revoke.
- **MQTT Ingestion ([`mqtt.service.ts`](../adht-weather-backend/src/modules/mqtt/mqtt.service.ts)):**
  - `topic === 'adht/weather/status'` (dòng 331–334) chuyển thẳng payload sang `broadcastStatus(data)`, không kiểm tra `boot_id`, `status_seq` hay timestamp → LWT/retained cũ có thể đánh offline nhầm session mới.
  - Telemetry v1 (`adht/weather/{id}/telemetry`) gọi `saveTelemetry` (khi `V2_CUTOVER_ENABLED=false`), rồi `broadcastTelemetry` và `checkAndAlert`. Khi `V2_CUTOVER_ENABLED=true`, v1 chỉ broadcast WS + alert nhưng chưa có bảng/trạng thái `current` tách biệt khỏi history và chưa kiểm tra thứ tự `observed_at` mới hơn.
  - Chưa có cơ chế **Live lease TTL / reference counting** để điều khiển luồng live của thiết bị theo số viewer đang xem.
- **Notifications & Alerts ([`notifications.service.ts`](../adht-weather-backend/src/modules/notifications/notifications.service.ts)):**
  - Đã có Firebase Admin SDK (`sendPushNotification`, `registerToken`), nhưng:
    1. Ngưỡng cảnh báo (`this.thresholds`, dòng 31) là **tĩnh toàn cục** từ env, không đọc cấu hình riêng từng trạm trong `station_state.desired_config` (P06).
    2. Cooldown/dedup (`this.alerts = new Map()`, dòng 27) chỉ nằm trong **RAM** → mất trạng thái khi restart và không chống trùng khi chạy nhiều instance backend.
    3. Chưa có khái niệm `SENSOR_FAULT` / `stale` để chặn numeric alert giả khi cảm biến DHT lỗi hoặc dữ liệu quá hạn.

### 1.2 Flutter App (`adht-weather-app`)
- **Networking ([`pubspec.yaml`](../adht-weather-app/pubspec.yaml), `lib/data/network/`):**
  - Hiện chỉ có REST qua `DioClient` (`weather_api_service.dart`, `device_api_service.dart`). **Chưa có** `socket_io_client` hay `WeatherSocketService`.
  - **Chưa có** đăng ký FCM token (`/api/notifications/register-token`) và xử lý mở app từ notification.
  - Trạng thái online/offline trên UI chưa tách bạch với HTTP 200 hoặc sensor fault/stale.

### 1.3 Firmware ESP32 (`adht-weather-firmware`)
- **Status & LWT ([`mqtt_manager.cpp`](../adht-weather-firmware/src/network/mqtt_manager.cpp), [`config.h`](../adht-weather-firmware/src/config.h)):**
  - LWT và bản tin online hiện publish lên topic chung `adht/weather/status` (không có `boot_id`, `status_seq`, `sensor_ok`, `dht_fault`).
- **Telemetry & Local Alarm ([`main.cpp`](../adht-weather-firmware/src/main.cpp)):**
  - Local alarm đã kiểm tra `weather.has_valid_dht && weather.dht_ok` (dòng 453–468) để không báo động nhiệt/ẩm giả khi DHT lỗi — đây là điểm tốt sẵn có.
  - Tuy nhiên telemetry 5s gửi liên tục bất kể có viewer hay không; chưa có topic `.../live` để nhận lease và chưa có topic `.../events` để báo event transition (`SENSOR_FAULT`, `ALERT_RAISED`, ...).

---

## 2. Phân tích & Đánh giá rủi ro

| Vấn đề | Tác động nếu không xử lý | Giải pháp P07 |
| :--- | :--- | :--- |
| WS broadcast status toàn cục & socket không room | Rò rỉ trạng thái/dữ liệu chéo giữa các trạm | Ép room `station:{device_id}`, kiểm tra `allowedDevices` khi subscribe, bỏ broadcast cho socket chưa join room |
| Retained status / LWT cũ từ session trước | Session vừa online lại bị đánh dấu offline sai | Dùng topic per-device `adht/weather/{id}/status` kèm `(boot_id, status_seq)`, chỉ cập nhật khi mới hơn |
| Không có Live lease | Thiết bị gửi live 5s liên tục dù không ai xem; tốn băng thông/broker | `live_leases` TTL + reference counting; app chỉ giữ lease khi foreground |
| Alert thresholds tĩnh & dedup trong RAM | Sai ngưỡng riêng của trạm; bắn trùng FCM khi restart/multi-instance | Đọc `station_state.desired_config` per-station; dedup/cooldown nguyên tử trong bảng `alert_deliveries` |
| Sensor lỗi gửi numeric alert giả | Báo động cháy/ẩm sai khi DHT11 đứt dây hoặc dữ liệu cũ | Truyền `dht_ok` / `sensor_ok`; chặn numeric alert khi lỗi/stale và phát cảnh báo `SENSOR_FAULT` riêng |

---

## 3. Hợp đồng dữ liệu & MQTT Topics P07

Tách biệt hoàn toàn với `.../telemetry/log` (P04 history) và `.../ack` (P06 operations):

1. **Availability / Status (FW → BE):** `adht/weather/{device_id}/status` (LWT dùng **QoS 1, retain**; `PubSubClient::publish` gửi ở **QoS 0, retain=true** kèm slot `pendingStatusPayload` riêng trên FW để phát lại có `retain=true` khi reconnect — không bị backlog telemetry ghi đè; nâng lên QoS 1 khi chuyển sang ESP-MQTT)
   ```json
   {
     "schema_version": 2,
     "device_id": "adht_weather_01",
     "deployment_id": "dep-001",
     "boot_id": "a1b2c3d4...",
     "boot_counter": 12,
     "status_seq": 3,
     "status": "online",
     "sensor_ok": true,
     "dht_fault": false,
     "observed_at": "2026-11-28T16:40:00Z"
   }
   ```
   *(LWT dùng cùng topic per-device với `status: "offline"` và `boot_id` của phiên đó; giai đoạn chuyển tiếp BE vẫn đọc thêm `adht/weather/status` cũ.)*

2. **Live Lease (BE → FW):** `adht/weather/{device_id}/live` (QoS 1, không retain)
   ```json
   {
     "active": true,
     "lease_ttl_sec": 45,
     "interval_ms": 5000,
     "lease_version": 123
   }
   ```
   `lease_version` chỉ lấy từ RPC database (kể cả lệnh phát lại sau broker reconnect). RPC khóa theo `device_id` trước khi thay đổi lease/đếm viewer và cấp version; firmware bỏ qua lệnh có version cũ. Khi RPC lỗi, backend không phát lệnh live với version tự tạo.

3. **Event Transitions (FW → BE):** `adht/weather/{device_id}/events` (`PubSubClient::publish` gửi ở **QoS 0, không retain** kèm `backlog` retry trên FW khi mất kết nối/publish lỗi; chấp nhận giới hạn không có PUBACK từ broker cho tới khi chuyển sang ESP-MQTT để nâng QoS 1)
   - *Giới hạn P07:* `backlog` trên firmware hiện nằm ở RAM với dung lượng hữu hạn (`12` bản ghi), nên event có thể mất nếu đầy hàng đợi hoặc ESP32 reboot trước khi gửi; QoS 0 cũng không xác nhận broker đã nhận. Cơ chế này xử lý mất kết nối ngắn trong cùng một lần chạy thiết bị — nếu cần bảo đảm event qua reboot hoặc giao nhận chắc chắn, cần thiết kế hàng đợi lưu bền vững (NVS/LittleFS) và cơ chế xác nhận riêng.
   ```json
   {
     "schema_version": 2,
     "event_id": "adht_weather_01:boot123:17",
     "device_id": "adht_weather_01",
     "deployment_id": "dep-001",
     "boot_id": "boot123",
     "seq": 17,
     "type": "SENSOR_FAULT",
     "metric": "dht11",
     "active": true,
     "observed_at": "2026-11-28T16:41:00Z"
   }
   ```

---

## 4. Thiết kế chi tiết theo từng tầng

### 4.1 Database (Supabase Postgres — `docs/p07-live-alerts-migration.sql`)
- **`public.station_availability`**:
  - `device_id text PRIMARY KEY REFERENCES public.devices(device_id) ON DELETE RESTRICT`
  - `deployment_id text`, `boot_id text`, `status_seq integer NOT NULL DEFAULT 0`
  - `status text NOT NULL DEFAULT 'offline' CHECK (status IN ('online','offline'))`
  - `sensor_ok boolean NOT NULL DEFAULT true`, `dht_fault boolean NOT NULL DEFAULT false`
  - `last_seen_at timestamptz`, `online_status_observed_at timestamptz` (mốc online do firmware cung cấp, tách khỏi thời điểm LWT đến broker), `latest_observed_at timestamptz`, `latest_telemetry jsonb`
  - `updated_at timestamptz NOT NULL DEFAULT now()`
- **`public.live_leases`**:
  - `device_id text NOT NULL REFERENCES public.devices(device_id) ON DELETE RESTRICT`
  - `viewer_id text NOT NULL`, `expires_at timestamptz NOT NULL`, `updated_at timestamptz NOT NULL DEFAULT now()`
  - `PRIMARY KEY (device_id, viewer_id)`
- **`public.alert_deliveries`**:
  - `device_id text NOT NULL REFERENCES public.devices(device_id) ON DELETE RESTRICT`
  - `alert_type text NOT NULL`, `is_active boolean NOT NULL DEFAULT false`
  - `last_event_id text`, `last_sent_at timestamptz`, `cooldown_until timestamptz`
  - `PRIMARY KEY (device_id, alert_type)`
- Bật RLS + `REVOKE ALL ... FROM PUBLIC, anon, authenticated` + `GRANT ... TO service_role` + hàm RPC/atomic upsert cho status guard, lease ref-count, và alert dedup.

### 4.2 Backend (`adht-weather-backend`)
1. **`TelemetryGateway` ([`telemetry.gateway.ts`](../adht-weather-backend/src/modules/websocket/telemetry.gateway.ts)):**
   - Thêm kiểm tra quyền `allowedDevices` trong `subscribe_station`.
   - Thêm `@SubscribeMessage('unsubscribe_station')` và `@SubscribeMessage('renew_live_lease')`.
   - `broadcastTelemetry` & `broadcastStatus(deviceId, data)` chỉ emit tới `this.server.to(\`station:${deviceId}\`)`; bỏ emit toàn cục và bỏ emit cho socket chưa join room.
   - `handleDisconnect` giải phóng toàn bộ lease của `client.id`.
2. **`LiveLeaseService` (module `websocket` hoặc `devices`):**
   - `acquireLease(deviceId, viewerId)`, `renewLease(deviceId, viewerId)`, `releaseViewer(viewerId)`.
   - Timer `unref()` mỗi `10s` dọn lease hết hạn; publish `adht/weather/{device_id}/live` khi viewer count chuyển `0 → 1` hoặc `1 → 0`.
3. **`MqttService` ([`mqtt.service.ts`](../adht-weather-backend/src/modules/mqtt/mqtt.service.ts)):**
   - Subscribe thêm `adht/weather/+/status` và `adht/weather/+/events`.
   - Áp dụng guard `(boot_id, status_seq)` / `observed_at` khi cập nhật `station_availability` và `latest_telemetry`.
   - Gắn `sensor_ok` / `dht_fault` (nếu có) và chỉ gọi `checkAndAlert` với dữ liệu hợp lệ (không stale).
4. **`NotificationsService` ([`notifications.service.ts`](../adht-weather-backend/src/modules/notifications/notifications.service.ts)):**
   - Đọc `desired_config` theo `device_id` từ `station_state` (cache ngắn hoặc query nhẹ, fallback `this.thresholds`), tôn trọng `auto_warning`.
   - Bỏ qua numeric alert (`HIGH_TEMP`, `LOW_TEMP`, `HIGH_HUMIDITY`) khi `dht_fault === true` hoặc `sensor_ok === false`; phát cảnh báo `SENSOR_FAULT` riêng khi chuyển trạng thái.
   - Dùng `alert_deliveries` trong Postgres để chống gửi trùng FCM qua retry / restart / multi-instance.

### 4.3 Flutter App (`adht-weather-app`)

> Phần FCM trên Android được cập nhật riêng tại [kế hoạch cảnh báo đẩy Android](android-push-alerts-implementation-plan.md). Các bước dưới đây ghi lại phạm vi P07 trước đó.

1. **Dependencies ([`pubspec.yaml`](../adht-weather-app/pubspec.yaml)):** thêm `socket_io_client` (FCM `firebase_messaging` có thể bật theo feature flag nếu project đã cấu hình `google-services.json`).
2. **`WeatherSocketService` (`lib/data/network/weather_socket_service.dart`):**
   - Kết nối `/ws/telemetry` với `auth: {'token': ApiConstants.apiAuthToken}`.
   - Quản lý `subscribe_station`, `unsubscribe_station`, `renew_live_lease` (chu kỳ `20s`).
3. **Foreground Lifecycle (`WidgetsBindingObserver`):**
   - Chỉ giữ WS + lease khi app `resumed`; vào `paused`/`inactive` hoặc logout thì release lease & đóng socket; khi `resumed` thì reconnect + gọi REST `/weather/latest` để reconcile.
4. **UI Availability & Fault Badges:**
   - Hiển thị rõ trạng thái `Online` / `Offline` / `Lỗi cảm biến` / `Dữ liệu cũ` trên Hero card dựa vào dữ liệu availability thực tế, không tự suy đoán online từ HTTP 200.

### 4.4 Firmware ESP32 (`adht-weather-firmware`) & Simulator (`tools/simulate_nodes.py`)
1. **Firmware ([`mqtt_manager.cpp`](../adht-weather-firmware/src/network/mqtt_manager.cpp), [`main.cpp`](../adht-weather-firmware/src/main.cpp), [`config.h`](../adht-weather-firmware/src/config.h)):**
   - Chuyển LWT + online status sang `adht/weather/{DEVICE_ID}/status` kèm `boot_id`, `status_seq`, `sensor_ok`, `dht_fault`.
   - Thêm subscribe `adht/weather/{DEVICE_ID}/live` và cờ `ENABLE_LIVE_LEASE_GATE` (mặc định `0` để tương thích ngược, bật `1` khi canary): khi bật, hết lease chỉ dừng telemetry 5s, vẫn giữ `minute_log` 60s, `status`, `events` và local buzzer/LED offline.
   - Phát event transition lên `adht/weather/{DEVICE_ID}/events` khi cảm biến DHT lỗi/hồi phục hoặc cảnh báo đổi trạng thái.
2. **Simulator ([`simulate_nodes.py`](../tools/simulate_nodes.py)):**
   - Cập nhật tương ứng per-device status (`boot_id`, `status_seq`), nhận `.../live` lease, và phát `.../events` để test đa viewer/TTL/alert trên simulator.

---

## 5. Kế hoạch triển khai theo chặng & Rollout

### Thay trạm hoặc xóa NVS

`boot_counter` nằm trong NVS. Nếu xóa flash/NVS hoặc thay ESP32 nhưng giữ `device_id`, phải cấp `DEPLOYMENT_ID` mới cho firmware, dừng phiên thiết bị cũ và xóa retained status của phiên cũ trên broker. Trong Supabase SQL editor, sau khi kiểm tra đúng `device_id` và deployment cũ, chạy một transaction có điều kiện:

```sql
UPDATE public.station_availability
SET deployment_id = 'NEW_DEPLOYMENT_ID', boot_id = NULL, boot_counter = NULL,
    status_seq = 0, status = 'offline', last_seen_at = NULL, updated_at = now()
WHERE device_id = 'TARGET_DEVICE_ID' AND deployment_id = 'OLD_DEPLOYMENT_ID';
```

Xác nhận đúng một hàng được cập nhật, sau đó restart backend để xóa cache status trong RAM và khởi động thiết bị với deployment mới. RPC sẽ từ chối status mang deployment cũ. Không tự động chấp nhận counter bị lùi, vì không phân biệt được thiết bị vừa cấp lại với bản tin boot cũ đến muộn.

1. **Chặng 1 — SQL & Backend:**
   - Tạo `docs/p07-live-alerts-migration.sql` và chạy trên Supabase.
   - Cập nhật `SupabaseService`, `TelemetryGateway`, `LiveLeaseService`, `MqttService`, `NotificationsService` + unit tests (`ws rooms/auth`, `lease TTL/ref-count`, `stale LWT guard`, `per-station alert & DB FCM dedup`).
2. **Chặng 2 — Flutter App:**
   - Thêm `WeatherSocketService`, `WidgetsBindingObserver` foreground lease, UI availability/fault badges + widget/unit tests.
3. **Chặng 3 — Firmware & Simulator Canary:**
   - Cập nhật firmware (giữ `ENABLE_LIVE_LEASE_GATE=0` mặc định, canary bật `1` trên 1 trạm/simulator), cập nhật `simulate_nodes.py` + `test_simulate_nodes.py`.
   - Rollback an toàn: tắt feature flag WS/live lease ở App/FW sẽ quay về REST `/weather/latest` + live 5s mà không ảnh hưởng local alarm hay history v2.

---

## 6. Đối chiếu tiêu chí nghiệm thu P07

| Tiêu chí trong `07-live-alerts-and-websocket.md` | Cách đáp ứng trong kế hoạch |
| :--- | :--- |
| User không đọc/subscribe chéo station; revoke/logout đóng room/lease | `TelemetryGateway` kiểm tra `allowedDevices`, bỏ emit cho socket chưa join room, `unsubscribe_station` + `handleDisconnect` release lease |
| Một device có nhiều viewer nhưng một live stream; TTL dọn session mất kết nối | `live_leases` reference counting (`0→1` mới bật, `1→0` mới tắt) + timer `unref()` dọn lease hết hạn |
| Status cũ/LWT cũ không đánh offline session mới; stale sensor không tạo numeric alert giả | Per-device status với `(boot_id, status_seq)` guard + `dht_fault`/`sensor_ok` tách riêng khỏi numeric alert |
| Replay/event duplicate không tạo push trùng theo policy | `alert_deliveries` upsert nguyên tử trong Postgres + per-station `desired_config` |
| Không có viewer thì live chấm dứt; history chỉ nhận log theo cadence | `ENABLE_LIVE_LEASE_GATE` dừng telemetry 5s khi hết lease, giữ `minute_log` 60s độc lập |
