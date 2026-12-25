# Hướng dẫn triển khai hệ thống ADHT Weather Station

Tài liệu hướng dẫn cấu hình và triển khai lại hệ thống gồm Supabase PostgreSQL, EMQX Cloud, Firebase Cloud Messaging, một backend NestJS trên Render, firmware ESP32 và ứng dụng Flutter Android. Các giá trị trong ví dụ cần được thay bằng cấu hình của hệ thống bàn giao.

## 1. Chuẩn bị mã nguồn và công cụ

```text
IoT-project/
├── adht-weather-backend/     # NestJS, REST API, Socket.IO, MQTT và FCM
├── adht-weather-firmware/    # Firmware ESP32, PlatformIO và Arduino
├── adht-weather-app/         # Ứng dụng Flutter Android
├── tools/                   # Mô phỏng các trạm ảo
├── postman/                 # Collection REST API, môi trường mẫu và hướng dẫn
├── tests/                   # Script chạy kiểm thử và dữ liệu mẫu
├── database/init.sql        # Lược đồ database và các RPC
├── render.yaml              # Cấu hình triển khai backend trên Render
└── DEPLOY.md
```

Các phiên bản công cụ sử dụng để build và triển khai hệ thống:

| Thành phần | Công cụ |
| --- | --- |
| Backend local | Node.js 22 và Bun 1.4.2 để cài theo `bun.lock` |
| Backend Docker | Docker Engine hoặc Docker Desktop, Dockerfile tự cài môi trường build |
| Firmware ESP32 (C++) | VS Code và extension PlatformIO IDE; driver USB nếu máy chưa nhận bo mạch |
| App Android | Flutter 3.50.1 stable, Android SDK, JDK phù hợp với Gradle của dự án; môi trường build hiện tại dùng JDK 21 |
| Simulator | Python 3.10 trở lên, môi trường ảo và dependency trong `tools/requirements.txt` |
| Kiểm tra REST API | Postman nếu dùng bộ collection tại mục 5.4 |

Mở terminal tại thư mục gốc của bản mã nguồn và lưu đường dẫn để các lệnh sau dùng cùng vị trí. Khi mở terminal khác, thực hiện lại bước này tại thư mục gốc.

```bash
export IOT_PROJECT_DIR="$PWD"
```

Chuẩn bị các file cấu hình cục bộ bằng cách sao chép nếu file đích chưa tồn tại. Giữ cấu hình thực tế đang có khi triển khai lại.

```bash
cd "$IOT_PROJECT_DIR"
test -f adht-weather-backend/.env || cp adht-weather-backend/.env.example adht-weather-backend/.env
test -f adht-weather-firmware/.env || cp adht-weather-firmware/.env.example adht-weather-firmware/.env
```

## 2. Supabase và thông tin trạm

Backend sử dụng Supabase PostgreSQL để lưu thông tin trạm, số đo, cấu hình và trạng thái xử lý. Project Supabase cần có đầy đủ các bảng và RPC mà backend sử dụng. Lược đồ database và định nghĩa RPC được mô tả trong `database/init.sql`.

Từ project Supabase được cấu hình cho hệ thống, lấy `Project URL` và khóa `service_role` tương ứng để cấu hình `SUPABASE_URL` và `SUPABASE_SERVICE_ROLE_KEY` ở backend. Các bảng cần có gồm `devices`, `weather_logs`, `weather_logs_v2`, `station_state`, `device_operations`, `station_availability`, `live_leases` và `alert_deliveries`.

Kiểm tra danh sách trạm qua `GET /api/devices` sau khi backend sẵn sàng. Mỗi trạm cần có bản ghi `devices` với `device_id`, tên và MAC đúng. Nếu cần đăng ký thêm trạm, gửi `POST /api/devices` bằng API client hoặc lệnh curl ở mục 5.3, kèm Bearer token và payload sau. Swagger tại endpoint `/docs` dùng để tra cứu API và cấu trúc payload.

```json
{
  "device_id": "adht_weather_01",
  "name": "Trạm 01",
  "mac": "AA:BB:CC:DD:EE:01"
}
```

Dùng MAC thật của ESP32 khi đăng ký trạm vật lý. Với trạm đã tồn tại, kiểm tra lại định danh trước khi tiếp tục. Các ID dự kiến trong app là `adht_weather_01`, `adht_weather_02` và `adht_weather_03`.

## 3. EMQX Cloud và Firebase

### 3.1. EMQX Cloud Serverless

Trong deployment EMQX đang dùng, lấy hostname broker, cổng TLS `8883`, username và password MQTT. `MQTT_BROKER_HOST` chỉ chứa hostname, ví dụ `xxxxxxxx.ala.asia-southeast1.emqxsl.com`. Điền cùng broker và thông tin đăng nhập hợp lệ vào cấu hình backend và firmware.

