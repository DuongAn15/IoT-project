# Kế hoạch cảnh báo đẩy trên app Android

**Trạng thái:** Đã triển khai mã trên nhánh `feat-app/push-alerts` (02/12/2026); còn chờ kiểm thử thủ công trên điện thoại/emulator (mục 4.D bước 2–4). Khảo sát ban đầu ngày 29/11/2026. Xem **mục 6** cho các quyết định đã chốt và điểm khác so với đề xuất.

**Phạm vi:** Android của `adht-weather-app`; giữ backend một instance và topic FCM chung hiện có. iOS (cần Apple Developer trả phí + máy Mac — **đã quyết định bỏ**), Web, lịch sử cảnh báo bền vững và phân quyền theo người dùng nằm ngoài đợt này.

## 1. Cơ sở khảo sát

- Backend dùng Firebase project `adth-weather-firebase`, gửi `notification` (title/body) tới topic `adht_weather_alerts`. Cảnh báo thật có thêm các chuỗi `device_id`, `alert_type`, `value`, `threshold`; thông báo thử có thể không có `data`. Lệnh gửi FCM thành công chỉ xác nhận Firebase nhận lệnh, không chứng minh điện thoại đã nhận.
- Truy vấn chỉ đọc Firebase project cho thấy **chưa có Android app nào được đăng ký**. App hiện dùng `applicationId = com.example.weather_monitoring` trong `android/app/build.gradle.kts`. Chưa có `google-services.json`/`firebase_options.dart`, `firebase_core`/`firebase_messaging`, logic xin quyền, đăng ký topic hoặc UI hiển thị thông báo.
- Backend đã có `POST /api/notifications/register-token` để server gọi `subscribeToTopic`, nhưng app không sử dụng. Cấu hình `API_AUTH_TOKEN` của backend không cần cho phương án đăng ký topic trực tiếp từ app. Không đưa service account/khóa riêng backend vào APK.
- `Auto Alert` trong Settings sửa `auto_warning` của **trạm**, không phải lựa chọn nhận thông báo của **điện thoại**. Hai điều khiển phải có nhãn và trạng thái riêng.
- Toolchain hiện tại: Flutter 3.50.1, Gradle 9.5.0, Android Gradle Plugin 9.3.1, Kotlin Gradle Plugin 2.4.20; APK debug đã build và 50 test Flutter qua. Có emulator Android nhưng chưa chạy; chưa có thiết bị Android kết nối. Các thay đổi Gradle đang ở working tree, chưa commit.

## 2. Phương án chọn và hợp đồng

**Chọn đăng ký topic từ app** bằng `FirebaseMessaging.instance.subscribeToTopic('adht_weather_alerts')`. Với một topic chung và chưa có tài khoản người dùng, phương án này ít bước hơn gửi token tới backend và không phải phụ thuộc API auth để nhận FCM. Gọi lại lúc khởi động sau khi người dùng đã đồng ý nhận cảnh báo, và khi token/installation ID thay đổi; `unsubscribeFromTopic` khi người dùng tắt. Giữ endpoint `register-token` để tương thích, chưa dùng trong luồng Android này. Nếu sau này cần cảnh báo theo tài khoản hoặc từng trạm thì thiết kế audience/ủy quyền riêng; topic chung hiện nay phát cho mọi thiết bị đã đăng ký, bất kể trạm đang chọn trong app.

Payload app chấp nhận:

| Trường | Xử lý |
| --- | --- |
| `notification.title`, `notification.body` | Nội dung hiển thị; dùng chuỗi dự phòng an toàn khi thiếu. |
| `data.device_id` | Nếu có và thuộc catalogue trạm được phép xem, dùng để mở đúng trạm; nếu thiếu/không hợp lệ, mở Dashboard hiện tại. |
| `data.station_name` | Tên trong danh sách trạm của backend. App ưu tiên tên hiện có trong catalogue của Dashboard. |
| `data.alert_type` | Chỉ dùng chọn biểu tượng/màu hoặc nội dung giải thích; giá trị lạ dùng kiểu cảnh báo chung. |
| `data.value`, `data.threshold` | Chỉ là dữ liệu phụ; không dùng để điều khiển thiết bị hoặc tự kết luận cảnh báo còn hoạt động. |
| `messageId` | Dùng tránh xử lý lặp một lần mở thông báo; không gộp hai cảnh báo khác nhau chỉ vì giống nội dung. |

Không yêu cầu thay đổi backend cho luồng nhận cơ bản. Android channel mặc định của app sẽ được dùng khi backend không chỉ định `channelId`. Nếu canary cho thấy thông báo thời tiết quan trọng bị trễ trong Doze, đánh giá thêm cấu hình Android delivery priority ở backend bằng một thay đổi riêng.

