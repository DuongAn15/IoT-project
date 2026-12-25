<div align="center">
  <img src="adht-weather-app/android/app/src/main/res/mipmap-xxxhdpi/ic_launcher.png" alt="Biểu tượng ADHT Weather Station" width="128" />
  <h1>🌦️ ADHT Smart Weather Station</h1>
  <p><i>Hệ thống quan trắc thời tiết IoT: thu thập số đo tại trạm, giám sát trên Android, điều khiển từ xa và cảnh báo theo ngưỡng.</i></p>
  <p><strong>ESP32 · FreeRTOS · EMQX Cloud · NestJS · Supabase · Flutter · Firebase</strong></p>
</div>

---

## 🎬 Video demo

<div align="center">
  <a href="https://drive.google.com/file/d/1k3qdpo2p6jxFX8Tu-HnNv4oxuM228CSs/view?usp=sharing">
    <strong>▶ Xem video demo ADHT Weather Station</strong>
  </a>
</div>

---

## 📖 Mục lục

1. Giới thiệu và tính năng nổi bật
2. Kiến trúc hệ thống
3. Phần cứng trạm quan trắc
4. Firmware và xử lý cảm biến
5. Backend và quản lý dữ liệu
6. Ứng dụng Android và cảnh báo
7. Cấu trúc mã nguồn
8. Cài đặt và triển khai
9. Kiểm thử
10. Hướng phát triển và nhóm thực hiện

---

## ✨ Giới thiệu và tính năng nổi bật

**ADHT Smart Weather Station** kết nối trạm đo ESP32 với hạ tầng cloud và ứng dụng Android. Hệ thống hỗ trợ theo dõi nhiệt độ, độ ẩm, lượng mưa và tốc độ gió; xem lịch sử; thay đổi cấu hình trạm và nhận cảnh báo khi số đo đạt ngưỡng.

| Chức năng | Mô tả |
| :--- | :--- |
| **Quan trắc tại trạm** | Đọc DHT11, đếm xung mưa và gió; hiển thị số đo trên OLED. |
| **Giám sát trực tiếp** | Gửi telemetry theo chu kỳ mặc định 5 giây; cập nhật Dashboard qua Socket.IO. |
| **Lịch sử thời tiết** | Tổng hợp bản ghi phút v2, lưu trên PostgreSQL và hiển thị biểu đồ trong ngày, 7 ngày. |
| **Điều khiển hai chiều** | Điều khiển LED, còi và reset số liệu mưa; theo dõi xác nhận thực thi từ trạm. |
| **Cấu hình từ xa** | Thay đổi ngưỡng, bật/tắt cảnh báo tự động và lưu cấu hình vào NVS của ESP32. |
| **Cảnh báo Android** | Hiện toast trong app và gửi push FCM khi ứng dụng ở nền, theo quyền và lựa chọn nhận thông báo của điện thoại. |
| **Hỗ trợ mất kết nối** | ESP32 tự kết nối lại Wi-Fi/MQTT; app sử dụng dữ liệu đã lưu cục bộ khi mất mạng. |
| **Mô phỏng nhiều trạm** | Hai trạm ảo mặc định chạy đồng hành cùng một ESP32 thật để thử dữ liệu, lệnh và cảnh báo. |

---

## 🏗️ Kiến trúc hệ thống

```mermaid
flowchart LR
    ESP["Trạm ESP32"] <-->|MQTTS| MQTT["EMQX Cloud"]
    SIM["Trạm mô phỏng Python"] <-->|MQTTS| MQTT
    MQTT <-->|MQTTS| BE["Backend NestJS · Render / Docker"]
    BE <-->|HTTPS| DB[("Supabase PostgreSQL")]
    APP["Ứng dụng Flutter Android"] <-->|REST API + Socket.IO| BE
    BE -->|Firebase Admin SDK| FCM["Firebase Cloud Messaging"]
    FCM -->|Push notification| APP
```