Cấp quyền MQTT theo các topic thực tế sau. Với mỗi trạm, thay `{device_id}` bằng ID trạm; ký tự `+` trong subscription của backend đại diện cho một cấp topic.

| Thành phần | Publish | Subscribe |
| --- | --- | --- |
| ESP32 hoặc simulator | `adht/weather/{device_id}/telemetry`, `adht/weather/{device_id}/telemetry/log`, `adht/weather/{device_id}/status`, `adht/weather/{device_id}/events`, `adht/weather/{device_id}/ack`, `adht/weather/status` | `adht/weather/{device_id}/command`, `adht/weather/{device_id}/config`, `adht/weather/{device_id}/live` |
| Backend | `adht/weather/{device_id}/command`, `adht/weather/{device_id}/config`, `adht/weather/{device_id}/live` | `adht/weather/+/telemetry`, `adht/weather/+/telemetry/log`, `adht/weather/+/status`, `adht/weather/+/events`, `adht/weather/+/ack`, `adht/weather/status` |

`adht/weather/status` là topic trạng thái chung, cần được cấp quyền riêng nếu ACL đang giới hạn theo từng trạm. Các thiết bị và backend đang chạy đồng thời cần client ID khác nhau. Firmware dùng `DEVICE_ID` làm client ID, còn backend dùng `MQTT_CLIENT_ID`.

Backend nhận dữ liệu trực tiếp qua MQTT trong phương án triển khai này. Biến `ENABLE_WEBHOOK_TELEMETRY` có giá trị mặc định `false`. Nếu chủ động triển khai Rule Engine gửi HTTP webhook, cần cấu hình và kiểm thử đường tiếp nhận đó riêng.

### 3.2. Firebase Cloud Messaging

Chọn Firebase project đang dùng cho cả backend và app. Ứng dụng Android được đăng ký với `applicationId` là `com.example.weather_monitoring`, khớp cấu hình trong `adht-weather-app/android/app/build.gradle.kts`.

1. Tải `google-services.json` của đúng ứng dụng Android và đặt tại `adht-weather-app/android/app/google-services.json`.
2. Từ phần Service accounts của Firebase project, chuẩn bị JSON service account hợp lệ cho backend. Khi chạy local, đặt tại `adht-weather-backend/serviceAccountKey.json`, khớp `FIREBASE_CREDENTIALS_PATH` trong `.env`.
3. Khi chạy Render, điền nội dung JSON service account vào `FIREBASE_CREDENTIALS_JSON`. Backend hỗ trợ JSON nguyên bản hoặc chuỗi Base64 của toàn bộ JSON. Khi biến này có giá trị, backend dùng nó để khởi tạo Firebase Admin.
4. Giữ `FIREBASE_ALERT_TOPIC=adht_weather_alerts` để khớp topic mặc định của app. Nếu đổi topic backend, build app với `FCM_ALERT_TOPIC` tương ứng ở mục 7.

`google-services.json` phục vụ SDK Android, còn service account phục vụ Firebase Admin trên backend. Repo đã có quy tắc giữ các file cấu hình cục bộ và khóa quản trị bên ngoài Git.

## 4. Cấu hình và kiểm tra backend local

### 4.1. Các biến môi trường

Điền cấu hình thật vào `adht-weather-backend/.env` theo file mẫu. Các biến cần đối chiếu gồm những mục sau.

| Biến | Giá trị hoặc cách điền |
| --- | --- |
| `API_AUTH_TOKEN` | Token riêng của hệ thống, phải khớp token truyền lúc build app |
| `ALLOWED_DEVICE_IDS` | `adht_weather_01,adht_weather_02,adht_weather_03`, danh sách trạm được phép truy cập qua API và Socket.IO |
| `DEVICE_DEPLOYMENTS` | Ví dụ `adht_weather_01=dep-001,adht_weather_02=dep-001,adht_weather_03=dep-001`, khớp deployment của từng trạm |
| `V2_CUTOVER_ENABLED` | `true` khi các trạm đã gửi `minute_log` v2 và database hiện có hỗ trợ v2 |
| `MQTT_BROKER_HOST`, `MQTT_USERNAME`, `MQTT_PASSWORD` | Thông tin từ deployment EMQX |
| `MQTT_CLIENT_ID` | Ví dụ `adht_backend_local` cho tiến trình local, khác ID backend cloud |
| `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY` | URL và khóa của project Supabase dùng cho hệ thống |
| `FIREBASE_CREDENTIALS_PATH` | `serviceAccountKey.json` khi chạy local bằng file |
| `FIREBASE_CREDENTIALS_JSON` | Điền khi dùng JSON qua biến môi trường, được ưu tiên hơn đường dẫn file |

