# Tài liệu Kiến trúc & Cơ chế Vận hành Backend (Phục vụ Bảo vệ)

Tài liệu tổng hợp kiến trúc, luồng dữ liệu, cơ chế đảm bảo độ tin cậy và bảo mật của tầng Backend (`adht-weather-backend`, NestJS + TypeScript), đối chiếu trực tiếp với mã nguồn thực tế.

---

## 1. Tổng quan công nghệ & vai trò

| Thành phần | Công nghệ / Module | Vai trò chính |
| --- | --- | --- |
| Web/API Framework | NestJS (`main.ts`, `app.module.ts`) | Cung cấp REST API (`/api/...`), validation DTO, filter & interceptor chuẩn hóa response |
| Kết nối IoT Broker | `MqttService` (`mqtt` over TLS/SSL 8883) | Nhận telemetry v1, minute log v2, trạng thái LWT/online, ACK lệnh/cấu hình từ trạm |
| Cơ sở dữ liệu | `SupabaseService` (PostgreSQL + RPC) | Lưu lịch sử thời tiết, `station_availability`, `device_operations`, `live_leases`, `alert_deliveries` |
| Thời gian thực | `TelemetryGateway` + `LiveLeaseService` (Socket.IO) | Đẩy dữ liệu trực tiếp xuống App theo từng room `station:<deviceId>` và điều tiết live lease |
| Thông báo đẩy | `NotificationsService` (Firebase Admin SDK) | Đánh giá ngưỡng cảnh báo động theo trạm và gửi FCM tới topic `adht_weather_alerts` |
| Giám sát vận hành | `HealthController` (`/health`, `/health/ready`, `/health/metrics`) | Tách biệt liveness, readiness kết nối DB và metrics vận hành chi tiết |

---

## 2. Luồng tiếp nhận dữ liệu MQTT (`MqttService`)

Để tránh nghẽn event loop khi nhiều trạm gửi dồn dập hoặc khi broker xả backlog, `MqttService` áp dụng hàng đợi nội bộ có kiểm soát:
- **Giới hạn hàng đợi & đồng thời:** `MAX_QUEUE_SIZE = 200`, `MAX_CONCURRENCY = 4`. Khi hàng đợi đầy, bản tin mới bị drop có ghi nhận vào metric `dropped_queue_full`.

### 2.1. Hai luồng dữ liệu song song: Live (`v1`) và Minute Log (`v2`)
1. **Luồng Live (`v1`, chu kỳ ~5 giây khi có người xem):**
   - Topic: `adht/weather/<deviceId>/telemetry` (hoặc legacy topic).
   - Dùng để đẩy ngay lên WebSocket (`telemetry`) cho App hiển thị theo thời gian thực và đánh giá cảnh báo tức thời (`source: 'live'`).
   - Không lưu mọi gói 5 giây xuống bảng lịch sử dài hạn để tránh phình DB.
2. **Luồng Lịch sử tin cậy (`v2`, chu kỳ 60 giây):**
   - Topic: `adht/weather/<deviceId>/telemetry/log`, kiểm tra kích thước tối đa `MAX_V2_PAYLOAD_BYTES = 8192` bytes.
   - Xác thực định danh `device_id` + `deployment_id` (chống thiết bị giả mạo hoặc gửi nhầm deployment).
   - **Quy đổi lượng mưa tại Backend (`minute-log-v2.ts`):** Trạm gửi bộ đếm xung tích lũy (`tip_count_start`, `tip_count_end`) kèm `calibration_version`. Backend tính số xung $\Delta\text{tips} = \text{tip\_count\_end} - \text{tip\_count\_start}$ và nhân với `RAIN_CALIBRATION_MM_PER_TIP['rain-bucket-v1']` (`0.78964 mm/xung`) để ra `rainfall_mm` lưu DB.
   - **Chống ghi trùng (Idempotency):** Dedup bằng khóa định danh log (`MAX_V2_DEDUP_KEYS = 2000` trong RAM kết hợp ràng buộc duy nhất ở Postgres), giúp trạm gửi lại backlog sau khi mất mạng không bị nhân đôi dữ liệu.