Hệ thống được chia thành bốn tầng:

1. **Thiết bị:** ESP32 đo cảm biến, hiển thị tại chỗ, thực thi lệnh và phát dữ liệu; simulator mô phỏng hành vi của các trạm bổ sung.
2. **Kết nối:** EMQX Cloud chuyển tiếp dữ liệu, trạng thái, sự kiện, lệnh và cấu hình qua MQTT sử dụng TLS trên cổng `8883`.
3. **Máy chủ và lưu trữ:** Backend NestJS nhận MQTT trực tiếp, kiểm tra dữ liệu, lưu Supabase, phục vụ REST/Socket.IO và xử lý cảnh báo FCM.
4. **Ứng dụng:** Flutter Android hiển thị số đo, lịch sử, trạng thái trạm; gửi yêu cầu điều khiển và nhận cảnh báo.

Các luồng chính gồm **trạm → backend → app**, **app → backend → trạm**, **lưu và truy vấn lịch sử**, cùng **phát cảnh báo → điện thoại**. App truy cập số đo và điều khiển thông qua backend.

---

## 🛠️ Phần cứng trạm quan trắc

Trạm vật lý sử dụng **ESP32 DOIT DevKit V1**. Sơ đồ chân theo cấu hình firmware hiện tại:

| Linh kiện | Chân / giao tiếp | Vai trò |
| :--- | :--- | :--- |
| **DHT11** | GPIO 26 | Đo nhiệt độ và độ ẩm. |
| **Cảm biến mưa gàu lật** | GPIO 15, ngắt `FALLING` | Đếm lần lật để tính lượng mưa và cường độ mưa. |
| **Cảm biến tốc độ gió** | GPIO 13, ngắt `FALLING` | Đếm xung vòng quay của chong chóng. |
| **OLED SH1106 128×64** | I2C `0x3C`, SDA 21, SCL 22 | Hiển thị số đo, trạng thái mạng và thông tin thiết lập Wi-Fi. |
| **LED** | GPIO 33, active-low | Hiển thị trạng thái và điều khiển từ xa. |
| **Buzzer** | GPIO 2, active-high | Phát cảnh báo tại trạm. |
| **Nút SET / UP / DOWN** | GPIO 32 / 35 / 34 | Thao tác menu, tạm tắt còi và mở chế độ thiết lập Wi-Fi. |

GPIO 34 và 35 cần điện trở kéo lên ngoài. Các chân và hệ số cảm biến được khai báo trong `adht-weather-firmware/src/config.h`.

---

## ⚙️ Firmware và xử lý cảm biến

Firmware viết bằng **C++**, sử dụng **Arduino framework** và **FreeRTOS**, được build bằng PlatformIO.

### Xử lý số đo

- **Nhiệt độ, độ ẩm:** đọc DHT11 mỗi 2,5 giây, lọc Kalman và theo dõi tình trạng lỗi cảm biến.
- **Mưa:** xử lý ngắt kèm chống dội; cấu hình hiện tại dùng thể tích gàu 7,5 ml và diện tích phễu 9.498 mm², tương đương khoảng **0,7896 mm/xung**. Cường độ mưa tính theo cửa sổ trượt 3 phút.
- **Gió:** tính tốc độ mỗi 5 giây từ số xung, đường kính quỹ đạo tâm gáo 165 mm và hệ số hiệu chuẩn 2,5. Giá trị gió lớn nhất lấy trong 120 mẫu gần nhất, tương đương khoảng 10 phút.
- **Bản ghi phút v2:** tổng hợp số đo theo cửa sổ 60 giây, kèm định danh lần khởi động, thứ tự cửa sổ và thông tin chất lượng dữ liệu/thời gian.

### Đa nhiệm và phục hồi kết nối