Code có mặc định `PORT=8000`, `API_PREFIX=api`, `MQTT_BROKER_PORT=8883`, `MQTT_USE_TLS=true`, `SUPABASE_TABLE=weather_logs`, `SUPABASE_V2_TABLE=weather_logs_v2` và `FIREBASE_ALERT_TOPIC=adht_weather_alerts`.

Khi `V2_CUTOVER_ENABLED=true`, backend lưu lịch sử qua bản ghi phút v2 và tiếp tục dùng telemetry trực tiếp để cập nhật app. Trạm phải gửi v2 để có lịch sử mới. Firmware mẫu bật `ENABLE_V2_MINUTE_LOG_PUBLISHER=1`; simulator cũng cần bật v2 như mục 6.3. Trạm phát v2 trong môi trường production phải có mục tương ứng trong `DEVICE_DEPLOYMENTS`.

Cấu hình mẫu backend và Render đã đặt `ALLOWED_DEVICE_IDS=adht_weather_01,adht_weather_02,adht_weather_03`. Danh sách này giới hạn các trạm được xem, điều khiển và đăng ký nhận dữ liệu qua API/Socket.IO. Khi thêm hoặc đổi ID trạm, cập nhật danh sách này cùng `DEVICE_DEPLOYMENTS` và bản ghi đăng ký trạm. Nếu chạy client trong trình duyệt, cấu hình `CORS_ORIGINS` theo đúng origin của client. App Android dùng REST và Socket.IO theo URL backend.

### 4.2. Cài dependency, build và khởi chạy

Các lệnh dùng lockfile Bun đang được repo và Dockerfile sử dụng.

```bash
cd "$IOT_PROJECT_DIR/adht-weather-backend"
bun install --frozen-lockfile
bun run build
NODE_ENV=production bun run start:prod
```

Backend local lắng nghe ở `http://localhost:8000` khi dùng cổng mặc định. REST API có tiền tố `/api`, Swagger ở `/docs` và Socket.IO dùng path `/ws/telemetry`. Khởi tạo Firebase Admin là một phần của quá trình start, nên cần cấu hình service account trước khi chạy. Mở terminal thứ hai để kiểm tra health theo mục 5.3, thay URL bằng `http://localhost:8000`.

## 5. Triển khai lại backend trên Render hoặc Docker

### 5.1. Triển khai lại service Render hiện có

1. Kiểm tra mã nguồn cần triển khai đã được commit và push lên nhánh mà service đang theo dõi, hiện dự kiến là `master`.
2. Mở đúng Web Service của backend trong Render Dashboard. Xem lại repo, branch và cấu hình Docker. Khi tham chiếu từ thư mục gốc repo, Dockerfile là `./adht-weather-backend/Dockerfile`, build context là `./adht-weather-backend`.
3. Trong Environment, đối chiếu các biến ở bảng dưới với hệ thống hiện có, lưu thay đổi khi cần. Kiểm tra `DEVICE_DEPLOYMENTS` trước khi nhận trạm v2.
4. Chọn Manual Deploy → Deploy latest commit để triển khai lại mã mới nhất. Theo dõi build log đến khi image hoàn tất và runtime log đến khi backend khởi động.
5. Thực hiện kiểm tra mục 5.3. Nếu giữ nguyên service, đối chiếu lại domain hiện có. Nếu Render cấp domain mới do tạo service khác, cập nhật URL backend trong app theo mục 7.

### 5.2. Tạo service từ Blueprint hoặc chạy Docker local

Để tạo môi trường Render từ repo, chọn New → Blueprint, kết nối repo và branch cần dùng rồi chọn `render.yaml` tại thư mục gốc. Cấu hình hiện tại mô tả một Docker Web Service, region Singapore, plan Free và health check `/api/health`. Các biến `sync: false` được nhập bằng Dashboard khi tạo service.

| Biến Render | Giá trị cần cung cấp |
| --- | --- |
| `NODE_ENV` | Blueprint đặt `production` |
| `API_AUTH_TOKEN` | Token khớp app |
| `ALLOWED_DEVICE_IDS` | Blueprint đặt `adht_weather_01,adht_weather_02,adht_weather_03`; cập nhật theo danh sách trạm triển khai |
| `DEVICE_DEPLOYMENTS` | Ánh xạ ID trạm sang deployment ID |
| `V2_CUTOVER_ENABLED` | Blueprint đặt chuỗi `true`, cần trạm gửi v2 |
| `MQTT_BROKER_HOST` | Hostname EMQX |
| `MQTT_USERNAME`, `MQTT_PASSWORD` | Tài khoản MQTT hợp lệ |
| `MQTT_CLIENT_ID` | Blueprint đặt `adht_backend_cloud` |
| `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY` | URL và khóa của project Supabase dùng cho hệ thống |
| `FIREBASE_CREDENTIALS_JSON` | Nội dung JSON hoặc Base64 service account Firebase |

