# Tài liệu Các Luồng Dữ liệu trong Hệ thống ADHT Weather (Phục vụ Bảo vệ)

Tài liệu mô tả toàn bộ **7 luồng dữ liệu end-to-end** đi qua 4 tầng **ESP32 (Firmware) $\leftrightarrow$ EMQX Broker (MQTT/TLS) $\leftrightarrow$ NestJS (Backend) + Supabase/FCM $\leftrightarrow$ Flutter App**, đối chiếu trực tiếp với mã nguồn thực tế.

---

## Tổng quan bản đồ kết nối & giao thức

```mermaid
flowchart LR
    ESP["ESP32 Trạm quan trắc"] <-->|"MQTT over TLS 8883"| MQTT["EMQX Cloud Broker"]
    MQTT <-->|"MQTT Client (Queue 200)"| BE["NestJS Backend"]
    BE <-->|"REST / RPC"| DB[("Supabase PostgreSQL")]
    BE -->|"Firebase Admin SDK"| FCM["Firebase Cloud Messaging"]
    BE <-->|"Socket.IO (WebSocket)"| APP["Flutter App"]
    APP <-->|"REST API (Dio)"| BE
    FCM -->|"Push Topic: adht_weather_alerts"| APP
    APP <-->|"Offline Cache"| LOCAL[("SQLite + File Storage")]
```

---

## Luồng 1: Dữ liệu đo tức thời (`v1` Live Telemetry) & Live Lease

Mục đích: Chỉ bật luồng gửi nhanh mỗi **5 giây** khi thực sự có người dùng đang mở App xem trạm, tránh lãng phí băng thông và tài nguyên.

```mermaid
sequenceDiagram
    autonumber
    participant App as Flutter App
    participant WS as Backend (LiveLeaseService)
    participant MQTT as EMQX Broker
    participant ESP as ESP32 Firmware

    App->>WS: Socket.IO emit "subscribe_station" (deviceId)
    WS->>WS: acquireLease (TTL = 45s) -> viewer 0 -> 1
    WS->>MQTT: Publish "adht/weather/{id}/live" (active=true)
    MQTT->>ESP: Bật chế độ phát live 5s
    loop Mỗi 5 giây khi còn lease
        ESP->>MQTT: Publish "adht/weather/{id}/telemetry" (v1)
        MQTT->>WS: MqttService nhận & validate
        WS-->>App: Socket.IO emit "telemetry" tới room station:{id}
    end
    loop Mỗi 20 giây (App ở Foreground)
        App->>WS: Socket.IO emit "renew_live_lease"
    end
    Note over App,ESP: Khi App vào Background hoặc đóng -> hết TTL 45s -> ESP32 tự ngắt live 5s
```

- **Đặc điểm:** Dữ liệu `v1` dùng để hiển thị realtime trên Dashboard và phát cảnh báo tức thời, **không** ghi toàn bộ mẫu 5s vào bảng lịch sử dài hạn.

---

## Luồng 2: Dữ liệu lịch sử tin cậy theo phút (`v2` Minute Log & Backlog)

Mục đích: Lưu trữ dữ liệu lịch sử chính xác (min/max/avg, xung mưa delta) và tự động bù dữ liệu nếu trạm bị rớt mạng tạm thời.

```mermaid
flowchart TD
    A["ESP32 tích lũy 60s (DHT 2.5s, Wind 5s, Rain tips)"] --> B{"Có kết nối MQTT?"}
    B -->|"Có"| C["Publish adht/weather/{id}/telemetry/log"]
    B -->|"Mất mạng"| D["Lưu vào MQTT Backlog Ring Buffer"]
    D -->|"Có mạng lại"| C
    C --> E["Backend MqttService (Queue max 200, concurrency 4)"]
    E --> F["Xác thực device_id + deployment_id & payload <= 8192B"]
    F --> G["Chống trùng (RAM + Postgres idempotency)"]
    G --> H["Quy đổi rainfall_mm = delta_tips * 0.78964 mm"]
    H --> I[("Lưu vào Supabase PostgreSQL")]
```

- **Điểm cần nhấn mạnh khi bảo vệ:**
  - ESP32 gửi `tip_count_start`, `tip_count_end` và `calibration_version = "rain-bucket-v1"`. Backend quy đổi theo bảng hằng số `RAIN_CALIBRATION_MM_PER_TIP` trong `minute-log-v2.ts` để đảm bảo nhất quán.
  - Nếu mất mạng, backlog được gửi bù và chống ghi trùng bằng khóa định danh duy nhất của bản tin phút.