| Tác vụ | Core | Công việc |
| :--- | :---: | :--- |
| `SensorsTask` | 1 | Đọc và xử lý cảm biến. |
| `NetworkTask` | 0 | Quản lý Wi-Fi, MQTT và trao đổi dữ liệu với backend. |
| `DisplayTask` | 1 | Cập nhật màn hình OLED. |
| `AlertTask` | 1 | Giám sát cảnh báo, quét nút bấm và điều khiển LED/còi. |

Firmware sử dụng vùng tới hạn để bảo vệ dữ liệu dùng chung, watchdog cho tác vụ cảm biến/mạng, cơ chế thử kết nối lại và hàng đợi RAM có giới hạn để giữ bản tin khi mất kết nối ngắn hạn. Thông tin Wi-Fi và cấu hình trạm được lưu trong **NVS**.

Khi chưa có Wi-Fi đã lưu, trạm mở provisioning portal. Người dùng cũng có thể giữ **SET ít nhất 8 giây rồi thả** để đổi mạng, kết nối AP của trạm và mở `http://192.168.4.1`.

---

## 🗄️ Backend và quản lý dữ liệu

Backend được xây dựng bằng **NestJS / TypeScript**, đóng gói bằng Docker và có cấu hình triển khai trên Render.

- **Tiếp nhận dữ liệu:** subscribe các topic MQTT của trạm; kiểm tra định danh, cấu trúc, thời gian và giới hạn payload trước khi xử lý.
- **Lưu trữ lịch sử:** sử dụng Supabase PostgreSQL; bản ghi phút v2 được kiểm soát trùng theo trạm, deployment, lần khởi động và thứ tự cửa sổ.
- **Truy vấn và trực tiếp:** REST API phục vụ số đo, lịch sử, trạng thái và điều khiển; Socket.IO chuyển dữ liệu trực tiếp tới app theo trạm đang xem.
- **Điều khiển có xác nhận:** theo dõi request, phiên bản cấu hình và ACK để phân biệt yêu cầu đã gửi với thao tác đã được trạm áp dụng.
- **Cảnh báo:** đánh giá ngưỡng và tình trạng cảm biến, áp dụng chính sách gửi lặp rồi gọi Firebase Admin SDK để phát push.
- **Quan sát vận hành:** tách liveness, readiness và metrics để kiểm tra tiến trình, kết nối MQTT, database và lỗi xử lý.

| Thành phần truy cập | Đường dẫn mặc định |
| :--- | :--- |
| REST API | `/api` |
| Swagger UI | `/docs` — endpoint của backend |
| Socket.IO | `/ws/telemetry` |
| Liveness | `/api/health` |
| Readiness | `/api/health/ready` |
| Metrics | `/api/health/metrics` |

REST và Socket.IO sử dụng token API theo cấu hình hiện tại. Khóa Supabase `service_role` và Firebase service account được cấp cho backend; app nhận dữ liệu thông qua API. Lược đồ database và các RPC được mô tả trong `database/init.sql`.

---

## 📱 Ứng dụng Android và cảnh báo

Ứng dụng sử dụng **Flutter / Dart**, quản lý trạng thái bằng **Riverpod**, gọi API bằng **Dio** và vẽ biểu đồ bằng **fl_chart**.

### Giám sát và lịch sử

- Chọn trạm, xem nhiệt độ, độ ẩm, mưa, gió và trạng thái kết nối.
- Nhận số đo trực tiếp qua Socket.IO khi app ở foreground.
- Xem biểu đồ trong ngày và 7 ngày; vuốt để đồng bộ dữ liệu.
- Lưu lịch sử bằng SQLite và số đo gần nhất bằng file cục bộ để tiếp tục xem dữ liệu đã tải khi mất mạng.
- Hiển thị thời gian theo múi giờ local của điện thoại, kèm thông tin vị trí trạm.
- Gửi lệnh điều khiển, thay đổi cấu hình và theo dõi trạng thái xác nhận.