Với Blueprint đã tồn tại, Render bỏ qua việc cập nhật biến có `sync: false` từ YAML. Cập nhật giá trị của chúng trực tiếp trong Environment của service. Khi triển khai, giữ một backend vận hành cho bộ trạm demo. Nếu chạy thêm bản local để thử nghiệm, đặt `MQTT_CLIENT_ID` khác nhau và chú ý cả hai đều có thể xử lý cảnh báo từ cùng broker.

Blueprint hiện giới hạn build tự động theo đường dẫn `adht-weather-backend/**`. Với thay đổi nằm ngoài thư mục đó hoặc khi cần triển khai lại chủ động, dùng Manual Deploy và kiểm tra commit thực tế trong Dashboard.

Plan Free có cơ chế ngủ khi 15 phút không có HTTP request hoặc WebSocket message đi vào, rồi thức lại khi có yêu cầu phù hợp. Vì backend còn nhận số đo và phát cảnh báo, cần kiểm tra trạng thái service trước buổi demo và theo dõi khoảng gián đoạn nếu service ngủ.

Nếu muốn chạy image Docker trên máy local, dùng các lệnh sau từ terminal đã đặt `IOT_PROJECT_DIR`. File service account ở đường dẫn chuẩn bị tại mục 3.2 được mount vào container ở chế độ chỉ đọc.

```bash
cd "$IOT_PROJECT_DIR"
docker build -t adht-weather-backend ./adht-weather-backend
docker run --rm --name adht-weather-backend-local \
  -p 8000:8000 \
  --env-file "$IOT_PROJECT_DIR/adht-weather-backend/.env" \
  -e PORT=8000 \
  -e NODE_ENV=production \
  -e MQTT_CLIENT_ID=adht_backend_docker \
  -e FIREBASE_CREDENTIALS_PATH=/run/secrets/firebase-admin.json \
  --mount "type=bind,src=$IOT_PROJECT_DIR/adht-weather-backend/serviceAccountKey.json,dst=/run/secrets/firebase-admin.json,readonly" \
  adht-weather-backend
```

Dockerfile dùng `CMD ["node", "dist/main.js"]`, còn Render cấp `PORT` cho service và backend lắng nghe trên `0.0.0.0`. Image được build từ source theo `bun.lock`. Khóa Firebase local được cấp cho container tại runtime như ví dụ trên.

### 5.3. Kiểm tra backend sau triển khai

Đặt URL origin của service, phần này chưa thêm `/api`. Ví dụ dưới đây dùng biến token của terminal để có thể lặp lại các lệnh kiểm tra.

```bash
IOT_BACKEND_ORIGIN='https://ten-service.onrender.com'
IOT_API_TOKEN="$(python3 -c 'import getpass; print(getpass.getpass("API_AUTH_TOKEN: "))')"

curl -fsS "$IOT_BACKEND_ORIGIN/api/health"
curl -fsS -H "Authorization: Bearer $IOT_API_TOKEN" "$IOT_BACKEND_ORIGIN/api/health/ready"
curl -fsS -H "Authorization: Bearer $IOT_API_TOKEN" "$IOT_BACKEND_ORIGIN/api/health/metrics"
curl -fsS -H "Authorization: Bearer $IOT_API_TOKEN" "$IOT_BACKEND_ORIGIN/api/devices"
```

`/api/health` trả `200` khi tiến trình phục vụ request. `/api/health/ready` cần trả `200` cùng các trạng thái MQTT đã kết nối, đã subscribe và database truy cập được. Metrics giúp kiểm tra bộ đếm ingest v2, thời điểm nhận số đo mới và lỗi RPC/FCM. Các phản hồi nghiệp vụ được backend bọc trong trường `data`.

Readiness hiện chỉ kiểm tra truy cập database bằng truy vấn bảng `devices`; kết quả `200` chưa xác nhận đủ các bảng và RPC phục vụ lịch sử, điều khiển và cảnh báo. Tiếp tục kiểm tra từng luồng theo mục 8.

Nếu danh sách trạm chưa có trạm cần dùng, có thể đăng ký bằng lệnh sau trong cùng terminal đã đặt `IOT_BACKEND_ORIGIN` và `IOT_API_TOKEN`. Thay MAC ví dụ bằng MAC của thiết bị cần đăng ký; chỉ gửi khi trạm chưa tồn tại.

```bash
curl -fsS -X POST "$IOT_BACKEND_ORIGIN/api/devices" \
  -H "Authorization: Bearer $IOT_API_TOKEN" \
  -H 'Content-Type: application/json' \
  --data '{"device_id":"adht_weather_01","name":"Trạm 01","mac":"AA:BB:CC:DD:EE:01"}'
```

Kết quả mong đợi là HTTP `201` và thông tin trạm trong trường `data`. Nếu nhận HTTP `409`, ID hoặc MAC đã tồn tại; kiểm tra lại danh sách trạm.

