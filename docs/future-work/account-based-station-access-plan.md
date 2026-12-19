# Future Work — Đăng nhập và phân quyền theo trạm

**Kế hoạch cho giai đoạn sau.** Bắt đầu thử nghiệm khi có nhu cầu giao trạm cho khách hàng.

Mốc tham chiếu là `master` tại `cf8de1e`.

## 1. Mục tiêu và quy tắc đã chốt

Một APK Android dùng chung cho mọi khách hàng và Quản trị hệ thống. Khi mô hình mới được nghiệm thu, có thể build APK mà không truyền `API_AUTH_TOKEN`. Người dùng cài app rồi đăng nhập bằng tài khoản được cấp. App tự lấy token phiên để gọi backend NestJS và kết nối WebSocket.

| Quy tắc | Hành vi |
| --- | --- |
| Cấp tài khoản | Mỗi khách hàng có đúng một tài khoản do Quản trị hệ thống cấp. App có màn hình đăng nhập. Đăng ký từ client bị chặn ở dịch vụ xác thực. |
| Gán trạm | Một tài khoản Khách hàng có thể có nhiều trạm. Mỗi trạm được gán cho tối đa một tài khoản Khách hàng tại một thời điểm. Trạm mới có thể chờ gán. |
| Khách hàng | Toàn quyền vận hành trạm được giao, gồm xem số đo, lịch sử, trạng thái và cảnh báo, điều khiển còi và LED, reset lượng mưa, khởi động lại, chỉnh ngưỡng và bật hoặc tắt cảnh báo tự động. |
| Quản trị hệ thống | Toàn quyền trên mọi trạm, kể cả trạm đã giao. Quản trị thêm trạm, cấp hoặc khóa tài khoản, gán và chuyển giao trạm. |
| Nhận cảnh báo | Quyền nhận cảnh báo đi theo quyền truy cập trạm. Công tắc nhận push áp dụng riêng cho từng điện thoại. Công tắc cảnh báo tự động thuộc cấu hình trạm. |

Ví dụ, khách A quản lý Trạm 01 và 02, khách B quản lý Trạm 03. A có thể chỉnh ngưỡng của Trạm 01 và 02. B có thể chỉnh ngưỡng của Trạm 03. Quản trị có quyền trên cả ba trạm.

**Kiến trúc dự kiến.** App xác thực danh tính qua Firebase Authentication. Một backend NestJS đọc quyền trong PostgreSQL, phục vụ REST và WebSocket, điều phối lệnh qua MQTT và gửi cảnh báo qua FCM. ESP32 gửi dữ liệu bằng `device_id`. Việc chuyển giao quyền là thao tác trên backend.

## 2. Bước thử nhỏ có thể làm độc lập

1. Dùng backend và dữ liệu thử nghiệm. Tạo thủ công một tài khoản Quản trị hệ thống, hai tài khoản Khách hàng và hai trạm thử.
2. Gán một trạm cho mỗi tài khoản Khách hàng. Chạy thử luồng đăng nhập và áp dụng cùng một quy tắc quyền cho danh sách trạm, API số đo, lệnh và cấu hình. Kiểm thử khách A gửi yêu cầu tới trạm của B và ngược lại.
3. Xác nhận tài khoản Quản trị truy cập được cả hai trạm và tài khoản đã khóa bị từ chối dù token phiên còn hạn. Dùng broker thử hoặc kiểm tra điểm phát MQTT để xác nhận yêu cầu bị từ chối không tạo lệnh.
4. Dùng kết quả để quyết định có làm tiếp giao diện quản trị, WebSocket, FCM và chuyển đổi APK hay không. Trước khi cấp APK có WebSocket hoặc push cho khách hàng thật, nghiệm thu phân quyền trên cả hai luồng.

Bước thử chỉ cần bảng tài khoản, chủ trạm và lớp kiểm quyền REST. Có thể kiểm tra bằng client HTTP thử nghiệm trước khi tích hợp màn hình đăng nhập Flutter.

## 3. Tài khoản và dữ liệu phân quyền

