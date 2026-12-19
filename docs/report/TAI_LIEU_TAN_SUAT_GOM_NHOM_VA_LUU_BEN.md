# Tài liệu Tần suất Lấy mẫu, Gom nhóm, Trung bình & Lưu bền (Phục vụ Bảo vệ)

Tài liệu tổng hợp chi tiết chu kỳ lấy mẫu cảm biến, tần suất gửi MQTT, cơ chế gom nhóm – tính trung bình theo khung thời gian, và chiến lược lưu bền dữ liệu xuyên suốt 4 tầng **ESP32 $\rightarrow$ MQTT $\rightarrow$ Backend/Supabase $\rightarrow$ Flutter App**, đối chiếu trực tiếp với mã nguồn hiện tại.

---

## 1. Bảng tổng hợp chu kỳ & lưu trữ theo từng tầng

| Tầng | Thành phần | Tần suất / Kích thước | Cơ chế xử lý & lưu trữ |
| --- | --- | --- | --- |
| **ESP32 (Cảm biến)** | DHT (Nhiệt độ, Độ ẩm) | **`2.5 giây`** (`2500 ms`) | Lọc Kalman; quá `15s` không đọc được $\rightarrow$ báo `SENSOR_FAULT` |
| | Gió (Anemometer) | **`5 giây`** (`5000 ms`) | Đếm xung ngắt ngoài (`debounce 3 ms`); gió giật `wind_max` trượt **10 phút** (`120 × 5s`) |
| | Mưa (Tipping Bucket) | **Theo xung** (`debounce 400 ms`) | Cộng dồn `rainTipCounter` & `rain_total`; `rain_rate` trượt **3 phút** (`180s`, max `64` xung) |
| | Màn hình OLED | **`500 ms`** | Cập nhật hiển thị tại chỗ, tự tắt màn hình sau `2 phút` không thao tác |
| **ESP32 (Gửi & Lưu)** | Luồng Live (`v1`) | **`5 giây`** | Chỉ gửi lên `adht/weather/<id>/telemetry` khi có **Live Lease** đang bật |
| | Luồng Minute Log (`v2`) | **`60 giây`** | Gom nhóm 1 phút (`min`, `max`, `sum`, `count`, `tip_count_start..end`) $\rightarrow$ `.../telemetry/log` |
| | Backlog mất mạng | **Max `12` bản tin** (`896 B/tin`) | FIFO ring buffer trong RAM (`MqttBacklogQueue`), đầy thì ghi đè tin cũ nhất, có mạng tự xả |
| | Lưu bền NVS (`Preferences`) | Khi boot / đổi config | Lưu bền `boot_counter`, ngưỡng cảnh báo, `auto_warning`, `buzzer`, Wi-Fi |
| **Backend (NestJS)** | Hàng đợi MQTT | **Max `200` tin**, **`4` worker** | Nhận `v1`, `v2`, `status`, `events`, `ack`; quá tải thì drop & ghi metric |
| | Live Lease | **TTL `45 giây`** | Quản lý qua Supabase RPC; `0 -> 1` viewer thì gửi lệnh bật live `5s` xuống trạm |
| | Deduplication `v2` | **Max `2000` key RAM** + DB | Chống ghi trùng khi ESP32 gửi lại backlog sau mất mạng |
| **Database (Supabase)** | Bảng lịch sử `v2` | **1 bản ghi / phút / trạm** | **Chỉ `v2` được lưu bền làm lịch sử** (kèm `rainfall_mm = delta_tips × 0.78964 mm`) |
| | Bảng vận hành bền vững | Theo sự kiện | `station_availability`, `device_operations`, `live_leases`, `alert_deliveries` (cooldown 5 phút) |
| **Flutter App** | WebSocket Lease | Renew mỗi **`20 giây`** | Chỉ giữ khi app ở **Foreground**; xuống Background tự dừng để trạm ngừng phát 5s |
| | Cache Offline | SQLite + File Storage | `weather_inday`, `weather_week`, `sync_cursors` (theo `station_id`) + `LatestWeatherFileStorage` |

---

## 2. Cơ chế Gom nhóm & Tính trung bình