## 3. Hành vi người dùng

| Trạng thái | Hiển thị mong đợi |
| --- | --- |
| App đang mở | Khi người dùng bật nhận cảnh báo và Android cho phép, `onMessage` hiện toast nổi và cập nhật danh sách ở chuông Dashboard. Toast ẩn khi chạm, vuốt hoặc sau 8 giây. Mỗi thao tác đóng chỉ áp dụng cho toast tương ứng. |
| App ở nền hoặc đóng bình thường | Android hiển thị notification trong khay thông báo/lock screen nếu quyền và channel cho phép. Không tự tạo thông báo thứ hai từ background handler. |
| Chạm notification | `getInitialMessage` hoặc `onMessageOpenedApp` đưa người dùng về Dashboard, chọn trạm theo `device_id` hợp lệ rồi refresh dữ liệu. Nếu app/catalogue chưa sẵn sàng, giữ yêu cầu điều hướng đến khi khởi tạo xong. |
| Android từ chối quyền hoặc tắt channel | App dừng hiển thị toast và đồng bộ hủy đăng ký topic. Settings cho mở cài đặt Android. Khi quay lại app, nếu quyền được cấp lại và lựa chọn vẫn bật, app đăng ký lại. |
| Người dùng tắt nhận push | App ẩn toast ngay. Settings báo đang chờ hủy đăng ký và cho thử lại khi lỗi. Trạng thái đã tắt chỉ hiện sau khi FCM xác nhận hủy đăng ký. |

Chuông Dashboard mở danh sách tối đa 20 cảnh báo vừa nhận trong phiên từ mọi trạm. Người dùng có thể xem nội dung và mở trạm tương ứng. Lịch sử bền vững và đồng bộ sau mất mạng thuộc phần mở rộng tiếp theo. Android quản lý thông báo ở màn hình khóa và cho người dùng tùy chỉnh âm thanh, rung hoặc heads-up.

## 4. Các bước thực hiện

### A. Đăng ký Firebase Android và khóa định danh app

1. Chốt `applicationId` trước khi đăng ký Firebase: giữ `com.example.weather_monitoring` nếu cần cập nhật đè lên APK đã cài, hoặc chọn ID sản phẩm ổn định nếu chưa phát hành; đổi ID sau này sẽ thành một app Android khác và không giữ dữ liệu cục bộ của app cũ.
2. Tạo Android app trong **chính** project `adth-weather-firebase`; dùng FlutterFire CLI cấu hình chỉ Android. Kiểm tra package name, project ID, Gradle plugin và artifact cấu hình Android được sinh. Đặt cấu hình client tải từ Firebase Console vào `adht-weather-app/android/app/google-services.json` trên máy build. Giữ cấu hình client ngoài Git và khóa service account ở backend.
3. Thêm `firebase_core`, `firebase_messaging` vào `pubspec.yaml` và commit `pubspec.lock` cùng lần cập nhật dependencies.

### B. Khởi tạo, quyền và vòng đời đăng ký

1. `lib/main.dart`: khởi tạo Firebase một lần trước `runApp`; đăng ký listener một lần ở tầng app root, độc lập với WS/live lease của Dashboard.
2. Thêm `lib/data/network/push_notification_service.dart` để quản lý permission, subscribe/unsubscribe, token refresh và stream message; `lib/providers/push_notification_provider.dart` giữ trạng thái quyền, đăng ký, toast và danh sách tin trong phiên. Không log token, service account hay payload nhạy cảm.
3. Android 13+: kiểm tra khai báo `POST_NOTIFICATIONS` trong manifest hợp nhất và xin quyền sau khi giải thích mục đích; không lặp popup khi đã từ chối. Lưu lựa chọn bật/tắt của app; kiểm tra lại quyền lúc `resumed`. Nếu đăng ký hoặc hủy đăng ký lỗi, giữ trạng thái chưa hoàn tất và hỗ trợ thử lại từ Settings hoặc khi quay về app.
4. `lib/views/screens/settings_screen.dart`: thêm mục **“Thông báo trên điện thoại”** với trạng thái quyền và bật/tắt riêng; **Cảnh báo tự động** vẫn là cấu hình riêng của từng trạm. Đăng ký topic khi lựa chọn bật và quyền đã được cấp. Hủy đăng ký khi tắt lựa chọn hoặc hệ thống chặn thông báo.

### C. Android channel và UI