---

## Luồng 3: Truy vấn lịch sử & Fallback Offline trên App

Mục đích: Hiển thị nhanh khi mở App và vẫn xem được dữ liệu gần nhất khi điện thoại mất Internet.

1. **Khi có mạng:**
   - `WeatherDashboardNotifier` gọi song song qua REST (`DioClient`):
     - `GET /api/weather/latest?device_id=...`
     - `GET /api/weather/history?device_id=...` (trong ngày / 7 ngày)
     - `GET /api/devices/:id/state` (lấy `availability` và cấu hình hiện tại)
   - Dữ liệu nhận về được ghi vào **SQLite (`AppDatabase`)** gồm 3 bảng `weather_inday`, `weather_week`, `sync_cursors` và lưu bản mới nhất vào **`LatestWeatherFileStorage`**.
2. **Khi mất mạng:**
   - `AppWeatherRepository` tự động đọc fallback từ SQLite + file cache theo đúng `station_id` đang chọn, gắn cờ `isOnline = false` để giao diện báo trạng thái offline/dữ liệu cũ.
3. **Chống lẫn dữ liệu khi đổi trạm nhanh:**
   - `_activeRequestId` (Dashboard) và `_activeLoadId` (Settings) hủy bỏ kết quả HTTP trả về muộn của trạm trước đó.

---

## Luồng 4: Trạng thái Online/Offline & Sự kiện lỗi cảm biến

Mục đích: Phản ánh chính xác trạm đang kết nối hay mất kết nối, đồng thời ngăn gói LWT cũ ghi đè trạng thái mới.

```mermaid
sequenceDiagram
    autonumber
    participant ESP as ESP32 Firmware
    participant MQTT as EMQX Broker
    participant BE as Backend (MqttService)
    participant DB as Supabase (station_availability)
    participant App as Flutter App

    ESP->>MQTT: Connect + đăng ký LWT ("status": "offline")
    ESP->>MQTT: Publish "adht/weather/{id}/status" ("status": "online", boot_id, boot_counter, status_seq)
    MQTT->>BE: Forward status
    BE->>DB: RPC upsert_station_availability (kiểm tra boot_counter & status_seq)
    alt Hợp lệ (không phải boot cũ)
        DB-->>BE: applied = true
        BE-->>App: Socket.IO emit "status"
    else Gói tin boot cũ (stale_boot_counter)
        DB-->>BE: applied = false -> Bỏ qua
    end
```

- **Lỗi cảm biến DHT (`SENSOR_FAULT`):** Nếu quá `15s` (`DHT_ERROR_TIMEOUT_MS`) không đọc được mẫu DHT hợp lệ, ESP32 phát sự kiện lên `adht/weather/{id}/events` và cập nhật `dht_fault = true` trong `status` để Backend cảnh báo và App hiện badge lỗi.

---

## Luồng 5: Điều khiển tức thời từ xa (`Command`)

Mục đích: Điều khiển thiết bị (`led`, `buzzer`, `reboot`, `reset_rain`) và theo dõi xác nhận thực thi từ phần cứng.

```mermaid
sequenceDiagram
    autonumber
    participant App as Flutter App (SettingsScreen)
    participant BE as Backend (DevicesController)
    participant DB as Supabase (device_operations)
    participant MQTT as EMQX Broker
    participant ESP as ESP32 Firmware

    App->>BE: POST /api/devices/{id}/command (cmd, arg, request_id)
    BE->>DB: Tạo operation (status = "queued")
    BE->>MQTT: Publish "adht/weather/{id}/command" (status = "published")
    BE-->>App: Trả về operationId & status hiện tại
    MQTT->>ESP: Nhận lệnh & thực thi phần cứng
    ESP->>MQTT: Gửi ACK kết quả thực thi
    MQTT->>BE: Cập nhật operation -> "applied" (hoặc "failed")
    opt Người dùng bấm "Kiểm tra" khi chưa kết thúc
        App->>BE: GET /api/devices/{id}/operations/{operationId}
        BE-->>App: Trả về trạng thái mới nhất
    end
```

---

## Luồng 6: Đồng bộ cấu hình ngưỡng cảnh báo (`Config Alert`)