### 5.4. Kiểm tra REST API bằng Postman

Bộ kiểm tra được đặt tại `postman/` ở gốc mã nguồn:

| File | Nội dung |
| --- | --- |
| `ADHT_Read_Only.postman_collection.json` | 12 request GET: health, readiness, danh sách/thông tin/trạng thái trạm, số đo, lịch sử, metrics và hai ca phản hồi lỗi. |
| `ADHT_Manual_Operations.postman_collection.json` | 4 request: đọc trạng thái, kêu còi, đổi ngưỡng mưa và tra kết quả operation. |
| `ADHT_Example.postman_environment.json` | Môi trường mẫu; `api_token` để trống. |
| `README.md` | Hướng dẫn sử dụng collection và đọc kết quả. |

1. Trong Postman, chọn **Import** và nhập ba file JSON trên; chọn môi trường **ADHT - môi trường mẫu**.
2. Đặt `base_url` thành URL backend kèm `/api`, không có dấu `/` cuối, ví dụ `https://ten-service.onrender.com/api` hoặc `http://localhost:8000/api`. Khác với `IOT_BACKEND_ORIGIN` ở mục 5.3, biến Postman này đã gồm tiền tố API.
3. Điền `api_token` bằng giá trị `API_AUTH_TOKEN` của backend và đặt `device_id` thành ID trạm đã đăng ký, thuộc `ALLOWED_DEVICE_IDS`. Token được điền trong môi trường sử dụng riêng; file mẫu bàn giao giữ trống.
4. Mở collection **ADHT - đọc dữ liệu và kiểm tra HTTP**, lần lượt gửi Health, Readiness, Danh sách trạm, Số đo mới nhất và Lịch sử. Với lịch sử theo khoảng thời gian UTC, sửa `trace_from` và `trace_to` thành khoảng có dữ liệu thực tế.
5. Để thử điều khiển, dùng collection **ADHT - thao tác thủ công trên trạm** và gửi từng request. Đọc trạng thái trước, lấy `data.desired_version` điền vào `expected_version` trước khi đổi ngưỡng. Request kêu còi hoặc đổi ngưỡng tác động tới trạm; chỉ gửi khi chủ động thử và khôi phục ngưỡng ban đầu sau khi hoàn tất. Không chạy cả collection này bằng Runner.
6. Lấy `data.operation_id` từ phản hồi tạo thao tác, điền vào `operation_id` rồi tra kết quả. Trạng thái `applied` xác nhận trạm đã áp dụng; HTTP `201` mới xác nhận backend tạo operation.

Script Readiness chấp nhận `200` hoặc `503` để kiểm tra định dạng phản hồi; chỉ `200` cùng các cờ trạng thái đạt mới xác nhận backend sẵn sàng. Hai ca thiếu token và sai `range` chủ động kỳ vọng `401` và `400`. Xem `postman/README.md` để đọc chi tiết phản hồi và trạng thái operation.

## 6. Biên dịch, nạp firmware và mô phỏng trạm

### 6.1. Sơ đồ chân ESP32

| Linh kiện | Chân hoặc giao tiếp | Ghi chú |
| --- | --- | --- |
| DHT11 | GPIO 26 | Đọc theo mốc 2,5 giây, lọc Kalman |
| Gàu lật mưa | GPIO 15, kéo lên, ngắt `FALLING` | Cấu hình hiện tại 7,5 ml/lần lật, diện tích phễu 9.498 mm² |
| Chong chóng gió | GPIO 13, kéo lên, ngắt `FALLING` | Đường kính quỹ đạo tâm gáo 165 mm, một xung/vòng, hệ số 2,5 |
| OLED SH1106 128×64 | I2C 0x3C, SDA 21, SCL 22 | Driver hiện tại dùng Adafruit SH110X |
| LED và buzzer | LED GPIO 33 active-low, buzzer GPIO 2 active-high | Cảnh báo tại trạm và điều khiển từ xa |
| SET / UP / DOWN | GPIO 32 / 35 / 34 | GPIO 34 và 35 cần điện trở kéo lên ngoài |

Đối chiếu lại `adht-weather-firmware/src/config.h` với phần cứng được bàn giao trước khi cấp nguồn và nạp.

### 6.2. Cấu hình firmware, nạp và thiết lập Wi-Fi

Firmware ESP32 được viết bằng C++. Mở thư mục `adht-weather-firmware` bằng VS Code, cài extension PlatformIO IDE và chờ công cụ tải xong platform cùng thư viện của dự án. Environment đang dùng là `esp32doit-devkit-v1` trong `platformio.ini`. Python được PlatformIO sử dụng để chạy công cụ build và script `load_env.py`.

