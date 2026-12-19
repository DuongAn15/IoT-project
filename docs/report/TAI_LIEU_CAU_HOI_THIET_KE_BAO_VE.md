# Tài liệu Bộ Câu hỏi Nguyên lý & Quyết định Thiết kế (Phục vụ Bảo vệ)

Tài liệu tổng hợp **khung trả lời nhanh**, **24 câu hỏi xoáy "Tại sao thiết kế như vậy?"** trải đều 4 tầng (Firmware/Phần cứng, Giao thức, Backend/DB, App Flutter), cùng **giới hạn đánh đổi & checklist trước giờ bảo vệ**, đối chiếu 100% với mã nguồn thực tế của hệ thống ADHT Weather.

---

## Khung 3 bước trả lời mọi câu hỏi thiết kế của GVHD

1. **Vấn đề thực tế:** Nếu làm cách đơn giản thông thường thì gặp lỗi/lãng phí gì?
2. **Quyết định & Con số cụ thể:** Hệ thống đã dùng cơ chế gì, tham số bao nhiêu, ở tầng nào?
3. **Đánh đổi / Giới hạn:** Chấp nhận đánh đổi gì và hướng mở rộng ra sao?

---

## Phần 1 — Phần cứng & Firmware ESP32

### 1. Tại sao đo mưa và gió phải dùng ngắt ngoài (ISR) mà không đọc `digitalRead` trong `loop()`?
- Xung đóng công tắc từ (reed switch) khi gáo gió quay nhanh rất ngắn, trong khi `loop()` có lúc bị nghẽn hàng trăm ms đến vài giây để bắt tay TLS/MQTT hoặc vẽ màn hình OLED I2C.
- Dùng ISR (`IRAM_ATTR`) giúp bắt xung tức thời ở mức phần cứng, không bao giờ trượt mẫu.

### 2. Tại sao thời gian chống dội (debounce) của mưa là `400 ms`, còn của gió chỉ là `3 ms`?
- **Mưa (`400 ms`):** Gầu bập bênh lật cơ học chậm và khi nam châm quét qua dễ làm lưỡi gà công tắc từ rung (chatter) kéo dài vài chục–trăm ms $\rightarrow$ `400 ms` chặn triệt để lỗi đếm đúp 1 lần lật thành nhiều xung.
- **Gió (`3 ms`):** Cánh quạt gió quay nhanh; `3 ms` cho phép đếm tới `~333 xung/s` (tương đương gió bão `> 65 m/s`), vừa lọc được dội tiếp điểm vừa không làm bão hòa ở tốc độ cao.

### 3. Tại sao ngay đầu hàm ngắt mưa `handleRainInterrupt()` lại phải kiểm tra `gpio_get_level == 0`?
- Chân `GPIO 15` dùng pull-up nội (~45 kΩ) nên khi dây dài hoặc Wi-Fi phát sóng mạnh có thể xuất hiện gai nhiễu điện từ (EMI) sườn xuống kéo dài dưới `1 µs`.
- Đọc lại mức logic ngay trong ISR: nếu chân đã nảy về `HIGH` thì chắc chắn là gai nhiễu chứ không phải gầu lật thật $\rightarrow$ loại bỏ ngay.

### 4. Tại sao lọc DHT bằng Kalman 1D thay vì trung bình cộng trượt (Moving Average)? Tại sao mẫu đầu đặt `estimateError = 10000`?
- Trung bình trượt $N$ mẫu gây trễ pha ($N \times 2.5\text{ s}$) khi nhiệt độ thay đổi nhanh. Bộ lọc Kalman gọn nhẹ, triệt tốt nhiễu nhảy bậc $\pm 0.5\text{–}1^\circ\text{C}$ của DHT.
- Ở mẫu hợp lệ đầu tiên khi mới bật nguồn, đặt `estimateError = 10000` để hệ số Kalman Gain $\approx 1$, ép giá trị lọc nhảy thẳng tới nhiệt độ thực thay vì bò dần từ `0`, sau đó trả về `2.0`.

### 5. Tại sao `rain_rate` (mm/h) dùng cửa sổ trượt `180 giây`, còn gió giật `wind_max` dùng cửa sổ `10 phút`?
- Cảm biến gầu lật là rời rạc (`0.79 mm/xung` từ thực nghiệm `60 ml / 8 lần`). Nếu tính trên cửa sổ 5 giây thì chỉ 1 lần lật đã vọt ảo lên `568 mm/h`; cửa sổ trượt `180s` giúp quy đổi `mm/h` mượt và tự động về `0` sau 3 phút tạnh mưa.
- Còn cửa sổ 10 phút (`120 mẫu × 5s`) cho `wind_max` là quy chuẩn khí tượng để bắt đỉnh gió giật (*wind gust*).