### Cảnh báo hai cấp

1. **Tại trạm:** ESP32 điều khiển còi/LED theo cấu hình cảnh báo tại chỗ.
2. **Trên điện thoại:** backend gửi FCM; app hiển thị toast và danh sách cảnh báo khi đang mở, hoặc Android hiển thị thông báo khi app ở nền và đủ điều kiện nhận push. Chạm thông báo để mở trạm tương ứng.

**Auto Alert** cấu hình việc tự sinh cảnh báo của trạm. Công tắc **nhận cảnh báo** trong app áp dụng cho điện thoại đang sử dụng. Luồng push hiện dùng topic chung `adht_weather_alerts`.

---

## 📁 Cấu trúc mã nguồn

```text
IoT-project/
├── adht-weather-firmware/       # C++ / FreeRTOS / PlatformIO cho ESP32
├── adht-weather-backend/        # NestJS, MQTT, REST, Socket.IO và FCM
├── adht-weather-app/            # Ứng dụng Flutter Android
├── tools/                      # Simulator và công cụ tạo dữ liệu thử
├── postman/                    # Collection REST API, môi trường mẫu và hướng dẫn
├── tests/
│   ├── fixtures/v2/             # Dữ liệu mẫu cho kiểm thử minute-log v2
│   └── scripts/run.sh           # Script chạy các nhóm kiểm thử
├── database/init.sql            # Lược đồ PostgreSQL và RPC
├── render.yaml                  # Render Blueprint cho backend
├── DEPLOY.md                    # Hướng dẫn cấu hình, triển khai và kiểm tra
└── README.md
```

---

## 🚀 Cài đặt và triển khai

### Công cụ

| Thành phần | Công cụ chính |
| :--- | :--- |
| Firmware | VS Code và extension PlatformIO IDE. |
| Backend | Node.js 22 và Bun 1.4.2; Docker nếu chạy bằng container. |
| App | Flutter 3.50.1 và môi trường build Android. |
| Simulator | Python 3.10 trở lên và môi trường ảo. |
| Dịch vụ cloud | EMQX Cloud, Supabase và Firebase; Render khi triển khai backend cloud. |

### Trình tự thiết lập

1. Lấy mã nguồn và mở thư mục gốc dự án.
2. Chuẩn bị các dịch vụ cloud, thông tin trạm và file cấu hình cục bộ theo `DEPLOY.md`.
3. Cấu hình, build và khởi chạy backend; kiểm tra health và readiness.
4. Nạp firmware ESP32, thiết lập Wi-Fi; chạy simulator nếu cần trạm ảo.
5. Cấu hình URL backend và token cho app, build APK rồi cài trên Android.
6. Kiểm tra số đo trực tiếp, lịch sử, điều khiển, cấu hình và cảnh báo theo các bước trong `DEPLOY.md`.

**Thông số cần đối chiếu khi đổi môi trường:**

| Thành phần | Nơi cấu hình |
| :--- | :--- |
| Backend local | `adht-weather-backend/.env`, tạo từ `.env.example`. |
| Backend Render | Environment của service; các giá trị phải khớp broker, database và Firebase. |
| Firmware | `adht-weather-firmware/.env`; `DEVICE_ID` và `DEPLOYMENT_ID` khớp đăng ký trên backend. |
| URL của app | `defaultBaseUrl` trong `adht-weather-app/lib/core/constants/api_constants.dart`, có hậu tố `/api`. |
| Token của app | Tham số build/run `--dart-define=API_AUTH_TOKEN=...`, khớp backend. |
| Postman | Nhập `postman/ADHT_Example.postman_environment.json`; đặt `base_url` có hậu tố `/api`, `api_token` khớp backend và `device_id` cần kiểm tra. |

Chi tiết các lệnh cài dependency, triển khai Render/Docker, nạp ESP32, chạy simulator, build APK và xử lý lỗi được tập trung trong **`DEPLOY.md`**.