Mục đích: Cập nhật các ngưỡng (`temp_max`, `temp_min`, `humi_max`, `wind_max`, `rain_max`, `auto_warning`, `buzzer`) xuống ESP32 và kiểm soát phiên bản tránh ghi đè xung đột.

1. App gọi `PUT /api/devices/:id/config` kèm `expected_version`.
2. Backend kiểm tra phiên bản, tăng `desired_version`, lưu bản ghi `device_operations`, rồi publish xuống topic `adht/weather/<deviceId>/config`.
3. ESP32 nhận cấu hình, kiểm tra hợp lệ, lưu bền vững vào bộ nhớ NVS (`Preferences`) và gửi ACK ngược lại Backend.
4. Backend cập nhật `reported_version` và `reported_config` $\rightarrow$ App hiển thị trạng thái đồng bộ (`Đã áp dụng cấu hình` hoặc `Đang chờ trạm cập nhật cấu hình...`).

---

## Luồng 7: Đánh giá cảnh báo & Thông báo đẩy (FCM)

Mục đích: Phát hiện vượt ngưỡng từ cả luồng `v1`, `v2` và sự cố cảm biến, gửi thông báo đẩy tới mọi thiết bị đã đăng ký mà không gây spam.

```mermaid
flowchart TD
    IN["Telemetry v1 / Minute Log v2 / Event SENSOR_FAULT"] --> POL["NotificationsService đọc policy trạm (cache 15s)"]
    POL --> CHK{"auto_warning bật & vượt ngưỡng?"}
    CHK -->|"Không"| CLR["Cập nhật trạng thái an toàn theo từng nguồn (live/v2)"]
    CHK -->|"Có"| CLM["claimAlertDelivery (Cooldown 5 phút trên RAM + Supabase)"]
    CLM -->|"Đang trong cooldown"| SKIP["Bỏ qua (không spam)"]
    CLM -->|"Hợp lệ"| SEND["Firebase Admin gửi tới topic adht_weather_alerts"]
    SEND -->|"Lỗi gửi"| RB["releaseAlertDelivery (rollback cooldown)"]
    SEND -->|"Thành công"| APP{"Trạng thái Flutter App"}
    APP -->|"Foreground"| FG["onMessage -> lưu recentAlerts + tăng unread + toast"]
    APP -->|"Background / Terminated"| BG["Android hiện thông báo -> chạm mở qua onMessageOpenedApp / getInitialMessage"]
```

---

## Tóm tắt nhanh các Topic MQTT & Endpoints chính

| Kênh / Endpoint | Hướng đi | Chức năng |
| --- | --- | --- |
| `adht/weather/<id>/telemetry` | ESP32 $\rightarrow$ Backend | Telemetry live `v1` (chu kỳ 5s khi có viewer) |
| `adht/weather/<id>/telemetry/log` | ESP32 $\rightarrow$ Backend | Minute log `v2` (chu kỳ 60s, idempotent, hỗ trợ backlog) |
| `adht/weather/<id>/status` | ESP32 $\rightarrow$ Backend | Trạng thái `online`/`offline` (LWT), `boot_counter`, `dht_fault` |
| `adht/weather/<id>/events` | ESP32 $\rightarrow$ Backend | Sự kiện tức thời (như `SENSOR_FAULT`) |
| `adht/weather/<id>/live` | Backend $\rightarrow$ ESP32 | Bật/tắt chế độ phát live 5s theo Live Lease |
| `adht/weather/<id>/command` | Backend $\rightarrow$ ESP32 | Lệnh điều khiển `led`, `buzzer`, `reboot`, `reset_rain` |
| `adht/weather/<id>/config` | Backend $\rightarrow$ ESP32 | Đồng bộ cấu hình ngưỡng cảnh báo xuống NVS |
| `GET /api/weather/latest`, `history` | App $\rightarrow$ Backend | Lấy số liệu mới nhất và lịch sử biểu đồ |
| `GET /api/devices/:id/state` | App $\rightarrow$ Backend | Lấy trạng thái trạm (`availability`), cấu hình & operation gần nhất |
| `POST /api/devices/:id/command`, `PUT /config` | App $\rightarrow$ Backend | Gửi lệnh điều khiển và cập nhật cấu hình |
| `GET /api/health`, `/ready`, `/metrics` | Giám sát $\rightarrow$ Backend | Kiểm tra liveness, readiness DB và metrics ingest/FCM |