### 6. Tại sao bản tin phút `v2` gửi `tip_count_start` và `tip_count_end` thay vì gửi thẳng số `mm` mưa của phút đó?
- (1) Gửi bộ đếm tích lũy đơn điệu kèm `counter_epoch` giúp phát hiện được nếu có khoảng trống bản tin hoặc reset bộ đếm.
- (2) Tách số đếm vật lý khỏi hệ số quy đổi (`calibration_version = "rain-bucket-v1"`), để Backend thống nhất công thức `0.78964 mm/xung`.

### 7. Tại sao hàng đợi Backlog khi mất mạng lưu trong RAM (`12` bản tin) mà không lưu vào Flash NVS?
- Flash có giới hạn số chu kỳ ghi/xóa. NVS chỉ dùng cho dữ liệu ít đổi (`boot_counter`, ngưỡng cảnh báo, Wi-Fi).
- Nếu mạng chập chờn mà ghi/xóa Flash mỗi 60 giây liên tục sẽ gây mòn Flash và làm trễ hệ thống. Giữ ring buffer 12 phút trong RAM (`MqttBacklogQueue`) là đánh đổi an toàn để chịu được các đợt rớt Wi-Fi/MQTT ngắn.

---

## Phần 2 — Giao thức & Kiến trúc Truyền thông

### 8. Tại sao ESP32 dùng MQTT over TLS mà không gọi thẳng HTTP POST lên Backend?
- Bắt tay HTTPS mỗi 5 giây trên ESP32 rất tốn RAM/CPU, lại chỉ là giao tiếp 1 chiều (muốn nhận lệnh LED/Buzzer từ xa phải polling liên tục).
- MQTT giữ 1 kết nối TLS `8883` duy nhất, truyền 2 chiều tức thì qua NAT và có sẵn **LWT (Last Will)** để Broker tự báo `offline` khi trạm mất điện đột ngột.

### 9. Tại sao App không nối thẳng vào MQTT Broker và Supabase mà phải đi qua Backend NestJS?
- **Bảo mật:** Nhúng tài khoản MQTT hay Supabase key vào file APK sẽ bị dịch ngược, lộ quyền ghi toàn bộ hệ thống.
- **Xử lý tập trung 24/7:** Đánh giá vượt ngưỡng và bắn FCM khi không ai mở App, điều phối Live Lease nhiều người xem, gom bucket biểu đồ và quản lý vòng đời lệnh đều cần một server trung tâm tin cậy.

### 10. Đã có WebSocket (Socket.IO) realtime rồi, tại sao vẫn phải tích hợp thêm Firebase FCM?
- Socket.IO chỉ hoạt động khi App đang mở ở Foreground; khi người dùng khóa máy hoặc đóng App, hệ điều hành Android sẽ cắt kết nối nền để tiết kiệm pin.
- FCM đi qua dịch vụ hệ thống Google Play nên đánh thức và hiển thị cảnh báo được ngay cả khi App đã tắt hoàn toàn.

### 11. Tại sao gửi FCM qua `Topic` (`adht_weather_alerts`) thay vì lưu Device Token từng máy vào DB rồi gửi vòng lặp?
- Cảnh báo thời tiết có tính chất quảng bá (broadcast). Dùng Topic giúp Backend chỉ cần gọi 1 request duy nhất tới FCM cho mọi người đăng ký, không phải tốn bảng DB quản lý/dọn dẹp token hết hạn khi người dùng gỡ cài đặt App.

### 12. Thư viện `PubSubClient` trên ESP32 chỉ publish được QoS 0, vậy làm sao hệ thống vẫn đảm bảo tin cậy?
- Dự án bù độ tin cậy ở **tầng ứng dụng**: log lịch sử `v2` có `MqttBacklogQueue` lưu gửi lại + chống trùng ở Backend; bản tin trạng thái `online` có slot `hasPendingStatus` giữ bản mới nhất kèm cờ `retain = true`; còn lệnh/cấu hình có bản tin **ACK** hai chiều đối chiếu qua bảng `device_operations` (và các kênh subscribe + LWT vẫn dùng QoS 1).