---

## 3. Quản lý trạng thái Online/Offline & Chống gói tin cũ (`station_availability`)

Trong mạng MQTT, khi trạm mất điện/rớt mạng rồi khởi động lại nhanh, gói **LWT `"offline"`** của phiên kết nối cũ có thể đến sau gói **`"online"`** của phiên mới. Backend và Postgres RPC `upsert_station_availability` giải quyết bằng 3 lớp kiểm tra thứ tự:
1. **`boot_counter`:** Bộ đếm tăng dần lưu trong NVS của ESP32. Gói có `boot_counter < prev.boot_counter` bị loại (`stale_boot_counter`).
2. **`status_seq` (trong cùng `boot_id`):** Chuỗi tăng dần cho từng lần `publishDeviceStatus` trong cùng một lần khởi động.
3. **`observed_at` (khi khác `boot_id` nhưng không có `boot_counter` lớn hơn):** Tránh gói không có timestamp chuẩn NTP ghi đè trạng thái `online` hiện tại.

Khi trạng thái hợp lệ được ghi nhận, Backend cập nhật cache `availabilityByDevice` và phát sự kiện `status` qua WebSocket xuống App.

---

## 4. Cơ chế WebSocket & Live Lease (`LiveLeaseService`)

Thay vì bắt ESP32 phát dữ liệu 5 giây/lần 24/7 gây tốn băng thông MQTT và tài nguyên xử lý:
- Khi có ít nhất 1 App mở màn hình theo dõi một trạm, App emit `subscribe_station` và gia hạn `renew_live_lease` mỗi 20 giây.
- `LiveLeaseService` giữ **lease TTL mặc định `DEFAULT_TTL_SEC = 45` giây** trong Supabase RPC.
- Khi số người xem chuyển từ `0 -> 1`, Backend gửi tín hiệu `live` xuống MQTT (`adht/weather/<deviceId>/live`) để ESP32 bật chế độ gửi telemetry 5 giây. Khi tất cả người xem đóng app hoặc chuyển trạm (hết TTL 45s), lease hết hạn và trạm tự quay về chỉ gửi minute log 60 giây.

---

## 5. Điều khiển & Cấu hình từ xa tin cậy (`DevicesController` & `DeviceOperationsService`)

- **Endpoints:**
  - `GET /api/devices`, `GET /api/devices/:id`, `GET /api/devices/:id/state`
  - `POST /api/devices/:id/command` (gửi lệnh `led`, `buzzer`, `reboot`, `reset_rain`)
  - `PUT /api/devices/:id/config` (cập nhật ngưỡng cảnh báo `temp_max`, `temp_min`, `humi_max`, `wind_max`, `rain_max`, `auto_warning`, `buzzer`)
  - `GET /api/devices/:id/operations/:operationId` (đối soát trạng thái thực thi)
- **Vòng đời thao tác (`device_operations`):**
  - Mỗi lệnh/cấu hình có `operation_id` riêng, chuyển trạng thái: `queued` $\rightarrow$ `published` $\rightarrow$ `accepted` / `persisted` $\rightarrow$ `applied` (hoặc `failed` / `expired`).
  - Cập nhật cấu hình dùng kiểm soát phiên bản (`desired_version` / `reported_version` và `expected_version`) để tránh ghi đè xung đột khi nhiều người chỉnh cùng lúc.

---

## 6. Hệ thống Đánh giá Cảnh báo & Gửi FCM (`NotificationsService`)