- **Xác thực.** Đề xuất Firebase Authentication với email và mật khẩu vì dự án đã dùng Firebase. Trên project thử, xác nhận có thể chặn người dùng tự tạo tài khoản qua API xác thực. Khởi tạo tài khoản quản trị đầu tiên bằng công cụ nội bộ. Quản trị cấp tài khoản Khách hàng và khách đặt mật khẩu qua luồng khôi phục. Backend chỉ cấp quyền khi UID có hồ sơ hoạt động trong cơ sở dữ liệu. [Quản lý tài khoản Firebase](https://firebase.google.com/docs/auth/admin/manage-users) · [Tắt thao tác tự tạo tài khoản](https://firebase.google.com/docs/auth/users)
- **Hồ sơ tài khoản.** Lưu Firebase UID duy nhất, vai trò và trạng thái hoạt động trong PostgreSQL. Tài khoản Khách hàng đại diện trực tiếp cho khách. NestJS đọc quyền hiện hành từ PostgreSQL nên đổi quyền hoặc khóa tài khoản có hiệu lực với cả token đã được phát hành.
- **Chủ trạm.** Thêm `owner_account_id` vào bảng `devices`, tham chiếu hồ sơ Khách hàng. Lưu thời điểm gán để có thể áp dụng giới hạn lịch sử lúc bàn giao. Ghi người thao tác, trạm, chủ cũ, chủ mới và thời điểm cho mỗi lần gán hoặc chuyển giao.
- **Quản trị.** Bước thử dùng công cụ nội bộ để cấp và khóa tài khoản, gán trạm. Khi cần thao tác thường xuyên, bổ sung màn hình quản trị tối thiểu trong cùng APK. API kiểm quyền Quản trị hệ thống trên từng thao tác. Nếu tạo danh tính thành công nhưng chưa ghi được hồ sơ ứng dụng, tài khoản vẫn bị từ chối và thao tác cấp có thể thử lại an toàn.

## 4. REST, WebSocket, ESP32 và tác vụ nội bộ

App gửi Firebase ID token dưới dạng Bearer. Backend xác minh token để nhận diện tài khoản và áp dụng một quy tắc quyền chung. Quản trị đang hoạt động có quyền trên mọi trạm. Khách hàng đang hoạt động có quyền khi hồ sơ của họ trùng với tài khoản được gán cho trạm. Tài khoản hợp lệ chưa được giao trạm nhận danh sách rỗng. [Xác minh Firebase ID token](https://firebase.google.com/docs/auth/admin/verify-id-tokens)

| Đầu mối | Việc cần làm |
| --- | --- |
| Danh sách và chi tiết trạm | Lọc `GET /devices` theo tài khoản. Kiểm quyền khi xem chi tiết, trạng thái và kết quả thao tác của từng trạm. Chỉ Quản trị được thêm hoặc gán trạm. [API thiết bị](../../adht-weather-backend/src/modules/devices/devices.controller.ts) |
| Số đo và lịch sử | Bắt buộc `device_id` cho số đo mới nhất và lịch sử. Gắn phạm vi trạm được phép vào truy vấn. Hiện tại, thiếu `device_id` ở luồng latest có thể truy vấn bản ghi mới nhất toàn hệ thống. [Truy vấn latest](../../adht-weather-backend/src/modules/database/supabase.service.ts#L470) |
| Lệnh và cấu hình | Kiểm quyền khi nhận yêu cầu và khi gửi lại thao tác đang chờ qua MQTT. Ghi UID vào bản ghi thao tác. Giữ cơ chế ACK và mã thao tác của P06 để theo dõi kết quả và tránh tạo thêm lệnh khi thử lại. [Luồng xử lý lệnh P06](../../adht-weather-backend/src/modules/devices/devices.service.ts#L62) |
| WebSocket | Xác thực token lúc kết nối, kiểm quyền khi vào room trạm và gia hạn live lease. Khi tài khoản bị khóa hoặc quyền trạm đổi, chủ động đưa socket liên quan ra khỏi room và giải phóng lease. Khi kết nối lại hoặc token hết hạn, app lấy token hiện hành và xin vào room lại. [WebSocket Gateway](../../adht-weather-backend/src/modules/websocket/telemetry.gateway.ts) |
| Máy và giám sát | Kiểm kê bên đang dùng mã chung. Nếu EMQX gọi `POST /api/telemetry`, cấp thông tin xác thực riêng cho webhook. Tách quyền cho readiness và metrics khỏi phiên người dùng. MQTT của ESP32 giữ định danh `device_id`. [Webhook telemetry](../../adht-weather-backend/src/modules/telemetry/telemetry.controller.ts) · [Health](../../adht-weather-backend/src/modules/health/health.controller.ts) |

Khi API thiếu xác thực hoặc token hết hạn, trả `401`. Khi khách hàng gọi thao tác quản trị, trả `403`. Với API theo trạm, thống nhất phản hồi cho trạm không tồn tại và trạm ngoài quyền. Nếu dịch vụ kiểm quyền gặp lỗi, từ chối truy cập và trả lỗi phù hợp để app thông báo.

## 5. Android, cache và push

- **Đăng nhập và phiên.** Màn hình đăng nhập dùng tài khoản đã cấp. Dio và Socket.IO dùng cùng phiên. Làm mới token khi hết hạn. Với lệnh hoặc cấu hình đã gửi mà kết quả chưa rõ, tra trạng thái theo mã thao tác P06 trước khi gửi lại.
- **Chọn trạm và cache.** Backend trả danh sách được phép xem. `200 []` hiển thị **Chưa được giao trạm nào**. App hiện có thể lấy cache hoặc danh sách mặc định sau phản hồi rỗng, nên cần sửa đường dẫn này. Gắn cache với UID và mã trạm. Khi đổi tài khoản, đóng socket cũ, bỏ phản hồi còn chờ và xóa trạng thái hiển thị của phiên cũ. Khi mở lại app, xác nhận quyền trước khi hiển thị cache trạm riêng. [Danh sách trạm hiện tại](../../adht-weather-app/lib/providers/station_catalogue_provider.dart#L11)
- **Phân phối cảnh báo.** Thay luồng gửi vào topic chung bằng gửi trực tiếp tới các bản cài đã đăng ký. Backend định danh bản cài theo phiên đăng nhập và chọn thiết bị của chủ trạm hoặc Quản trị có bật push tại thời điểm gửi. Cập nhật đăng ký khi đổi mã nhận FCM, đăng xuất hoặc đổi tài khoản. Gỡ đăng ký không còn hợp lệ. [Đăng ký topic hiện tại](../../adht-weather-app/lib/data/network/firebase_push_notification_service.dart#L55) · [Gửi FCM tới bản cài cụ thể](https://firebase.google.com/docs/cloud-messaging/send/admin-sdk)
- **Màn hình khóa và thông báo cũ.** Với trạm riêng, đề xuất nội dung push trên màn hình khóa là **Có cảnh báo mới**. Khi chạm, app kiểm quyền rồi mở Dashboard của trạm. Điện thoại đang offline có thể còn giữ dữ liệu đã tải hoặc nhận push đã được FCM xếp hàng. Nội dung ngắn trên màn hình khóa giới hạn phần có thể lộ khi quyền đã đổi. Lịch sử cảnh báo và tải bù áp dụng cùng phạm vi trạm khi làm phần mở rộng. [Kế hoạch lịch sử cảnh báo](../android-alert-inbox-implementation-plan.md)

## 6. Bàn giao trạm và thu hồi quyền

1. Quản trị chuyển chủ trạm trên backend. Cập nhật chủ và thời điểm bàn giao cùng bản ghi kiểm tra trong một giao dịch.
2. Chủ cũ bị chặn ở API, bị đưa khỏi room và ngừng nhận push mới của trạm. App làm mới danh sách khi nhận thông báo đổi quyền hoặc quay lại foreground.
3. Dừng phát các lệnh còn chờ của chủ cũ và đối soát cấu hình mong muốn với cấu hình trạm đã báo về. Lệnh đã tới ESP32 vẫn có thể hoàn tất. Quản trị xem được kết quả để xử lý khi cần.
4. **Quy tắc lịch sử đề xuất.** Chủ mới thấy số đo và cảnh báo từ mốc bàn giao. Quản trị vẫn thấy toàn bộ. Giữ cấu hình thực tế đang chạy khi đổi chủ. Chốt quy tắc này trước khi triển khai truy vấn lịch sử theo thời điểm, gồm dữ liệu thô và dữ liệu tổng hợp.

Khi khóa tài khoản, áp dụng thu hồi trên mọi trạm và mọi phiên liên quan. Khi thu hồi quyền trên một trạm, các quyền trên trạm khác vẫn dựa vào chủ hiện hành của từng trạm.

## 7. Triển khai và quay lui

| Bước | Điều kiện để chuyển tiếp |
| --- | --- |
| 1. Kiểm kê và thử nhỏ | Xác định nơi dùng `API_AUTH_TOKEN`, webhook và công cụ giám sát. Hai tài khoản thử bị chặn truy cập chéo qua REST. |
| 2. Tích hợp app và WebSocket | APK local đăng nhập được mà không truyền `API_AUTH_TOKEN`. Kiểm thử đổi tài khoản, token hết hạn và thu hồi quyền khi socket còn mở. |
| 3. Chuyển push | Hai điện thoại nhận cảnh báo đúng phạm vi khi app đang mở, ở nền và đã đóng. Dừng gửi nội dung trạm riêng vào topic chung trước khi cấp app cho khách hàng thật. |
| 4. Chuyển đổi production | Chuẩn bị tài khoản và đối chiếu gán trạm. Xác nhận webhook và giám sát đã có quyền riêng. Chuyển APK sang đăng nhập, thu hồi mã dùng chung, kiểm tra mã cũ bị từ chối qua cả REST và WebSocket. |
| 5. Theo dõi và quay lui | Kiểm tra số đo tiếp tục vào database, lệnh tới đúng trạm, FCM gửi đúng người nhận. Nếu phải quay lui sau khi đã giao app, dùng bản backend có phân quyền hoặc tạm khóa truy cập khách hàng trong lúc khôi phục. |

Khi phát hành APK, dùng chữ ký Android theo cấu hình phát hành của dự án. Phân quyền backend được kiểm thử trên APK local trước mốc phát hành.

## 8. Tiêu chí nghiệm thu

| Kịch bản | Kết quả cần đạt |
| --- | --- |
| Cùng một APK, hai khách hàng và một quản trị | A thấy và chỉnh cấu hình trạm của A. B làm được tương tự trên trạm của B. Quản trị thao tác được trên tất cả các trạm, kể cả trạm chưa giao. |
| Gọi chéo trạm | Đọc latest, lịch sử, trạng thái, kết quả lệnh, gửi lệnh và chỉnh cấu hình đều bị từ chối khi ngoài quyền. Yêu cầu bị từ chối không tạo bản ghi lệnh hoặc MQTT publish. Socket bị từ chối khi xin vào room ngoài quyền. |
| Tài khoản chưa được giao trạm | App hiển thị danh sách rỗng và không mở trạm từ cache hay dựa vào mã mặc định. |
| Chuyển trạm khi khách cũ đang xem | Sau khi xác nhận chuyển giao, API từ chối khách cũ, socket rời room, push mới đi đúng người nhận và khách mới dùng được trạm. Thao tác đang chờ của chủ cũ được xử lý theo quy tắc bàn giao. |
| Khóa tài khoản và đổi tài khoản | Token vẫn còn hạn của tài khoản đã khóa bị từ chối. Trên cùng điện thoại, dữ liệu của A không xuất hiện khi đăng nhập B. Chạm thông báo cũ không mở trạm ngoài quyền. |
| Cảnh báo thật | Cảnh báo do backend tạo tới đúng điện thoại đã bật push, kể cả khi app ở nền. Thiết bị của khách khác không nhận cảnh báo trạm đó. |
| Thu hồi mã chung | APK mới dùng token nhận khi đăng nhập. Mã cũ bị từ chối. ESP32 vẫn gửi số đo, backend vẫn ghi dữ liệu, công cụ giám sát vẫn đọc được bằng quyền riêng. |

Mốc hoàn thành của Future Work này là APK local dùng được với cả hai vai trò mà không nhúng mã BE dùng chung. Mốc bàn giao cho khách hàng đạt sau khi kiểm thử truy cập chéo, chuyển giao trạm, thu hồi quyền và cảnh báo trên điện thoại thật.
