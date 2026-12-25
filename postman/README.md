# ADHT Weather Station — Kiểm tra API bằng Postman

Bộ collection dùng để kiểm tra REST API của ADHT Weather Station: đọc số đo, tra cứu lịch sử, xem trạng thái trạm, gửi lệnh và cập nhật ngưỡng cảnh báo. Các request sử dụng biến môi trường để có thể chuyển giữa backend triển khai và backend chạy cục bộ.

## Các tệp trong thư mục

| Tệp | Nội dung |
| --- | --- |
| [ADHT_Read_Only.postman_collection.json](ADHT_Read_Only.postman_collection.json) | 12 request GET để đọc dữ liệu, kiểm tra trạng thái dịch vụ và một số phản hồi lỗi. |
| [ADHT_Manual_Operations.postman_collection.json](ADHT_Manual_Operations.postman_collection.json) | Quy trình thao tác thủ công: đọc cấu hình, thử còi, cập nhật ngưỡng mưa và tra kết quả thực thi. |
| [ADHT_Example.postman_environment.json](ADHT_Example.postman_environment.json) | Môi trường mẫu chứa địa chỉ backend, mã trạm và các tham số truy vấn. Token xác thực để trống. |

## Chuẩn bị và sử dụng

Cần có Postman, địa chỉ backend truy cập được và token API được cấp. Các request đọc lịch sử cần trạm đã có dữ liệu trong hệ thống; các request điều khiển cần trạm thực đang kết nối.

1. Chọn **Import** trong Postman và nhập ba tệp JSON ở trên.
2. Chọn môi trường **ADHT - môi trường mẫu**.
3. Kiểm tra `base_url`, điền `api_token` và chọn `device_id` cần thử.
4. Mở collection **ADHT - đọc dữ liệu và kiểm tra HTTP**. Gửi lần lượt Health, Danh sách trạm, Số đo mới nhất và Lịch sử.
5. Xem mã HTTP, nội dung JSON và kết quả script kiểm tra của từng request. Có thể dùng Collection Runner cho collection đọc dữ liệu.
6. Khi cần thử còi hoặc đổi cấu hình, thực hiện từng bước trong collection **ADHT - thao tác thủ công trên trạm** theo hướng dẫn bên dưới.

### Biến môi trường

| Biến | Ý nghĩa và cách điền |
| --- | --- |
| `base_url` | URL gốc của REST API, có đuôi `/api` và không có dấu `/` cuối. Giá trị mẫu: `https://adht-weather-backend-og3f.onrender.com/api`. Khi chạy local: `http://localhost:8000/api`. |
| `api_token` | Token dùng cho `Authorization: Bearer …`. Điền giá trị được cấp trong môi trường sử dụng riêng. |
| `device_id` | Mã trạm cần truy vấn, mặc định `adht_weather_01`. Trạm phải tồn tại và được backend cho phép truy cập. |
| `trace_from` | Mốc bắt đầu UTC dạng ISO 8601, dùng trong request lịch sử theo khoảng thời gian. |
| `trace_to` | Mốc kết thúc UTC dạng ISO 8601; phải lớn hơn `trace_from`. |
| `expected_version` | Phiên bản cấu hình hiện tại, lấy từ `data.desired_version` của request đọc trạng thái trạm. Cần cập nhật trước khi gửi PUT cấu hình. |
| `operation_id` | Mã operation nhận từ phản hồi gửi lệnh/cấu hình, dùng để tra tiến độ thực thi. |

Hai mốc thời gian trong file môi trường là ví dụ. Hãy đổi sang khoảng có dữ liệu của trạm đang thử; truy vấn trả danh sách rỗng có thể đơn giản là không có dữ liệu trong khoảng đã chọn.

## Đọc dữ liệu và kiểm tra phản hồi

Collection `ADHT_Read_Only` gồm các nhóm request sau:

| Nhóm | Endpoint | Cách đọc kết quả |
| --- | --- | --- |
| Health | `GET /health` | HTTP 200 xác nhận tiến trình đang phục vụ; request này không cần token. |
| Readiness | `GET /health/ready` | HTTP 200 khi backend sẵn sàng; HTTP 503 khi một điều kiện MQTT hoặc database chưa đạt. Đọc các cờ trạng thái trong `data` để phân biệt nguyên nhân. |
| Danh mục trạm | `GET /devices`, `GET /devices/{id}` | Kiểm tra danh sách và thông tin trạm được phép truy cập. |
| Trạng thái trạm | `GET /devices/{id}/state` | Xem cấu hình mong muốn, cấu hình đã được trạm xác nhận và các operation gần nhất. |
| Số đo hiện tại | `GET /weather/latest?device_id=…` | Kiểm tra mã trạm, giá trị và mốc thời gian của bản ghi mới nhất. |
| Lịch sử | `GET /weather/history?device_id=…&range=…` | Có request mẫu cho `1h`, `7d` và khoảng thời gian UTC cụ thể. |
| Số liệu vận hành | `GET /health/metrics` | Xem bộ đếm xử lý bản tin, hàng đợi và lỗi vận hành. |
| Thiếu xác thực | `GET /devices` không có token | Script kỳ vọng HTTP 401. Request này chủ động ghi đè xác thực kế thừa của collection. |
| Tham số không hợp lệ | Lịch sử với `range=2d` | Script kỳ vọng HTTP 400 vì `2d` không thuộc các giá trị hỗ trợ. |

