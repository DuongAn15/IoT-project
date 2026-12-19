# Tài liệu Kiến trúc & Cơ chế Vận hành Ứng dụng Mobile Flutter (Phục vụ Bảo vệ)

Tài liệu tổng hợp kiến trúc phần mềm, quản lý trạng thái, đồng bộ thời gian thực, lưu trữ offline và nhận thông báo đẩy của ứng dụng di động (`adht-weather-app`, Flutter + Riverpod), đối chiếu trực tiếp với mã nguồn thực tế.

---

## 1. Tổng quan công nghệ & cấu trúc phân tầng

Ứng dụng được xây dựng theo kiến trúc **4 lớp (Presentation $\rightarrow$ State/Provider $\rightarrow$ Repository $\rightarrow$ Data Source)** để tách biệt giao diện với logic mạng và cơ sở dữ liệu cục bộ:

| Lớp | Thành phần tiêu biểu | Trách nhiệm |
| --- | --- | --- |
| **Presentation (UI)** | `MainDashboardScreen`, `IntraDayDetailScreen`, `History7DScreen`, `SettingsScreen` | Hiển thị số liệu thời tiết, biểu đồ trong ngày/7 ngày, điều khiển & cấu hình trạm, chọn giao diện Sáng/Tối |
| **State Management** | Riverpod (`WeatherDashboardNotifier`, `DeviceCommandNotifier`, `DeviceConfigNotifier`, `PushNotificationController`) | Quản lý trạng thái bất đồng bộ, cô lập dữ liệu khi đổi trạm, giữ trạng thái đồng bộ UI |
| **Repository** | `AppWeatherRepository`, `DeviceRepositoryImpl` | Điều phối gọi REST API và fallback sang SQLite / File cache khi mất mạng |
| **Data Source** | `DioClient` (REST), `WeatherSocketService` (Socket.IO), `AppDatabase` (SQLite `sqflite`), `FirebasePushNotificationService` (FCM) | Giao tiếp HTTP, WebSocket realtime, lưu cache cục bộ và nhận Push Notification |

---

## 2. Chức năng các màn hình chính

1. **Màn hình chính (`MainDashboardScreen`):**
   - Chọn trạm quan trắc (`selectedDeviceIdProvider`), hiển thị trạng thái **Trạm Online / Trạm Offline**, cảnh báo lỗi cảm biến (`dhtFault`), thời điểm cập nhật gần nhất.
   - Hiển thị 4 chỉ số chính: Nhiệt độ, Độ ẩm, Lượng mưa, Tốc độ gió kèm đánh giá định tính (`WeatherUnitHelper`), biểu đồ tổng quan trong ngày và tóm tắt 7 ngày.
   - Tự động hiển thị banner/toast khi có cảnh báo FCM lúc đang mở app và cho phép bấm xem chi tiết.
2. **Chi tiết trong ngày (`IntraDayDetailScreen`):**
   - Vẽ biểu đồ biến thiên theo giờ (GMT+7) cho từng chỉ số (Nhiệt độ, Độ ẩm, Lượng mưa) và danh sách bản ghi gần nhất.
3. **Lịch sử 7 ngày (`History7DScreen`):**
   - Thống kê min/max/trung bình theo ngày trong tuần gần nhất.
4. **Cài đặt & Cấu hình trạm (`SettingsScreen`):**
   - **Command:** Gửi lệnh tức thời xuống trạm (**Toggle LED**, **Buzzer**, **Reset**) kèm banner trạng thái thực thi và nút **Kiểm tra** đối soát khi lệnh chưa hoàn tất.
   - **Config Alert:** Chỉnh sửa các ngưỡng cảnh báo (`temp_max`, `temp_min`, `humi_max`, `wind_max`, `rain_max`), bật/tắt `Auto Alert` và lưu xuống trạm; theo dõi đồng bộ cấu hình (`Đã áp dụng cấu hình` / `Đang chờ trạm cập nhật cấu hình...`).
   - Bật/tắt nhận thông báo đẩy của ứng dụng (`PushNotificationController`).

---

## 3. Cơ chế Realtime WebSocket & Live Lease (`WeatherSocketService`)

Để vừa cập nhật dữ liệu từng 5 giây mượt mà vừa tiết kiệm pin và băng thông:
- **Đăng ký theo trạm đang xem:** Khi vào màn hình chính hoặc đổi trạm, App emit `subscribe_station` với `deviceId` tương ứng để chỉ nhận sự kiện từ room của trạm đó (`telemetry`, `status`, `event`).
- **Gia hạn Live Lease định kỳ:** App chạy timer mỗi **20 giây** gửi `renew_live_lease` lên Backend (ngắn hơn TTL 45 giây của Backend để không bị đứt quãng).
- **Quản lý vòng đời Foreground/Background:** Khi người dùng thu nhỏ hoặc thoát tạm app (`setForegroundActive(false)`), `WeatherSocketService` dừng gia hạn lease để Backend tự đóng luồng live 5s trên ESP32; khi mở lại app (`setForegroundActive(true)`), App kết nối lại và `refresh()` dữ liệu mới nhất.

---

## 4. Lưu trữ Offline & Cô lập dữ liệu giữa các trạm