1. Tạo notification channel `adht_weather_alerts` (importance cao, âm thanh/rung bình thường, không bypass Do Not Disturb) trước lúc app nhận thông báo; khai báo channel mặc định FCM trong `android/app/src/main/AndroidManifest.xml`. Dùng `MainActivity.kt`/Android resources cho channel, tránh thêm plugin chỉ để tạo channel. Chốt ID/importance trước bản phát hành vì Android không cho app tự đổi hành vi channel đã tạo.
2. Đặt toast nổi trong `PushNotificationHost` ở tầng app và nút chuông ở header Dashboard. Toast hiển thị tiêu đề, tên trạm và nội dung. Danh sách chuông thêm giờ FCM phát tin theo múi giờ điện thoại, đồng thời cho mở trạm tương ứng. Khay Android dùng tên trạm trong tiêu đề và thời gian do hệ thống hiển thị.
3. Xử lý `onMessage`, `onMessageOpenedApp`, `getInitialMessage`; điều hướng qua `selectedDeviceIdProvider`/`weatherDashboardProvider.notifier.changeStation`. Với thông báo thử không có `device_id`, chỉ mở Dashboard. Chỉ thêm background handler nếu phát sinh nhu cầu xử lý dữ liệu nền; payload `notification` hiện tại đã được Android hiển thị ở nền.

### D. Kiểm thử và rollout

1. Unit/widget test: parser payload thiếu/sai `device_id`, loại cảnh báo lạ, toast mới đến trong lúc vuốt toast cũ, mất mạng lúc hủy đăng ký và chặn/cấp lại quyền. Dùng lớp FCM giả để kiểm tra bật/tắt push độc lập với `auto_warning` của trạm.
2. Trên Android thật hoặc emulator có Google Play: thử Android 13+ khi cho phép và từ chối quyền; thử thêm phiên bản Android thấp hơn. Xác nhận app đăng ký **đúng project/topic**, không chỉ dựa vào kết quả `send()` của backend.
3. Gửi tin thử topic khi app đang mở, ở nền và đã đóng; kiểm tra toast, danh sách chuông, notification hệ thống và thao tác chạm mở đúng trạm. Thử thông báo không có `data`, trạm không tồn tại, offline, cài lại app/đổi token và bật/tắt từ Settings. Kiểm tra không hiện hai notification cho một lần gửi.
4. Cài canary trên một điện thoại trước; kiểm tra người dùng nhìn thấy push thật từ backend. Sau khi đạt mới phát hành APK rộng hơn. Nếu rollback app, giữ backend/topic hiện tại; kiểm tra thiết bị đã từng đăng ký topic và hủy đăng ký trước khi bỏ tính năng để tránh tiếp tục nhận thông báo ngoài ý muốn.

## 5. Tiêu chí hoàn thành

- Android app trong đúng Firebase project, cấu hình client đúng `applicationId`; APK debug/release build và toàn bộ test qua.
- Người dùng có thể bật/tắt nhận push độc lập với `Auto Alert`; Settings phân biệt lựa chọn tắt với kết quả hủy đăng ký. Quyền bị chặn dừng toast và cấp lại quyền khôi phục đăng ký khi lựa chọn vẫn bật. Đăng ký được khôi phục sau restart hoặc đổi token.
- Điện thoại canary **thực nhận** một thông báo FCM ở nền/đã đóng; app đang mở hiển thị toast và cập nhật chuông; chạm tin mở đúng trạm hoặc Dashboard mặc định khi thiếu `device_id`.
- Giữ cấu hình Firebase client và service account ngoài Git. APK chỉ đóng gói cấu hình client. Giữ `pubspec.lock` trong Git và tránh ghi token vào log.

## 6. Kết quả triển khai (02/12/2026)

**Quyết định đã chốt**
- Giữ `applicationId = com.example.weather_monitoring` (đồ án học tập, APK đã cài trên máy thật). Android app đã đăng ký trong project `adth-weather-firebase`. Tải `google-services.json` từ Firebase Console vào `android/app/` để build Android. Git bỏ qua file cấu hình cục bộ và CI từ chối file này nếu bị đưa vào Git.
- Lưu lựa chọn bật/tắt bằng `shared_preferences` (khóa `push_alerts_enabled`, `null` = chưa từng chọn).
- Chỉ Android: `main.dart` chỉ gọi `Firebase.initializeApp()` trên Android; nền tảng khác (và khi Firebase lỗi) dùng `NoopPushNotificationService`.

**Thành phần**

