# P08 — Runbooks Vận hành, Failure Matrix & Rollback

Tài liệu vận hành cho hệ thống ADHT Smart Weather Station (ESP32 Firmware → MQTT/TLS → NestJS Backend → Supabase Postgres → Flutter App).

---

## 1. Runbook Provision / Reassign / Retire Trạm

### 1.1. Provision trạm mới
1. Đăng ký trạm vào bảng `public.devices` (`device_id`, `name`, `mac`) qua API hoặc SQL.
2. Cập nhật `ALLOWED_DEVICE_IDS` và `DEVICE_DEPLOYMENTS` trên Backend (`device_id -> deployment_id`).
3. Cấp quyền MQTT cho trạm (hiện tại firmware và backend dùng chung `MQTT_USERNAME`/`MQTT_PASSWORD` trong `config.h` và `configuration.ts`; nếu triển khai broker ACL theo user riêng cho từng trạm, chỉ cấp quyền trên `adht/weather/{device_id}/#`).
4. Nạp firmware có `DEVICE_ID` và `DEPLOYMENT_ID` khớp với cấu hình Backend.

### 1.2. Thay board ESP32 (giữ `device_id`) hoặc xóa NVS
- Firmware lưu `boot_counter` tăng dần trong NVS (`operationPrefs`).
- Nếu thay board hoặc erase flash/NVS mà giữ nguyên `device_id`, **không được chỉ reset `boot_counter = 0`** vì board cũ nếu vẫn chạy sẽ chiếm lại trạm. Phải thực hiện đúng quy trình sau:
  1. Dừng phiên thiết bị cũ và xóa retained status của phiên cũ trên MQTT broker (`adht/weather/{device_id}/status`).
  2. Cấp **`DEPLOYMENT_ID` mới** cho firmware của board mới và cập nhật `DEVICE_DEPLOYMENTS` trên Backend.
  3. Trong Supabase SQL Editor, chạy cập nhật có điều kiện theo `deployment_id` cũ:
     ```sql
     UPDATE public.station_availability
     SET deployment_id = 'NEW_DEPLOYMENT_ID', boot_id = NULL, boot_counter = NULL,
         status_seq = 0, status = 'offline', last_seen_at = NULL,
         online_status_observed_at = NULL, updated_at = now()
     WHERE device_id = 'TARGET_DEVICE_ID' AND deployment_id = 'OLD_DEPLOYMENT_ID';
     ```
  4. Xác nhận đúng 1 hàng được cập nhật, restart Backend để xóa cache `availabilityByDevice` trong RAM, rồi mới cấp nguồn cho board mới. RPC sẽ từ chối status mang `deployment_id` cũ.

### 1.3. Retire / Tạm ngừng trạm
1. Đảm bảo `ALLOWED_DEVICE_IDS` được cấu hình **non-empty** và loại `device_id` cần ngừng khỏi danh sách đó (lưu ý: nếu `ALLOWED_DEVICE_IDS` rỗng thì backend mặc định cho phép **tất cả** trạm). Nếu có broker ACL theo trạm hoặc muốn chặn ghi v2, cập nhật thêm `DEVICE_DEPLOYMENTS` / thu hồi quyền broker.
2. Không xóa dữ liệu lịch sử trong `weather_logs` / `weather_logs_v2`.

---

## 2. Runbook Wi-Fi Provisioning & Nút Vật lý

- **GPIO35 (chế độ nút):** kiểm tra pull-up ngoài nếu board không có internal pull-up trên GPIO34–39; mức `1` khi thả, `0` khi nhấn.
- **Reset / đổi Wi-Fi tại hiện trường:** kích hoạt Wi-Fi provisioning portal local; nếu người dùng thoát hoặc nhập sai mật khẩu, không ghi đè credentials tốt cũ trước khi kết nối thành công.
- **Kiểm tra sau kết nối:** xác nhận thiết bị nhận IP, đồng bộ SNTP (`time(nullptr) >= 1700000000L`), kết nối MQTTS port `8883` và phát `status: online` kèm `observed_at`.

---

## 3. Runbook Clock/NTP, CA Certificate, NVS & Backlog