### 2.1. Gom nhóm tại Trạm (mỗi 60 giây $\rightarrow$ bản tin `v2`)
Trong mỗi cửa sổ 1 phút (`RAIN_SAMPLE_PERIOD_SEC = 60`), ESP32 lấy mẫu DHT (`2.5s`, ~24 mẫu/phút) và tốc độ gió (`5s`, ~12 mẫu/phút) rồi tự tổng hợp trước khi gửi lên `adht/weather/<id>/telemetry/log`:
- **Nhiệt độ & Độ ẩm:** gửi `min`, `max`, `sum`, `latest`, `dht_valid_count`, `dht_expected_count`.
- **Tốc độ gió:** gửi `min`, `max`, `sum`, `latest`, `wind_valid_count`, `wind_expected_count`.
- **Lượng mưa:** gửi bộ đếm xung tích lũy `tip_count_start`, `tip_count_end`, `counter_epoch`, `calibration_version = "rain-bucket-v1"` (Backend tự trừ lấy $\Delta\text{tips}$ và nhân `0.78964 mm/xung`).

### 2.2. Gom nhóm & Trung bình khi App xem biểu đồ (`getHistory` tại Backend)
Khi App gọi `GET /api/weather/history?range=...`, Backend (`SupabaseService.getHistory`) đọc các bản ghi 1 phút từ Supabase (phân trang `500` dòng/lần) và gom thành các bucket theo khung thời gian (căn theo múi giờ địa phương `Asia/Ho_Chi_Minh`):

| Khoảng xem (`range`) | Tổng thời lượng | Kích thước mỗi bucket (gom nhóm) | Số điểm tối đa trên biểu đồ |
| --- | --- | --- | --- |
| `1h` | 1 giờ | **1 phút** (`60s`) | ~60 điểm |
| `6h` | 6 giờ | **5 phút** (`300s`) | ~72 điểm |
| `24h` (mặc định trong ngày) | 24 giờ | **10 phút** (`600s`) | ~144 điểm |
| `3d` | 3 ngày | **30 phút** (`1800s`) | ~144 điểm |
| `7d` (lịch sử tuần) | 7 ngày | **1 giờ** (`3600s`) | ~168 điểm |

- **Cách tính trong từng bucket:**
  - **Nhiệt độ, Độ ẩm, Tốc độ gió:** tính **trung bình** các bản ghi 1 phút nằm trong bucket (kèm `temp_min`, `temp_max`).
  - **Lượng mưa (`rainfall_mm`):** tính tổng lượng mưa quy đổi trong bucket; kèm độ phủ `coverage` và cờ `is_partial` nếu bucket hiện tại chưa trôi hết hoặc thiếu mẫu.

---

## 3. Chiến lược Lưu bền (Persistence) chống mất dữ liệu

1. **Trên trạm ESP32:**
   - Cấu hình ngưỡng & `boot_counter` lưu vào **Flash NVS** (`Preferences`) $\rightarrow$ mất điện không mất cấu hình và không reset thứ tự boot.
   - Bản tin phút `v2` nếu rớt mạng được giữ trong **MQTT Backlog (12 phút gần nhất)** và tự gửi bù khi kết nối lại.
2. **Trên Backend & Supabase:**
   - Dữ liệu `v1` (5s) đi thẳng qua RAM $\rightarrow$ Socket.IO nên nhẹ, không làm phình cơ sở dữ liệu.
   - Dữ liệu `v2` (60s) lưu bền xuống **PostgreSQL (Supabase)** với khóa chống trùng idempotent.
   - Trạng thái lệnh/cấu hình (`device_operations`), trạng thái trạm (`station_availability`) và cooldown cảnh báo (`alert_deliveries`) đều lưu bền trong PostgreSQL nên **Backend restart không bị mất trạng thái**.
3. **Trên điện thoại (App Flutter):**
   - Lưu bền bằng **SQLite** (`weather_inday`, `weather_week`, `sync_cursors`) + **File Storage** (`LatestWeatherFileStorage`) nên mở app khi mất mạng vẫn xem được dữ liệu gần nhất theo từng trạm.

---

## 4. Tệp nguồn tham chiếu

- `adht-weather-firmware/src/config.h` — Chu kỳ lấy mẫu, cửa sổ trượt, debounce.
- `adht-weather-firmware/src/sensors/sensor_manager.cpp` — Tổng hợp 60s, Kalman, tính gió & mưa.
- `adht-weather-firmware/src/network/mqtt_manager.h`, `mqtt_backlog.h` — Hàng đợi backlog 12 bản tin.
- `adht-weather-backend/src/modules/mqtt/mqtt.service.ts` — Hàng đợi MQTT (200/4), dedup `v2`, phân tách `v1`/`v2`.
- `adht-weather-backend/src/modules/database/supabase.service.ts` — `HISTORY_RANGES` và thuật toán gom bucket `getHistory`.
- `adht-weather-app/lib/data/database/app_database.dart` — Bảng SQLite offline trên App.