---

## Phần 3 — Backend & Cơ sở dữ liệu

### 13. Tại sao phải thiết kế cơ chế Live Lease (`TTL 45s`, App gia hạn mỗi `20s`)?
- Để dung hòa giữa **trải nghiệm mượt (5s/lần)** và **chi phí lưu trữ/băng thông**. Khi không ai xem App, trạm tắt luồng `v1` 5s và chỉ gửi `v2` 60s (`1.440 bản ghi/ngày` thay vì `17.280`, giảm 12 lần).
- Chọn chu kỳ gia hạn `20s < TTL 45s` để dù mạng di động rớt 1 gói gia hạn thì phiên xem live vẫn không bị ngắt quãng.

### 14. Tại sao xác định Online/Offline lại cần tới 3 trường `boot_counter`, `boot_id` và `status_seq`?
- Trong mạng bất đồng bộ, gói LWT `offline` của lần kết nối cũ có thể đến Backend **sau** gói `online` của lần boot mới, hoặc ESP32 vừa boot chưa kịp đồng bộ giờ NTP.
- `boot_counter` (tăng dần trong NVS) chặn mọi gói của lần khởi động cũ (`stale_boot_counter`); còn `boot_id` + `status_seq` bảo toàn thứ tự trạng thái trong cùng một phiên chạy.

### 15. Tại sao `MqttService` phải giới hạn hàng đợi `MAX_QUEUE_SIZE = 200` và `MAX_CONCURRENCY = 4`?
- Khi nhiều trạm có mạng lại và xả backlog cùng lúc, nếu mở kết nối DB không giới hạn sẽ làm nghẽn connection pool tới Supabase và treo tiến trình Backend.
- Giới hạn 4 worker song song tạo cơ chế điều tiết tải (*backpressure*) an toàn và theo dõi được số gói bị rơi qua `/api/health/metrics`.

### 16. Tại sao Backend phải gom nhóm (bucketing: `1h→1p`, `6h→5p`, `24h→10p`, `3d→30p`, `7d→1h`) thay vì trả dữ liệu thô cho App tự vẽ?
- 7 ngày dữ liệu phút có hơn `10.000` dòng; tải toàn bộ qua 4G vừa chậm vừa làm giật khung hình khi render biểu đồ trên điện thoại.
- Gom tại Backend giữ số điểm luôn ổn định (~60–168 điểm), tính chuẩn trung bình nhiệt/ẩm/gió, tổng lượng mưa và cờ `is_partial` theo đúng múi giờ.

### 17. Tại sao API lưu cấu hình (`PUT /config`) lại có `expected_version`, `desired_version` và `reported_version`?
- `expected_version` chống ghi đè xung đột (*Optimistic Concurrency*) khi 2 người cùng chỉnh cấu hình một lúc.
- Tách `desired_version` (cấu hình đã lưu trên server) và `reported_version` (phiên bản ESP32 báo ACK đã lưu vào NVS) giúp biết chính xác trạm thật đã áp dụng ngưỡng mới hay vẫn đang chờ đồng bộ.

### 18. Tại sao Cooldown cảnh báo 5 phút phải lưu xuống Postgres và phải tách nguồn `live` với `v2`?
- Lưu Postgres (`claimAlertDelivery`) để khi server restart không bị mất trạng thái cooldown gây spam thông báo (và nếu gửi FCM lỗi thì rollback ngay bằng `releaseAlertDelivery`).
- Tách nguồn `live` và `v2` để bản tin trung bình phút `v2` (ví dụ trung bình `25°C`) không xóa mất cooldown của đợt nóng tức thời `live` (`42°C`) vừa nổ trước đó vài giây.

### 19. Tại sao tách `/api/health` và `/api/health/ready`?
- `/health` (liveness) chỉ kiểm tra tiến trình Node.js còn sống để cloud không restart container oan khi DB lag tạm thời.
- `/health/ready` (readiness) kiểm tra thực sự cấu hình và kết nối tới Supabase (trả `503` nếu lỗi) để giám sát biết hệ thống đã sẵn sàng phục vụ hay chưa.

---

## Phần 4 — Ứng dụng Mobile Flutter