| Sự cố | Dấu hiệu | Xử lý |
| --- | --- | --- |
| **Chưa đồng bộ NTP** | Log `[MQTT] Waiting for NTP time sync before TLS connect...` | Kiểm tra UDP port `123` / firewall mạng Wi-Fi; TLS X.509 yêu cầu đồng hồ chính xác, không bật lại `setInsecure()`. |
| **CA Cert sai / hết hạn** | TLS handshake fail (`mqttClient.state() < 0`) | Cập nhật `mqtt_ca_cert.h` với Root CA hợp lệ và flash lại firmware. |
| **Backlog RAM đầy** | Mất mẫu/event cũ khi offline dài (`TELEMETRY_BACKLOG_CAPACITY = 12`) | Giảm thời gian mất mạng hoặc dùng `weather_logs_v2` khi có bộ nhớ bền vững. `pendingStatusPayload` giữ trạng thái mới nhất độc lập. |
| **NVS ghi lỗi** | `boot_counter` trả về `0` hoặc `sysConfig` không lưu | Kiểm tra phân vùng NVS (`huge_app.csv`); nếu hỏng phân vùng NVS, chạy erase/re-flash và reset `boot_counter` trên DB. |

---

## 4. Runbook Credential Rotation

1. **`API_AUTH_TOKEN` (có downtime ngắn cho bản App cũ):** Token được nhúng lúc compile trong Flutter (`api_constants.dart`), nên đổi token trên Backend sẽ khiến bản App cũ nhận `401` ngay lập tức (chưa hỗ trợ dual-token grace period). Cần build/phát hành bản App mới mang token mới rồi mới xoay token Backend.
2. **`MQTT_USERNAME` / `MQTT_PASSWORD`:** Hiện tại firmware và backend dùng chung một cặp credential. Khi xoay vòng: tạo user mới trên broker → cập nhật Backend env và restart → flash firmware mới cho toàn bộ trạm → thu hồi credential cũ sau khi tất cả trạm đã chuyển sang `/health/metrics`.
3. **`SUPABASE_SERVICE_ROLE_KEY` / `FIREBASE_CREDENTIALS_JSON`:** Tạo key mới trên Supabase/Firebase → cập nhật biến môi trường Render → kiểm tra `GET /health/ready` (`db_configured: true`, `db_reachable: true` qua probe DB cache 15s) và kiểm tra gửi alert/đọc lịch sử thật → thu hồi key cũ.

---

## 5. Runbook Replay, Rebuild, Incident Response & Rollback

### 5.1. Replay Backlog & Rebuild History
- **Replay backlog:** Firmware tự flush `pendingStatusPayload` + `backlog` theo thứ tự FIFO khi MQTT reconnect; Backend giữ `persistedSamples` (v1) và unique key trong `weather_logs_v2` (v2) để tránh ghi trùng.
- **Ranh giới Cutover & Rebuild History:** Sử dụng `V2_CUTOVER_AT` và `V2_CUTOVER_ENABLED` để tách ranh giới nguồn dữ liệu; không cộng chồng raw 5s (`weather_logs`) và minute log v2 (`weather_logs_v2`) trong cùng khoảng thời gian. Khi cần rebuild cache trên App, xóa cache SQLite local hoặc kéo pull-to-refresh để tải lại từ `/api/weather/history`.

### 5.2. Quy trình Incident Response
1. **Phân loại mức độ:**
   - **SEV-1 (Mất ingest / mất cảnh báo toàn hệ thống):** `/health/ready` trả `503`, `ingest.v1/v2.failed` tăng liên tục, hoặc `availability_rpc_failed` tăng.
   - **SEV-2 (Lỗi cục bộ 1 trạm / suy giảm độ tươi):** 1 trạm `offline` hoặc `dht_fault: true` kéo dài, queue depth tăng nhưng chưa drop.
2. **Triage nhanh:** Kiểm tra `GET /health/ready` và `GET /health/metrics` (xem `mqtt_connected`, `mqtt_subscribed`, `db_configured`, `queue_depth`, `last_error_at`, `notifications.fcm_failed`).
3. **Escalation & Communication:** Thông báo cho người vận hành thiết bị/hạ tầng nếu lỗi nằm ở broker/Supabase/Firebase; tạm tắt rollout canary nếu phát hiện regression sau release mới.
4. **Postmortem:** Sau khi khôi phục, ghi lại timeline, root cause, số liệu từ `/health/metrics` và bổ sung test/runbook phòng ngừa.

### 5.3. Thứ tự Rollback an toàn
1. **App:** quay về bản release trước; vẫn tương thích API REST/WS hiện hành.
2. **Backend:** deploy commit trước; giữ nguyên schema additive trên Supabase (không drop bảng/cột P04–P07).
3. **Firmware:** flash lại phiên bản ổn định trước; nếu hạ về FW không gửi `boot_counter`, kiểm tra `station_availability` để không bị chặn bởi `boot_counter` cao hơn.

---