Backend bọc phản hồi thành công theo dạng `{statusCode, data, timestamp}`. Sau khi đọc JSON phản hồi, dữ liệu nghiệp vụ nằm trong `data`; danh sách điểm lịch sử nằm trong `data.data`, kèm `data.points_count`.

Request lịch sử theo khoảng thời gian dùng `range=1h` để lấy bucket một phút, kết hợp `from={{trace_from}}` và `to={{trace_to}}`. Mốc `recorded_at` trên mỗi điểm là nhãn bucket do backend tạo; nó có thể khác thời điểm nhận bản tin hoặc cuối cửa sổ gom mẫu của firmware.

Script Readiness chấp nhận cả 200 và 503 để kiểm tra phản hồi thuộc hợp đồng API. **Script này đạt khi nhận 503 không có nghĩa dịch vụ đã sẵn sàng.** Các script còn lại kiểm tra mã HTTP kỳ vọng; các request thành công có kiểm tra việc đọc được JSON. Chúng không đánh giá độ chính xác cảm biến hoặc thay thế kiểm thử toàn bộ hệ thống.

## Gửi lệnh và cập nhật cấu hình

Collection `ADHT_Manual_Operations` có request tác động tới thiết bị. Gửi từng request khi chủ động thử trạm; không chạy toàn bộ collection bằng Runner.

### Đọc trạng thái trước khi thay đổi

Gửi **01 Lấy trạng thái trước khi đổi cấu hình**. Ghi lại cấu hình hiện tại và lấy `data.desired_version` điền vào biến `expected_version`. Khi PUT cấu hình, biến này được chèn dưới dạng số JSON, không có dấu ngoặc kép.

### Thử lệnh còi

Gửi **02 Kêu còi 500 ms - gửi thủ công** khi trạm đang online. Body dùng lệnh `buzzer`, tham số `"500"` và thời hạn 60 giây. Request có thể làm còi trên trạm kêu.

HTTP 201 xác nhận operation đã được tạo. Lấy `data.operation_id` từ phản hồi để kiểm tra kết quả thiết bị ở bước tiếp theo.

### Thay đổi ngưỡng mưa

Gửi **03 Đặt rain_max - gửi thủ công** sau khi cập nhật `expected_version`. Giá trị mẫu là `rain_max = 30` mm/h; có thể sửa body để thử ngưỡng khác trong miền được API hỗ trợ.

Nếu API trả 409 do phiên bản đã thay đổi, đọc trạng thái lại trước khi gửi tiếp. Sau khi thử, có thể gửi một thay đổi mới để khôi phục cấu hình đã ghi lại ban đầu.

### Xác nhận kết quả thực thi

Điền `operation_id` từ phản hồi POST/PUT, rồi gửi **04 Tra kết quả operation**. Trạng thái nằm trong `data.status`:

- `applied`: trạm đã xác nhận áp dụng thao tác.
- `failed` hoặc `expired`: xem `error_code`, `error_message` và thời hạn của operation nếu có.
- Các trạng thái trung gian cần được theo dõi tiếp; HTTP 200/201 hoặc xác nhận của broker chưa đủ để kết luận thiết bị đã thực thi.

Các request tạo operation mặc định dùng `{{$guid}}` để sinh `request_id` mới. Khi thử gửi lại cùng một thao tác, thay bằng một chuỗi cố định và giữ nguyên body cho các lần gửi lại; dùng một mã khác cho thao tác mới.

## Phạm vi và lưu ý cấu hình

Các collection trong thư mục này kiểm tra HTTP REST. Luồng trực tiếp của ứng dụng sử dụng Socket.IO tại path `/ws/telemetry`, với các sự kiện như `subscribe_station`, `telemetry` và `renew_live_lease`; luồng này cần client Socket.IO riêng.

Khi gặp 401, kiểm tra token và môi trường đang chọn; với 403, kiểm tra mã trạm được backend cho phép; với 400, kiểm tra kiểu dữ liệu, khoảng thời gian và miền giá trị. HTTP 503 cần được đối chiếu với trạng thái dịch vụ và log backend, không xử lý bằng cách chỉ đổi kỳ vọng thành công trong script.

Môi trường mẫu không chứa token thật. Không đưa giá trị xác thực đã điền vào các bản export dùng để chia sẻ hoặc đưa lên Git.