Điền broker, username, password, `DEVICE_ID`, `DEPLOYMENT_ID` và `ENABLE_V2_MINUTE_LOG_PUBLISHER=1` vào `adht-weather-firmware/.env`. Deployment ID phải khớp giá trị ánh xạ của trạm trong backend. `load_env.py` ưu tiên file `.env` ở thư mục firmware và đưa cấu hình vào macro lúc build.

Cắm ESP32 bằng cáp USB truyền dữ liệu. Trong PlatformIO, lần lượt chọn tác vụ **Build** để biên dịch, **Upload** để nạp firmware, rồi **Monitor** để xem log ở baud `115200`. Có thể thực hiện bằng các lệnh sau trong terminal của PlatformIO:

```bash
cd "$IOT_PROJECT_DIR/adht-weather-firmware"
pio run
pio run -t upload
pio device monitor --baud 115200
```

Nếu có nhiều cổng serial, dùng `pio device list` rồi thêm `--upload-port /dev/ttyUSB0` cho upload hoặc `--port /dev/ttyUSB0` cho monitor, thay bằng cổng thực tế. Tắt Serial Monitor trước khi nạp lại.

Wi-Fi đang chạy được đọc từ NVS. Khi NVS chưa có thông tin hợp lệ, ESP32 mở provisioning portal. Để đổi Wi-Fi, giữ SET ít nhất 8 giây rồi thả, đọc SSID và mật khẩu AP trên OLED, kết nối AP đó rồi mở `http://192.168.4.1`. Nhập mạng Wi-Fi 2,4 GHz cần dùng, chờ bước thử kết nối, lưu NVS và reboot. Các dòng `DEFAULT_WIFI_SSID`/`DEFAULT_WIFI_PASS` còn trong mẫu `.env` không quyết định đường kết nối hiện tại của `WifiManager`; thao tác provisioning ghi thông tin thực tế vào NVS.

Sau khi có Wi-Fi, firmware đồng bộ NTP rồi kết nối MQTTS. Quan sát IP, RSSI, log kết nối MQTT thành công, status online và bản tin v2. Bản ghi phút cần khoảng một cửa sổ đo 60 giây trước khi xuất hiện. Giữ `ENABLE_LIVE_LEASE_GATE=0` trong `adht-weather-firmware/src/config.h` cho cấu hình demo này để trạm gửi số đo trực tiếp theo chu kỳ, kể cả khi chưa có app mở xem.

### 6.3. Simulator cho Trạm 02 và 03

Tạo môi trường ảo tại thư mục gốc và chạy script với đường dẫn file cấu hình tường minh. Lệnh mặc định tạo hai trạm ảo `adht_weather_02` và `adht_weather_03`; hai trạm cần có bản ghi registry và ánh xạ deployment tương ứng.

```bash
cd "$IOT_PROJECT_DIR"
python3 -m venv .venv
.venv/bin/python -m pip install -r tools/requirements.txt
.venv/bin/python tools/simulate_nodes.py \
  --env-file adht-weather-firmware/.env \
  --v2 \
  --deployment-id dep-001
```

Dùng `--include-node1` khi chủ động mô phỏng Trạm 01 và ESP32 thật của ID đó đã tắt. Dùng `--help` để xem số trạm và chu kỳ gửi. Giữ mỗi ID trạm gắn với một thiết bị hoặc tiến trình mô phỏng đang hoạt động để tránh client takeover và lẫn dữ liệu.

## 7. Build và cài app Flutter Android

Kiểm tra Flutter 3.50.1 và môi trường Android bằng `flutter --version` và `flutter doctor -v`. Bảo đảm `google-services.json` ở đúng đường dẫn tại mục 3.2. Mở `adht-weather-app/lib/core/constants/api_constants.dart`, đặt `defaultBaseUrl` thành URL HTTPS của backend mới kèm `/api`, ví dụ `https://ten-service.onrender.com/api`. Cả Dio và dịch vụ Socket.IO hiện dùng địa chỉ này.

App hiện xác thực backend bằng `API_AUTH_TOKEN` được truyền lúc build hoặc chạy. Token cần khớp Environment trên Render. Các lệnh dưới yêu cầu nhập token trong terminal rồi truyền giá trị đó vào lệnh build.

```bash
cd "$IOT_PROJECT_DIR/adht-weather-app"
flutter pub get
flutter analyze --no-fatal-infos
flutter test

IOT_API_TOKEN="$(python3 -c 'import getpass; print(getpass.getpass("API_AUTH_TOKEN: "))')"
flutter build apk --release --dart-define="API_AUTH_TOKEN=$IOT_API_TOKEN"
```

Lệnh analyze vẫn báo các thông tin deprecated Material ở mức info; tham số `--no-fatal-infos` cho phép tiếp tục khi chỉ có các thông tin này. Cần xử lý các lỗi hoặc warning trước khi build. Nếu cần chạy trực tiếp qua USB, dùng `flutter run --dart-define="API_AUTH_TOKEN=$IOT_API_TOKEN"`.