### 5.4. Triển khai và rollback đánh giá cảnh báo số v1/v2

1. Áp dụng [`p08-alert-evaluation-migration.sql`](./p08-alert-evaluation-migration.sql) **sau** `p07-live-alerts-migration.sql` và **trước** khi deploy backend có `evaluateNumericAlert`. Migration chỉ thêm cột/RPC, giữ `claim_alert_delivery` để backend cũ vẫn chạy khi rollback. Không deploy backend mới nếu RPC chưa xuất hiện trong Supabase PostgREST schema cache; migration gửi `NOTIFY pgrst, 'reload schema'`.
2. Kiểm tra schema: `SELECT column_name FROM information_schema.columns WHERE table_schema='public' AND table_name='alert_deliveries' AND column_name IN ('active_source','active_observed_at','last_live_observed_at','last_v2_end_at');` phải có 4 hàng. Kiểm tra quyền RPC bằng service role của backend; không cấp cho `anon`/`authenticated`.
3. Deploy backend. Kiểm tra `GET /health/ready`, `GET /health/metrics`; `notifications.alert_evaluation_failed` phải giữ nguyên khi có dữ liệu mới. Nếu bộ đếm tăng, kiểm tra migration, quyền RPC và PostgREST schema cache trước khi thử lại. RPC lỗi sẽ **không** gửi cảnh báo số từ RAM.
4. Canary 1 trạm: gửi v2 nhiệt độ cao → bình thường → cao, kỳ vọng 2 push; thử khi backend restart giữa hai lần. Sau đó bật live, gửi nhiệt độ cao rồi v2 bình thường có cửa sổ chồng mẫu live, kỳ vọng v2 không xóa cảnh báo; cửa sổ v2 hoàn toàn sau mẫu live được phép xóa. Đối chiếu `alert_deliveries` (`is_active`, `active_source`, `active_observed_at`, `last_live_observed_at`, `last_v2_end_at`) và số push thực nhận. Dùng trạm/thiết bị test, tránh thử ngưỡng trên trạm thật đang vận hành.
5. Nếu cần rollback, deploy backend phiên bản trước; **giữ nguyên** cột/RPC P08 để dữ liệu và backend cũ còn tương thích. Sau khi ổn định, điều tra lỗi dựa trên `notifications.alert_evaluation_failed`, `notifications.fcm_failed` và hàng `alert_deliveries`; không xóa hàng/cột khi backend đang chạy.

Giới hạn hiện tại: chỉ có một backend; v2 minute log chỉ quyết định cảnh báo khi đồng hồ đã đồng bộ, cửa sổ còn mới và trạng thái trạm hợp lệ. Cảnh báo `SENSOR_FAULT` tiếp tục dùng event/status P07. Các bài test PostgreSQL tạm và unit test không thay thế canary Supabase/MQTT/FCM thật.


## 6. Failure Matrix & Trạng thái Kiểm chứng

| Kịch bản lỗi | Cơ chế bảo vệ đã cài đặt | Trạng thái kiểm chứng |
| --- | --- | --- |
| **Mất MQTT broker tạm thời** | Firmware giữ `pendingStatusPayload` (retain) + `backlog` FIFO; Backend `/health` vẫn trả 200, `/health/ready` trả 503 | Unit/Mock + Simulator: **Verified** · Board thật: **Not verified** |
| **Supabase RPC lỗi / mất kết nối** | `upsertStationAvailability` trả `{applied:false}`, không ghi RAM/WS sai; `metrics.availability_rpc_failed` tăng | Unit/Mock + PostgreSQL 16 (migration/RPC): **Verified** · Supabase thật: **Not verified** |
| **Sai CA cert / mất NTP** | Firmware từ chối kết nối TLS trước khi sync NTP, không fallback `setInsecure()` | Code review + Firmware build: **Verified** · Board thật: **Not verified** |
| **Lỗi DHT11 khi offline rồi hồi phục** | `DhtFaultTracker` ghi nhận transition độc lập MQTT, flush FIFO khi reconnect; Backend chặn push `SENSOR_FAULT` cũ khi trạm đã khỏe | C++ unit tests (4/4) + Backend unit tests: **Verified** · Board thật: **Not verified** |
| **Stale REST response khi App refresh** | `WeatherDashboardNotifier.refresh()` giữ `current` mới hơn từ WS | Flutter test (`Completer`): **Verified** |
| **Soak test dài hạn (heap/watchdog/reconnect)** | Task watchdog (`esp_task_wdt`) + ring buffers cố định | **Not verified** (chờ canary trên board ESP32 thật) |
