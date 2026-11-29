# P08 — Kế hoạch Rollout, Observability & Vận hành

**Nhánh:** `feat/p08-rollout-and-operations`  
**Tài liệu gốc:** [`docs/plans/08-rollout-and-operations.md`](./plans/08-rollout-and-operations.md) · [`SYSTEM_REVIEW_AND_ARCHITECTURE.md`](./SYSTEM_REVIEW_AND_ARCHITECTURE.md) (mục 16–17, `CROSS-04`, `OP-02`)  
**Trạng thái:** Planned (đang khảo sát & lập kế hoạch)

---

## 1. Khảo sát hiện trạng & khoảng trống

| Hạng mục | Hiện trạng trong repo | Khoảng trống cần xử lý ở P08 |
| --- | --- | --- |
| **Backend Health & Metrics** | [`health.controller.ts`](../adht-weather-backend/src/modules/health/health.controller.ts) chỉ có `GET /health` (liveness: `status`, `mqtt_connected`, `uptime_sec`). | Chưa có readiness (`/health/ready`) tách riêng liveness; chưa có metrics ingest (`received/valid/committed/duplicate/failed` cho v1/v2), queue/worker lag, lỗi DB/RPC/FCM gần nhất, hoặc freshness theo trạm. |
| **CI & Toolchain** | [`.github/workflows/ci-and-secret-scan.yml`](../.github/workflows/ci-and-secret-scan.yml) đã có `secret-scan` (Gitleaks + `.env`/`serviceAccountKey.json`), `backend-test` (`bun install --frozen-lockfile`), `flutter-test`, `firmware-build`. | Chưa chạy `tools/test_simulate_nodes.py` và `adht-weather-firmware/test/test_dht_transitions.cpp` trong CI; `pip install -U platformio` chưa pin version; chưa xuất artifact build cho firmware/backend. |
| **Canary & Tích hợp thật** | Simulator, unit/mock tests (BE 84+, Flutter 49, FW C++ 4) và `p07-live-alerts-migration.sql` trên PostgreSQL tạm đã đạt. | Chưa có biên bản canary end-to-end với Supabase production/staging, MQTT broker thật và board ESP32 thật (soak heap/watchdog/reconnect, Wi-Fi/NVS/CA failure). |
| **Runbooks & Rollback** | Có [`p06-deployment.md`](./p06-deployment.md) và [`p00-staging-audit-template.md`](./p00-staging-audit-template.md). | Chưa có runbook chuẩn cho provision/reassign/retire, Wi-Fi provisioning/nút vật lý, lỗi clock/CA, queue/NVS fail, rotation credential, replay/rebuild history và rollback từng lớp. |

---

## 2. Ma trận tương thích (Compatibility Matrix)

| Thành phần | Phiên bản / Contract hỗ trợ | Ràng buộc khi rollout & rollback |
| --- | --- | --- |
| **Database (Supabase)** | Migration P00–P07 (`devices`, `weather_logs`, `weather_logs_v2`, `station_state`, `device_operations`, `station_availability`, `live_leases`, `alert_deliveries`) | Chỉ dùng additive migration; không drop bảng/cột legacy khi rollback App/BE/FW. |
| **Backend (`adht-weather-backend`)** | Dual receiver v1 (`.../telemetry`) + v2 (`.../telemetry/log`), WS `station:{device_id}`, REST `/api/weather/*` & `/api/devices/*` | Deploy BE trước FW/App; giữ nguyên `/health` liveness trả 200 kể cả khi MQTT tạm ngắt. |
| **Firmware (`adht-weather-firmware`)** | `schema_version: 2`, `boot_counter` (NVS `operationPrefs`), `lease_version`, per-device `status`/`events` | Nếu xóa flash/NVS hoặc thay ESP32 giữ `device_id`, phải xử lý reset `boot_counter` theo hướng dẫn P07; rollback về FW cũ không gửi schema lạ. |
| **Flutter App (`adht-weather-app`)** | SQLite local-first + WS live + REST `station_state.availability` | Tương thích ngược với API hiện tại; chỉ kích hoạt live/fault badge khi backend trả `availability`. |

---

## 3. Kế hoạch triển khai theo Workstream

### WS1 — Backend Observability & Readiness
1. Giữ nguyên `GET /health` làm **liveness** nhẹ (không gọi Supabase/Firebase, luôn trả 200 để tránh restart loop trên Render).
2. Thêm endpoint **readiness / diagnostics** (bảo vệ bằng `ApiAuthGuard` nếu chứa chi tiết vận hành):
   - `GET /health/ready`: kiểm tra trạng thái kết nối MQTT, danh sách subscription cốt lõi đã SUBACK, và trạng thái cấu hình/kết nối DB cơ bản.
   - `GET /health/metrics`: bộ đếm in-memory nhẹ (không tạo DB load):
     - Ingest v1 & v2: `received`, `valid`, `committed`, `duplicate`, `rejected`, `failed`.
     - Queue & concurrency: `queue_depth`, `active_workers`, `dropped_queue_full`.
     - Alerts & Availability: `fcm_sent`, `fcm_failed`, `availability_rpc_failed`, `last_error_at`.
     - Freshness theo trạm: `last_seen_at`, `latest_observed_ms`, `status` (`online`/`offline`).