Khi chủ động đổi topic FCM, truyền thêm `--dart-define=FCM_ALERT_TOPIC=ten_topic` vào cùng lệnh build hoặc run và đặt `FIREBASE_ALERT_TOPIC` ở backend tương ứng. Với topic mặc định `adht_weather_alerts`, dùng lệnh build phía trên.

APK đầu ra nằm tại `adht-weather-app/build/app/outputs/flutter-apk/app-release.apk`. Chép APK sang điện thoại để cài hoặc dùng `adb install -r build/app/outputs/flutter-apk/app-release.apk` khi đang ở thư mục app. Bản release hiện ký bằng debug keystore theo Gradle của repo, phù hợp cho bản cài thử nội bộ. Để cập nhật đè bản đang có, cần cùng application ID và chữ ký, cùng version code phù hợp. Nếu đổi máy build hoặc khóa ký, kiểm tra tính tương thích trước khi cài cập nhật.

Trên app, bật nhận cảnh báo và chấp thuận quyền thông báo của Android. App dùng topic chung cho các trạm của bộ demo. APK hiện chứa token có quyền gọi lệnh và cấu hình backend, nên bản cài này được bàn giao cho người có quyền vận hành hệ thống.

## 8. Kiểm tra đầu cuối trước khi demo

| Luồng | Cách kiểm tra | Kết quả cần thấy |
| --- | --- | --- |
| Backend | Gọi health, ready và xem log | Tiến trình hoạt động, MQTT subscribe và database đều sẵn sàng |
| Đăng ký trạm | Gọi `GET /api/devices` | Có đúng ID trạm vật lý và các trạm ảo đang dùng |
| Số đo trực tiếp | Mở đúng trạm trên app và quan sát số đo | WebSocket kết nối, Dashboard cập nhật theo telemetry mới |
| Lịch sử v2 | Đợi một cửa sổ phút, refresh biểu đồ và xem metrics | Có ingest v2 thành công và lịch sử mới; kiểm tra cả chất lượng đồng hồ |
| Điều khiển | Bật LED hoặc còi từ app | Trạm phản ứng, ACK được backend ghi nhận |
| Cấu hình | Đổi ngưỡng, đợi xác nhận rồi đọc lại | Cấu hình có version và trạng thái đã được trạm áp dụng |
| Cảnh báo foreground | Dùng trạm mô phỏng hoặc tạo tình huống vượt ngưỡng có kiểm soát | Toast và chuông app có cảnh báo |
| Cảnh báo background | Cho app về nền rồi tạo một cảnh báo đủ điều kiện | Android hiện thông báo; chạm mở đúng trạm |

Khi thử cảnh báo số đo, bật `Auto Alert` của trạm và công tắc nhận cảnh báo trên điện thoại. Trạm ảo 02 có nhiệt độ ban đầu khoảng 38,6 °C, còn trạm ảo 03 có mưa ban đầu khoảng 32 mm/h; có thể đối chiếu với ngưỡng đang lưu trong cấu hình trạm để chọn ca thử. Backend đọc chính sách cảnh báo qua bộ nhớ đệm tối đa khoảng 15 giây. Cùng một loại cảnh báo trên cùng trạm có thời gian chờ gửi lặp 5 phút; việc thử liên tiếp có thể chưa phát sinh thông báo mới.

Nếu thiếu một bước, dựa vào log và metrics để xác định tầng dừng. Kết quả gửi FCM thành công ở backend xác nhận FCM đã nhận yêu cầu; quan sát trên điện thoại mới xác nhận phần hiển thị.

## 9. Xử lý lỗi thường gặp

| Biểu hiện | Điểm cần kiểm tra |
| --- | --- |
| Backend lỗi lúc khởi tạo Firebase Admin | Nội dung JSON service account, project tương ứng, tên biến `FIREBASE_CREDENTIALS_JSON` hoặc file `FIREBASE_CREDENTIALS_PATH` |
| Backend local chạy được nhưng Docker lỗi credential | Mount file tại runtime như mục 5.2, hoặc cấu hình JSON qua environment |
| REST trả 401 / Socket bị từ chối | Token trong APK khớp backend, build lại sau khi thay token; kiểm tra app đang gọi đúng domain |
| Live cập nhật nhưng lịch sử mới trống | `V2_CUTOVER_ENABLED`, cờ phát v2 của trạm, deployment binding, NTP và bộ đếm ingest v2 |
| Bản tin v2 bị từ chối | Registry của trạm, `DEVICE_DEPLOYMENTS`, `DEPLOYMENT_ID`, cấu trúc JSON và chất lượng thời gian |
| Trạm liên tục mất MQTT | Client ID trùng, broker/cổng/tài khoản, kết nối Wi-Fi và đồng bộ NTP trước TLS |
| Wi-Fi đã sửa trong `.env` nhưng trạm vẫn dùng Wi-Fi cũ | Dùng portal để cập nhật thông tin đã lưu trong NVS theo mục 6.2 |
| API phản hồi chậm sau thời gian ngừng sử dụng | Trạng thái ngủ/thức của Render Free, cold start và readiness sau khi thức |
| Backend có gửi FCM nhưng Android chưa hiện | Cùng Firebase project/topic, công tắc nhận push, quyền thông báo và trạng thái đăng ký; sau force stop từ Settings cần mở lại app |
| Lệnh hoặc cấu hình còn pending | MQTT subscribe, topic theo ID, deployment và thời hạn request, ACK và trạng thái operation |