### 20. Tại sao App dùng đồng thời cả File JSON (`LatestWeatherFileStorage`) lẫn SQLite (`sqflite`) để cache offline?
- File JSON gọn nhẹ giúp nạp tức thì thẻ thời tiết hiện tại ngay khung hình đầu tiên khi mở App.
- SQLite (`weather_inday`, `weather_week`, `sync_cursors`) lưu dữ liệu có cấu trúc theo `station_id` + thời gian để truy vấn vẽ biểu đồ trong ngày và 7 ngày khi mất Internet.

### 21. Nếu người dùng chuyển liên tục Trạm 1 $\rightarrow$ Trạm 2 $\rightarrow$ Trạm 3 khi mạng yếu thì App chống lẫn dữ liệu bằng cách nào?
- Dùng bộ đếm phiên truy vấn (`_activeRequestId` ở Dashboard, `_activeLoadId` ở Settings) kết hợp kiểm tra lại `selectedDeviceIdProvider` sau mỗi lệnh `await`: mọi response trả về muộn của trạm cũ đều bị hủy bỏ, đồng thời state lệnh/cấu hình cũ được reset ngay khi đổi trạm.

### 22. Tại sao bấm `Toggle LED` hay `Lưu Cấu Hình` không báo Toast "Thành công" ngay khi gọi HTTP xong?
- Vì HTTP 200 mới chỉ xác nhận lệnh đã tới Backend/MQTT (`queued`/`published`), chưa chứng minh phần cứng ESP32 đã thực thi (`applied`).
- App hiển thị banner tiến trình trung thực theo vòng đời lệnh và cung cấp nút **Kiểm tra** để đối soát lại kết quả thực tế từ thiết bị.

### 23. Tắt thông báo trong cài đặt App khác gì với tắt `Auto Alert` trong cấu hình trạm?
- Tắt `Auto Alert` (`auto_warning = false`) là tác động ở **cấp độ Trạm** (ngừng phát cảnh báo của trạm đó cho toàn hệ thống và ngừng còi tự động tại trạm).
- Tắt thông báo đẩy trên App chỉ `unsubscribeFromTopic` cho **riêng điện thoại đó**, các máy khác vẫn nhận cảnh báo bình thường.

### 24. Nếu mở rộng hệ thống từ 1 trạm thật lên 100 trạm thì kiến trúc hiện tại có phải đập đi viết lại không?
- Không cần viết lại kiến trúc: MQTT đã phân hoạch topic riêng theo từng `device_id` (`adht/weather/<id>/...`), WebSocket tách room `station:<id>`, SQLite & Supabase đều khóa theo `device_id` + `deployment_id`, và cơ chế Live Lease đảm bảo 100 trạm ở chế độ chờ chỉ tốn 100 bản tin `v2`/phút (~1.6 tin/giây) cho tới khi có người thực sự bấm vào xem một trạm cụ thể.

---

## Phần 5 — Giới hạn hiện tại & Checklist trước giờ Bảo vệ

### Giới hạn & Hướng phát triển (chủ động nêu khi được hỏi)
1. **Backlog ESP32 lưu trong RAM (`12` phút):** Nếu mất mạng kèm mất nguồn thì phần chưa gửi trong RAM sẽ mất $\rightarrow$ hướng nâng cấp là lưu ring-buffer lên LittleFS hoặc thẻ nhớ SD.
2. **Hệ số gió `2.5`:** Là hệ số khí động học chuẩn ban đầu cho 3 gáo bán cầu (`D = 165 mm`); để đạt độ chính xác khí tượng cao hơn cần hiệu chỉnh tuyến tính $v = a \cdot f + b$ đối chiếu với máy đo gió chuẩn.

### Checklist 10 phút trước khi vào phòng bảo vệ
- [ ] Gọi `/api/health/ready` hoặc mở App trước 5–10 phút để đánh thức container Render khỏi trạng thái sleep/cold-start.
- [ ] Kiểm tra dây `GPIO 15` (cảm biến mưa) cắm chắc chắn, gầu đong đặt phẳng không rung lắc.
- [ ] **Không** chạy `simulate_nodes.py` cho `adht_weather_01` (chỉ chạy cho trạm 2–3 nếu demo đa trạm) để không làm lệch `boot_counter`.
- [ ] Chuẩn bị luồng demo 3 phút: Xem Live 5s trên Dashboard $\rightarrow$ Đổi qua lại trạm thật & trạm ảo $\rightarrow$ Bấm `Toggle LED` / `Buzzer` xem tiến trình thực thi $\rightarrow$ Hạ ngưỡng `temp_max` để nhận thông báo đẩy FCM trực tiếp trên điện thoại.