3. Unit test xác minh `/health` vẫn nhẹ, `/health/ready` và `/health/metrics` phản ánh đúng bộ đếm ingest/lỗi/queue và tôn trọng auth guard.

### WS2 — CI Hardening & Build Artifacts
1. Cập nhật [`.github/workflows/ci-and-secret-scan.yml`](../.github/workflows/ci-and-secret-scan.yml):
   - Chạy thêm `python3 -m unittest tools/test_simulate_nodes.py` (simulator).
   - Chạy thêm C++ native test `g++ -std=c++17 -Wall -Wextra` cho `adht-weather-firmware/test/test_dht_transitions.cpp`.
   - Pin version `platformio` (ví dụ `platformio==6.x`) thay vì `pip install -U platformio` trôi version.
   - Xuất artifact `firmware.bin` (tùy chọn) không chứa secret.

### WS3 — Runbooks Vận hành, Failure Matrix & Rollback
Soạn bộ tài liệu vận hành trong `docs/runbooks/` (hoặc `docs/p08-runbooks.md`) gồm:
1. **Provision / Reassign / Retire trạm:** đăng ký `device_id`/`MAC`, `DEVICE_DEPLOYMENTS`, NVS `boot_counter` khi thay board, thu hồi trạm cũ.
2. **Wi-Fi Setup / Recovery & Nút vật lý:** quy trình vào portal cấu hình, reset Wi-Fi, kiểm tra pull-up GPIO34/35.
3. **Sự cố Clock/NTP, TLS/CA & NVS/Queue:** xử lý NTP chưa sync, hết hạn/sai CA cert, đầy backlog RAM (`12` bản ghi), lỗi NVS.
4. **Credential Rotation:** quy trình xoay vòng `API_AUTH_TOKEN`, `MQTT_USERNAME`/`MQTT_PASSWORD`, `SUPABASE_SERVICE_ROLE_KEY`, `FIREBASE_CREDENTIALS_JSON` theo cửa sổ bảo trì (do `API_AUTH_TOKEN` compile trong App và MQTT credential dùng chung; giữ định hướng dual-token/per-device user nếu cần zero-downtime).
5. **Replay / Rebuild & Incident Response:** xử lý backlog, đối chiếu v1/v2 cutover (`V2_CUTOVER_AT`), và quy trình **Rollback theo từng lớp** (App → BE → FW → DB additive).

### WS4 — Canary & Hardware Failure Verification Gate
1. **Thứ tự canary:** chạy SQL migration trên Supabase thật → deploy BE → chạy simulator staging 15–30 phút → canary 1 board ESP32 thật (P4 trước P5–P7).
2. **Failure Matrix cần có bằng chứng thực tế:**
   - Mất MQTT broker tạm thời → firmware reconnect, flush `pendingStatusPayload` (retain) + `backlog` đúng thứ tự.
   - Mất kết nối Supabase/RPC lỗi → backend không cập nhật RAM/WS sai, trả lỗi rõ và phục hồi khi DB lên lại.
   - Sai CA/cert hoặc mất NTP → TLS từ chối kết nối không fallback `setInsecure()`.
   - Lỗi DHT11 khi online/offline → event `SENSOR_FAULT`/`SENSOR_RECOVERED` và badge app khớp thực tế.
   - Stale app response khi refresh → dữ liệu live không bị ghi lùi.
   - Soak test trên board thật → theo dõi heap, RSSI, reconnect count, không watchdog reset ngoài ý muốn.

---

## 4. Tiêu chí nghiệm thu P08

- [ ] `GET /health/ready` và `GET /health/metrics` hoạt động, có unit test đầy đủ; `GET /health` giữ nguyên hành vi nhẹ.
- [ ] CI chạy thêm simulator tests (`test_simulate_nodes.py`), firmware C++ tests (`test_dht_transitions.cpp`) và pin PlatformIO version; toàn bộ CI checks pass.
- [ ] Runbooks + Compatibility Matrix + Failure Matrix hoàn chỉnh trong `docs/`.
- [ ] Có bằng chứng kiểm thử canary thực tế (Supabase + broker + ESP32 thật) và rehearsal rollback; mọi hạng mục chưa chạy trên phần cứng/môi trường thật phải ghi rõ `Not verified` / `Blocked` thay vì suy diễn pass từ mock.