| File | Vai trò |
| --- | --- |
| `lib/data/models/push_alert_message.dart` | Parse payload an toàn (`device_id` kiểm tra định dạng, `alert_type` lạ → `generic`, chuỗi dự phòng) |
| `lib/data/network/push_notification_service.dart` | Interface + bản no-op |
| `lib/data/network/firebase_push_notification_service.dart` | FCM + MethodChannel `adht_weather/notifications` |
| `lib/data/storage/push_preferences_storage.dart` | Lưu lựa chọn (shared_preferences, khởi tạo lười) |
| `lib/providers/push_notification_provider.dart` | Vòng đời: subscribe mỗi lần khởi động/đổi token, timeout 20s → `failed` và thử lại khi `resumed`; toast, danh sách tin trong phiên (tối đa 20, chỉ trong bộ nhớ) và số tin chưa xem; yêu cầu điều hướng; chống xử lý lặp theo `messageId` |
| `lib/views/widgets/common/push_notification_host.dart` | Ở `MaterialApp.builder`: khởi tạo, kiểm tra quyền khi `resumed`, hộp thoại hỏi lần đầu, chạm notification → `popUntil` về Dashboard + chọn trạm nếu có trong catalogue (ngược lại refresh trạm hiện tại) |
| `lib/views/widgets/push/push_alert_toast.dart` | Toast nổi (đặt trong `PushNotificationHost`, phủ mọi màn hình): không đẩy layout, ẩn khi chạm/vuốt lên/sau 8s |
| `lib/views/widgets/push/push_alert_bell.dart` | Nút chuông ở header Dashboard (chấm đỏ khi có tin chưa xem) + bottom sheet "CẢNH BÁO" với nút "Xem trạm" |
| `lib/views/widgets/settings/push_notification_settings_card.dart` | Mục "Thông báo trên điện thoại" trong Settings |
| `android/.../MainActivity.kt`, `res/values/push_notifications.xml`, `res/drawable/ic_stat_weather_alert.xml`, `AndroidManifest.xml` | Channel `adht_weather_alerts` (IMPORTANCE_HIGH), small icon đơn sắc, màu, mở cài đặt thông báo, kiểm tra channel bị tắt |

**Khác so với đề xuất ban đầu**
- Thay banner trong Dashboard bằng **toast nổi + chuông có chấm đỏ** (03/12/2026, theo góp ý UI: banner chiếm chỗ và đẩy thẻ số đo xuống). Toast/danh sách hiện tin của **mọi trạm** (kèm tên trạm, nút "Xem trạm" khi khác trạm đang xem): ở foreground Android không hiện notification hệ thống, nên lọc theo trạm sẽ làm mất cảnh báo. Danh sách chỉ là tin trong phiên, không phải lịch sử bền vững.
- Thêm hộp thoại hỏi một lần lúc mở app (giải thích mục đích trước popup quyền Android 13+). "Để sau" lưu `false`; đóng hộp thoại không chọn thì hỏi lại lần mở sau. App không tự xin quyền ở các lần khởi động khác.
- Quyền được coi là bị chặn khi tắt thông báo của app **hoặc** tắt riêng channel cảnh báo.
- `POST_NOTIFICATIONS` do plugin `firebase_messaging` khai báo trong manifest hợp nhất; không lặp lại trong manifest app.
- `android/gradle.properties` thêm `kotlin.incremental=false`: pub cache (ổ C:) và project (ổ E:) khác ổ làm Kotlin incremental cache lỗi khi build plugin Kotlin trên Windows.

**Đã kiểm chứng tự động:** `flutter analyze` sạch; `flutter test` 75/75 (25 test mới trong `test/push_notification_test.dart`); `flutter build apk --debug` và `--release` (R8) thành công với AGP 9.3.1 + `com.google.gms.google-services` 4.6.0.

**Đã thử trên emulator Android 16 (API 36, Google Play), 02/12/2026** — gửi tin tới topic bằng Firebase Admin, cùng định dạng `sendAlert` của backend:
- Lần đầu: hộp thoại giải thích → popup quyền Android → Settings báo "Đang nhận cảnh báo từ tất cả các trạm" (đăng ký topic thành công).
- App mở: toast nổi (không đẩy thẻ số đo), icon theo `alert_type`, tự ẩn; chuông hiện chấm đỏ, bấm mở danh sách có nút "Xem trạm"; **không** có notification hệ thống.
- App ở nền: heads-up với small icon đơn sắc + màu app, một notification duy nhất; chạm → mở Dashboard đúng trạm `device_id`.
- App đã bị kill (`am kill`): vẫn nhận notification; chạm → khởi động nguội vào đúng trạm (qua `getInitialMessage`), không hỏi lại opt-in.
- Chưa thử: từ chối quyền trên máy thật, Android < 13, thiết bị thật (canary) và cảnh báo thật do backend sinh ra.

**Tài liệu nền:** [Firebase Flutter setup](https://firebase.google.com/docs/flutter/setup), [Firebase topic subscriptions](https://firebase.google.com/docs/cloud-messaging/manage-topic-subscriptions), [Flutter receive messages](https://firebase.google.com/docs/cloud-messaging/flutter/receive-messages), [Android notification channels](https://developer.android.com/develop/ui/views/notifications/channels), [Android notification permission](https://developer.android.com/develop/ui/views/notifications/notification-permission).