---

## 🧪 Kiểm thử

Chuẩn bị công cụ và dependency theo mục 10 của `DEPLOY.md`, sau đó chạy từ thư mục gốc:

```bash
bash tests/scripts/run.sh all
```

Có thể chọn riêng từng nhóm:

```bash
bash tests/scripts/run.sh backend
bash tests/scripts/run.sh app
bash tests/scripts/run.sh firmware
bash tests/scripts/run.sh simulator
```

| Nhóm | Phạm vi |
| :--- | :--- |
| Backend | Build NestJS; kiểm thử tiếp nhận dữ liệu, lịch sử, điều khiển, cảnh báo, xác thực và WebSocket. |
| App | Phân tích Dart; kiểm thử giao diện, cache, lịch sử, cấu hình và nhận cảnh báo. |
| Firmware | Kiểm thử logic chuyển trạng thái lỗi DHT và hàng đợi MQTT bằng C++ trên máy tính. |
| Simulator | Kiểm thử kết nối, payload v2, xử lý lệnh/cấu hình và các tình huống dữ liệu. |

Kiểm thử đầu cuối với ESP32, cloud và điện thoại thực hiện theo mục 8 của `DEPLOY.md`.

### Kiểm tra REST API bằng Postman

Thư mục `postman/` có hai collection, một môi trường mẫu và README hướng dẫn:

| File | Mục đích |
| :--- | :--- |
| `ADHT_Read_Only.postman_collection.json` | 12 request GET để kiểm tra health, trạng thái, số đo, lịch sử và phản hồi lỗi. |
| `ADHT_Manual_Operations.postman_collection.json` | 4 request để đọc trạng thái, thử còi, đổi ngưỡng và tra kết quả thao tác. |
| `ADHT_Example.postman_environment.json` | Môi trường mẫu chứa URL backend và mã trạm; token để trống. |

Nhập ba file JSON vào Postman, chọn môi trường **ADHT - môi trường mẫu**, rồi điền `base_url`, `api_token` và `device_id`. Ví dụ URL local là `http://localhost:8000/api`. Dùng collection chỉ đọc để kiểm tra kết nối và dữ liệu trước; các request điều khiển được gửi riêng khi chủ động thử trạm. Giữ token trong môi trường sử dụng riêng khi chia sẻ bộ collection.

Các bước thực hiện nằm ở mục 5.4 của `DEPLOY.md`; cách đọc phản hồi và thử từng thao tác nằm trong `postman/README.md`. Bộ Postman kiểm tra dịch vụ đang chạy và được sử dụng riêng với lệnh kiểm thử tự động ở trên.

---

## 🔭 Hướng phát triển

- **Đăng nhập và phân quyền theo trạm:** tài khoản Khách hàng được cấp quyền quản lý các trạm được giao; Quản trị hệ thống quản lý toàn bộ trạm.
- **Lịch sử cảnh báo bền vững:** lưu, đồng bộ và tải lại cảnh báo sau khi mất mạng hoặc khởi động lại app.
- **Dự báo thời tiết:** hoàn thiện và kích hoạt phần tích hợp forecast đang được tạm hoãn.

Các mục trên là hướng mở rộng, chưa thuộc chức năng hoàn chỉnh của phiên bản hiện tại. Danh sách cảnh báo trong app hiện được giữ trong bộ nhớ của phiên mở ứng dụng.

---

## 👥 Nhóm thực hiện

Dự án được phát triển bởi nhóm **ADHT**, phục vụ học phần **IoT và Ứng dụng**.

Nhóm trân trọng cảm ơn giảng viên hướng dẫn và các thành viên đã đóng góp vào thiết kế phần cứng, firmware, backend, ứng dụng Android và quá trình kiểm thử hệ thống.

<div align="center">
  <i>ADHT · Trạm quan trắc thời tiết thông minh</i>
</div>
