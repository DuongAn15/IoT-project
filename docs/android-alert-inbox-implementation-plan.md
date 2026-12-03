# Kế hoạch mở rộng cảnh báo Android: Tab Thông báo và đồng bộ khi có mạng

**Trạng thái:** Đề xuất cho giai đoạn sau PR #24.

**Kế hoạch nền:** [Cảnh báo đẩy trên app Android](android-push-alerts-implementation-plan.md).

## 1. Yêu cầu

Người dùng có một tab **Thông báo** để xem lại cảnh báo thời tiết của các trạm mà app được phép xem. Lịch sử vẫn còn khi đóng rồi mở lại app. Nếu điện thoại mất mạng, app hiển thị cảnh báo đã tải. Khi kết nối lại, app tải bù các cảnh báo backend đã ghi nhận trong thời gian điện thoại offline.

Nút chuông trên Dashboard mở tab Thông báo. Toast của PR #24 vẫn báo tin mới khi app đang mở. Khi app ở nền, Android hiển thị push theo quyền và cài đặt hệ thống. Lịch sử trên tab lấy từ backend, nên việc Android chặn push hoặc Firebase gộp tin chờ không làm mất các sự kiện đã được backend lưu. Công tắc nhận push điều khiển thông báo trên điện thoại. **Cảnh báo tự động** tiếp tục điều khiển việc trạm sinh cảnh báo theo chính sách hiện có.

| Tình huống | App hiển thị |
| --- | --- |
| Đang mở app và có cảnh báo mới | Toast theo luồng hiện tại. Chuông cập nhật khi có tin chưa đọc. Tab có một mục cho mỗi cảnh báo. |
| Đang ở nền hoặc đã đóng app | Android có thể hiện push. Chạm push vẫn mở trạm theo luồng hiện tại. Cảnh báo xuất hiện trong tab sau khi app đồng bộ, kể cả khi người dùng không chạm push. |
| Mất mạng | Hiển thị danh sách trong SQLite và thời điểm đồng bộ gần nhất. Nếu chưa có cache, báo chưa tải được lịch sử. |
| Có mạng trở lại | Tải bù các trang chưa đồng bộ. Tin tải bù chỉ thêm vào danh sách và số chưa đọc. |
| Đóng rồi mở lại app | Giữ lịch sử đã tải và trạng thái đã đọc trên thiết bị. App đồng bộ tiếp từ mốc đã lưu. |

Bản đầu dùng cửa sổ lịch sử **30 ngày** theo thời gian backend ghi nhận. Đây là mức đề xuất để giới hạn dung lượng. Trạng thái đã đọc lưu riêng trên từng điện thoại. Cảnh báo trước ngày triển khai không được dựng lại từ số đo cũ. Phạm vi giai đoạn này là Android và các cảnh báo thực sự được backend ghi nhận. Việc trạm hoặc backend mất dữ liệu đầu vào được xử lý theo luồng telemetry hiện có.

## 2. Backend và API

### Lưu sự kiện cảnh báo

- Thêm bảng Supabase `alert_events` để lưu mỗi lần logic cảnh báo P07/P08 quyết định phát một cảnh báo. Tiếp tục dùng `alert_deliveries` cho trạng thái cảnh báo, chống trùng và cooldown. Bảng hiện tại giữ trạng thái theo trạm và loại cảnh báo nên không thể dựng lại toàn bộ lịch sử từ đó.
- Mỗi sự kiện có `alert_id` duy nhất, số thứ tự đồng bộ, `device_id`, `alert_type`, tiêu đề, nội dung, giá trị và ngưỡng nếu có, thời điểm quan sát nếu có và thời điểm ghi nhận ở UTC. Tin FCM gửi thử không ghi vào lịch sử cảnh báo.
- Ghi bản ghi lịch sử cùng giao dịch với quyết định phát cảnh báo đã qua chống trùng. Áp dụng cho cảnh báo số ở cả live/v2 và luồng lỗi cảm biến. Nếu giao dịch ghi thất bại, giữ khả năng xử lý lại theo luồng ingest hiện có và ghi metric lỗi. Gửi FCM sau khi commit, đính kèm `data.alert_id` để liên kết với lịch sử. Bản ghi đã lưu vẫn tồn tại nếu FCM gửi lỗi.
- Dùng cùng một `alert_id` khi thử gửi lại. Đề xuất dùng chính hàng lịch sử để lưu trạng thái gửi và số lần thử, với retry có giới hạn ngay trong backend hiện tại. Khi backend khởi động lại, xử lý tiếp các lần gửi còn chờ trong khoảng thời gian push còn hữu ích. Giữ lỗi gửi quá hạn để theo dõi. Nếu FCM đã nhận nhưng backend bị dừng trước khi lưu kết quả, lần thử lại có thể phát push lần nữa. App gộp mục lịch sử theo `alert_id`.
- Giữ các RPC hiện tại tương thích với backend cũ, bổ sung RPC ghi lịch sử theo migration mới. Chỉ backend ghi và đọc bảng. Dọn bản ghi hết thời hạn bằng tác vụ định kỳ và theo dõi số lỗi lưu, số lỗi gửi FCM và số lần thử lại.

### API đọc lịch sử

Đề xuất `GET /api/alerts/history`, qua Backend Gateway và cùng cơ chế xác thực, giới hạn trạm như API thời tiết. App dùng API này cho tất cả trạm, sau đó lọc trên màn hình theo trạm nếu cần. Hỗ trợ ba thao tác:

| Thao tác | Kết quả |
| --- | --- |
| Mở tab lần đầu | Tải trang mới nhất, đề xuất 50 mục. Trả mốc đồng bộ và mốc tải trang cũ từ cùng ảnh chụp dữ liệu. |
| Đồng bộ tiếp với `after` | Trả các mục mới hơn mốc đã lưu, theo thứ tự tăng dần, kèm mốc tiếp theo và dấu hiệu còn trang. |
| Xem cũ hơn với `before` | Trả trang cũ hơn theo thứ tự giảm dần, giới hạn trong cửa sổ lịch sử. |

API dùng cursor do backend phát. Số thứ tự được cấp lúc ghi sự kiện theo thứ tự commit. Có thể dùng một khóa giao dịch ngắn quanh bước cấp số và ghi hàng để tránh giao dịch ghi muộn xuất hiện phía sau cursor mà app đã đi qua. Cursor hết hạn hoặc phạm vi trạm thay đổi thì trả tín hiệu đồng bộ lại. App lấy lại trang mới, giữ trạng thái đã đọc theo ID còn hợp lệ và cho tải thêm các trang cũ. API trả mốc đầu cửa sổ lưu trữ để app dọn cache đã hết hạn sau khi đồng bộ. Thời gian thiết bị không quyết định cursor.

## 3. App Android

1. Tạo tab **Thông báo** và chuyển nút chuông Dashboard sang tab đó. Mỗi hàng hiển thị loại cảnh báo, tên trạm, nội dung, giờ xảy ra và trạng thái đã đọc. Hiển thị giờ theo múi giờ điện thoại. Chạm hàng mở đúng trạm hợp lệ, hoặc Dashboard khi trạm chưa có trong danh sách. Thay thao tác “Xóa hết” của danh sách tạm bằng “Đánh dấu tất cả đã đọc”.
2. Thêm bảng cache trong SQLite hiện có, khóa theo `alert_id`, cùng mốc đồng bộ và trạng thái đã đọc cục bộ. Migration cần giữ dữ liệu thời tiết hiện có. Lưu trang nhận được và cursor trong cùng giao dịch SQLite. Nếu kết nối đứt giữa chừng, app tiếp tục từ trang cuối đã lưu thành công.
3. Đọc cache trước, rồi đồng bộ khi mở tab, kéo để làm mới, mở lại app hoặc thiết bị kết nối lại trong lúc app đang mở. Dùng sự kiện kết nối như tín hiệu thử lại và kiểm tra bằng kết quả API. Các yêu cầu đồng bộ dùng chung một lượt đang chạy. Tin FCM có thể kích hoạt đồng bộ sớm. Cursor chỉ tiến theo API lịch sử.
4. Dùng `alert_id` để nhận ra cùng một cảnh báo khi push đến trước, API đến trước hoặc người dùng mở từ khay Android. Nếu người dùng đã chạm tin trước khi tải được trang chứa tin đó, lưu dấu đã đọc theo ID rồi áp dụng khi trang về. Payload cũ thiếu `alert_id` vẫn mở được trạm theo PR #24. Các lần tải bù không phát lại toast hoặc thông báo hệ thống.
5. Làm rõ ba trạng thái trên tab: chưa có cảnh báo, đang xem cache vì mất mạng, và tải thất bại có thể thử lại. Với dữ liệu quá hạn, hiển thị giới hạn lưu lịch sử. Điều hướng và trạng thái đã đọc dùng chung cho tin vừa đến và tin tải bù.

## 4. Thứ tự triển khai và kiểm thử

| Chặng | Công việc | Điều kiện nghiệm thu |
| --- | --- | --- |
| 1. Backend | Migration thêm lịch sử, nối các đường phát cảnh báo vào giao dịch lưu sự kiện, thêm API và `alert_id` vào FCM | Hai nguồn live/v2 hoặc một MQTT event phát lại chỉ tạo một mục khi chính sách chống trùng quyết định phát một lần. Giả lập FCM lỗi và restart backend, API vẫn trả đúng lịch sử đã commit. Kiểm tra phân trang, commit đồng thời, cursor hết hạn và quyền xem trạm. |
| 2. App | SQLite, đồng bộ phân trang, tab Thông báo, nút chuông và trạng thái đã đọc | Xem được cache sau khi đóng app, mở lại khi offline. Dữ liệu thời tiết cũ còn nguyên sau nâng cấp. Push và API đến theo hai thứ tự đều chỉ hiện một mục. Đứt mạng giữa hai trang rồi kết nối lại vẫn đủ dữ liệu. |
| 3. Canary | Triển khai backend trước rồi cài APK trên một điện thoại Android thử nghiệm | Tắt mạng điện thoại và để backend sinh ít nhất ba cảnh báo hợp lệ trên trạm thử. Bật mạng rồi mở tab. Tab có đủ ba mục trong lịch sử dù Android chỉ hiện một push hoặc không hiện push. Kiểm tra khi quyền Android bị từ chối, khi app bị đóng mở lại và khi chạm vào một cảnh báo. |

Khi cần rollback, có thể quay lại app hoặc backend phiên bản trước và giữ schema lịch sử. Nếu rollback backend tạo khoảng trống ghi nhận, đánh dấu khoảng thời gian đó trong vận hành. Tiêu chí chốt là tab tải lại đầy đủ những sự kiện backend đã lưu, còn trong thời hạn và thuộc danh sách trạm được phép xem.

[Thời hạn gửi FCM](https://firebase.google.com/docs/cloud-messaging/customize-messages/setting-message-lifespan) · [Cách FCM gộp các tin chờ gửi](https://firebase.google.com/docs/cloud-messaging/customize-messages/collapsible-message-types)