### 4.1. Chiến lược Cache 2 tầng khi mất mạng
- **SQLite (`AppDatabase` qua `sqflite`):**
  - Bảng `weather_inday`: lưu các điểm đo chi tiết trong ngày theo từng `station_id`.
  - Bảng `weather_week`: lưu tổng hợp 7 ngày theo từng `station_id`.
  - Bảng `sync_cursors`: lưu mốc đồng bộ gần nhất.
- **File Storage (`LatestWeatherFileStorage`):** Lưu bản ghi thời tiết mới nhất để mở app lên có thể hiển thị ngay lập tức trước khi API phản hồi (nếu đọc từ cache offline thì đánh dấu `isOnline: false` để người dùng biết đây là dữ liệu cũ).

### 4.2. Chống lẫn dữ liệu khi chuyển trạm nhanh (Race Condition Prevention)
Khi người dùng đổi nhanh từ Trạm A sang Trạm B trong lúc request của Trạm A chưa trả về:
- `WeatherDashboardNotifier` dùng bộ đếm `_activeRequestId` và kiểm tra `ref.read(selectedDeviceIdProvider) != targetDeviceId`; nếu phản hồi trả về thuộc request/trạm cũ thì **hủy bỏ**, không ghi đè lên Trạm B.
- Tương tự ở màn hình Cài đặt, `DeviceConfigNotifier` dùng `_activeLoadId` và `DeviceCommandNotifier` / `DeviceConfigNotifier` lắng nghe `selectedDeviceIdProvider` để **reset ngay** trạng thái lệnh/cấu hình cũ khi chuyển sang trạm khác.

---

## 5. Vòng đời Điều khiển & Cấu hình trên App

- **Không hiển thị thông báo giả thành công:** Khi người dùng bấm `Toggle LED` hay `Lưu Cấu Hình`, App hiển thị trạng thái tiến trình trực tiếp ngay dưới thẻ thao tác (`Đang gửi lệnh...` $\rightarrow$ `Đang chờ trạm phản hồi...` $\rightarrow$ `Đã thực thi lệnh`, hoặc `Đang lưu cấu hình...` $\rightarrow$ `Đã áp dụng cấu hình`), tránh hiện SnackBar/Toast gây nhiễu, chỉ bật thông báo lỗi khi thao tác thất bại.
- **Hỗ trợ đối soát (`Reconcile`):** Nếu thiết bị đang xử lý hoặc mạng chập chờn khiến trạng thái chưa về kết quả cuối (`!status.isTerminal`), banner hiện nút **Kiểm tra** để gọi `GET /api/devices/:id/operations/:operationId` lấy kết quả thực tế mới nhất từ Backend.

---

## 6. Luồng Nhận & Hiển thị Thông báo Đẩy FCM (`PushNotificationController`)

Hoạt động ở tầng gốc ứng dụng (`app root`), **độc lập hoàn toàn** với việc đang mở Dashboard hay đang xem trạm nào:
1. **Khởi tạo & Đăng ký Topic:** Kiểm tra quyền thông báo hệ thống + trạng thái Notification Channel Android `adht_weather_alerts`, sau đó gọi `subscribeToTopic('adht_weather_alerts')` (tự đồng bộ lại khi token đổi hoặc khi app resume).
2. **Xử lý theo 3 trạng thái ứng dụng:**
   - **Foreground (đang mở app):** Nhận qua `FirebaseMessaging.onMessage`, lọc trùng theo `messageId`, thêm vào danh sách `recentAlerts`, tăng `unreadCount` và hiện toast cảnh báo.
   - **Background (chạy nền):** Hệ điều hành hiển thị thông báo trên khay hệ thống; khi người dùng chạm vào, sự kiện `onMessageOpenedApp` mở app và điều hướng tới trạm phát sinh cảnh báo.
   - **Terminated (đã tắt hẳn):** Khi chạm vào thông báo để khởi động lại app, `getInitialMessage()` đọc payload và mở đúng trạm tương ứng.

---

## 7. Gợi ý trả lời nhanh câu hỏi Hội đồng (App Flutter)

1. **Hỏi:** *App cập nhật dữ liệu mỗi 5 giây có làm hao pin hay tốn 4G không?*
   **Đáp:** Không, vì App dùng Socket.IO kết hợp `renew_live_lease` chỉ hoạt động khi app đang mở ở Foreground. Khi người dùng thoát hoặc chuyển sang app khác, App ngừng gia hạn lease để cả WebSocket lẫn luồng phát 5 giây từ ESP32 tự động tạm dừng.

2. **Hỏi:** *Khi mất kết nối Internet thì App hiển thị gì?*
   **Đáp:** `AppWeatherRepository` tự động lấy dữ liệu đã lưu trong `LatestWeatherFileStorage` và SQLite (`weather_inday`, `weather_week`) theo đúng `station_id` đang chọn, đồng thời gắn cờ offline/dữ liệu cũ để người dùng không nhầm với số liệu trực tuyến.

3. **Hỏi:** *Tại sao khi bấm điều khiển LED/Buzzer hoặc Lưu cấu hình, App không báo "Thành công" ngay lập tức?*
   **Đáp:** Vì thao tác IoT đi qua nhiều chặng (App $\rightarrow$ Backend $\rightarrow$ MQTT $\rightarrow$ ESP32 $\rightarrow$ ACK). App theo dõi `OperationLifecycleStatus` để phản ánh trung thực từng bước (`queued`, `published`, `applied`) và có nút **Kiểm tra** để đối soát lại nếu mạng bị trễ.