Nếu đã buộc dừng ứng dụng trong Settings của Android, mở lại app để tiếp tục nhận FCM. Kiểm tra thêm quyền thông báo và công tắc nhận cảnh báo trong app trước khi thử lại.

Khi đổi domain backend hoặc token, build lại app với cấu hình mới. Khi đổi broker hoặc deployment ID của trạm, đối chiếu cấu hình backend, firmware và simulator trước lần chạy tiếp theo.

## 10. Kiểm thử tự động

Các script chạy kiểm thử và dữ liệu mẫu được tập trung trong thư mục `tests` tại gốc dự án:

```text
tests/
├── fixtures/v2/
│   ├── minute-log-valid.json
│   ├── minute-log-invalid-missing-sequence.json
│   └── minute-log-invalid-counter-decrease.json
└── scripts/run.sh
```

Các ca kiểm thử vẫn đặt cùng từng thành phần: backend trong `adht-weather-backend/test`, app trong `adht-weather-app/test`, logic firmware trong `adht-weather-firmware/test` và simulator trong các file `tools/test_*.py`. Backend đọc dữ liệu mẫu từ `tests/fixtures/v2`.

### 10.1. Chuẩn bị công cụ và dependency

Dùng Bash để chạy script. Mỗi nhóm cần công cụ tương ứng ở mục 1. Riêng test logic firmware cần trình biên dịch `g++` hỗ trợ C++17 trên máy tính. Có thể chạy phần này bằng terminal Linux hoặc WSL; các tác vụ Build và Upload trong PlatformIO vẫn dùng để biên dịch và nạp firmware thật như mục 6.2.

Nếu chưa cài dependency ở các bước trước, thực hiện:

```bash
cd "$IOT_PROJECT_DIR/adht-weather-backend"
bun install --frozen-lockfile

cd "$IOT_PROJECT_DIR/adht-weather-app"
flutter pub get

cd "$IOT_PROJECT_DIR"
python3 -m venv .venv
.venv/bin/python -m pip install -r tools/requirements.txt
```

Script ưu tiên Python tại `.venv/bin/python` ở gốc dự án. Nếu chưa có môi trường đó, script dùng `python3`. Có thể chọn môi trường đã cài `paho-mqtt` bằng cách đặt `PYTHON_BIN` khi chạy.

### 10.2. Chạy kiểm thử

Chạy cả bốn nhóm:

```bash
cd "$IOT_PROJECT_DIR"
bash tests/scripts/run.sh all
```

Hoặc chọn từng nhóm:

```bash
cd "$IOT_PROJECT_DIR"
bash tests/scripts/run.sh backend
bash tests/scripts/run.sh app
bash tests/scripts/run.sh firmware
bash tests/scripts/run.sh simulator
```

| Nhóm | Nội dung thực hiện |
| --- | --- |
| `backend` | Build NestJS rồi chạy toàn bộ file `test/*.test.cjs` bằng Node.js |
| `app` | Chạy `flutter analyze --no-pub --no-fatal-infos` và `flutter test --no-pub` |
| `firmware` | Biên dịch và chạy test C++ của logic DHT cùng hàng đợi MQTT trên máy tính; file thực thi được tạo trong thư mục tạm và dọn sau khi chạy |
| `simulator` | Chạy toàn bộ unit test Python trong `tools/test_*.py` |
| `all` | Chạy lần lượt backend, firmware, simulator và app; dừng khi một nhóm thất bại |

Khi thiếu công cụ hoặc dependency, script trả mã lỗi và chỉ ra bước cần chuẩn bị. Khi hoàn tất, script trả mã `0` và thông báo nhóm kiểm thử đã thành công. Các unit test sử dụng mock; test Socket.IO có mở server tạm trên loopback của máy tính. Kiểm tra đầu cuối với broker, database, ESP32 và điện thoại thực hiện riêng theo mục 8.

Bộ Postman ở mục 5.4 dùng để kiểm tra REST API trên backend đang chạy; các request này không được thực thi bởi `tests/scripts/run.sh all`.