1. **Chính sách động theo từng trạm:** Đọc từ Supabase (cache `POLICY_CACHE_TTL_MS = 15s`), gồm `auto_warning` và các ngưỡng `temp_max`, `temp_min`, `humi_max`, `wind_max`, `rain_max`.
2. **Các loại cảnh báo:** `HIGH_TEMP`, `LOW_TEMP`, `HIGH_HUMIDITY`, `STRONG_WIND`, `HEAVY_RAIN`, `SENSOR_FAULT`.
3. **Chống spam bằng Cooldown 5 phút (`ALERT_COOLDOWN_MS = 300,000 ms`):**
   - Kết hợp trạng thái trong RAM và hàm RPC `claimAlertDelivery` trên Supabase để đảm bảo dù Backend restart vẫn giữ được cooldown.
   - Phân biệt nguồn cảnh báo `live` và `v2` để log tổng hợp `v2` không xóa nhầm cooldown của cảnh báo `live` đang hiệu lực.
4. **Gửi FCM & Rollback khi lỗi:**
   - Gửi qua Firebase Admin SDK tới topic `adht_weather_alerts`.
   - Nếu gửi FCM thất bại, Backend gọi `releaseAlertDelivery` để trả lại quyền gửi ngay lần sau và ghi nhận metric `fcm_failed`.

---

## 7. Bảo mật, Giám sát & Sẵn sàng

- **Xác thực & Phân quyền:** `ApiAuthGuard` kiểm tra `API_AUTH_TOKEN` trên các API nghiệp vụ và `/api/health/ready`, `/api/health/metrics`; `ALLOWED_DEVICE_IDS` giới hạn danh sách trạm hợp lệ.
- **Health & Observability (`HealthController`):**
  - `GET /api/health`: Liveness probe (tiến trình còn sống).
  - `GET /api/health/ready`: Readiness probe (kiểm tra cấu hình `supabase.url`, `supabase.key` và thực thi `checkReadiness()`, trả `503` nếu DB chưa sẵn sàng).
  - `GET /api/health/metrics`: Thống kê chi tiết bộ đếm `v1`/`v2` (`received`, `valid`, `committed`, `duplicate`, `rejected`, `failed`), độ trễ, trạng thái từng trạm và số lượng FCM đã gửi/lỗi.

---

## 8. Gợi ý trả lời nhanh câu hỏi Hội đồng (Backend)

1. **Hỏi:** *Tại sao phải tách hai luồng MQTT `v1` (5s) và `v2` (60s) mà không lưu thẳng gói 5s vào database?*
   **Đáp:** Lưu gói 5s liên tục sẽ tạo ~17,280 bản ghi/ngày/trạm, gây quá tải ghi DB và băng thông không cần thiết. Tách `v1` qua cơ chế Live Lease (chỉ phát khi có người xem app) giúp giao diện mượt theo thời gian thực, còn `v2` tổng hợp theo phút (min/max/avg + delta xung mưa) đảm bảo dữ liệu lịch sử gọn, chính xác và tự bù được khi trạm rớt mạng.

2. **Hỏi:** *Nếu 2 request cùng sửa cấu hình 1 trạm hoặc trạm mất mạng khi nhận lệnh thì xử lý thế nào?*
   **Đáp:** Mọi thao tác đều tạo bản ghi `device_operations` theo dõi vòng đời từ `queued` đến `applied`/`expired` để App đối soát. Riêng cấu hình có `expected_version` và `desired_version`/`reported_version` để phát hiện xung đột phiên bản và biết chắc ESP32 đã nhận & lưu cấu hình mới hay chưa.

3. **Hỏi:** *Làm sao tránh gửi thông báo FCM lặp lại liên tục mỗi 5 giây khi nhiệt độ vẫn đang cao?*
   **Đáp:** `NotificationsService` áp dụng trạng thái active + cooldown 5 phút được đồng bộ bền vững qua Postgres (`claimAlertDelivery`). Cảnh báo chỉ gửi lại khi hết cooldown hoặc khi thông số hạ xuống dưới ngưỡng an toàn rồi mới vượt ngưỡng trở lại.
