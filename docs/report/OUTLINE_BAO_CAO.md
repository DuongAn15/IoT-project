# Outline báo cáo dự án ADHT Weather Station — file DOCX

## Phạm vi và cách sử dụng

Outline này dùng để biên soạn **báo cáo dự án nộp dưới dạng file `.docx`** theo yêu cầu giảng viên. Giữ các chương và nội dung kỹ thuật đã thống nhất: bài toán và yêu cầu, kiến trúc, phần cứng, nguyên lý đo mưa/gió, firmware, backend, ứng dụng, các luồng dữ liệu, kiểm thử, đánh giá, bài học và đóng góp thành viên.

**Ba nội dung bắt buộc phải có trong báo cáo DOCX:**

| Yêu cầu của giảng viên | Vị trí trong báo cáo | Nội dung phải thể hiện |
| --- | --- | --- |
| Mô tả công việc mỗi thành viên | Mục 8.1 | Ai thực hiện việc gì, phần việc cụ thể và sản phẩm/minh chứng tương ứng. |
| Mô tả sử dụng công cụ AI trong những công việc nào | Mục 8.2 | Công cụ đã dùng, công việc được hỗ trợ, cách sử dụng kết quả và cách thành viên kiểm tra/chỉnh sửa. |
| Có hình ảnh sản phẩm | Mục 4.1, 4.3 và 4.5 | Ảnh thật của trạm và giao diện ứng dụng, có tên hình, chú thích và bối cảnh chụp. |

Đây là outline để biên soạn, không phải bằng chứng rằng tính năng hoặc phép thử đã hoàn thành. Điền thông tin trong ngoặc vuông bằng dữ liệu thực tế; ghi rõ chưa thực hiện hoặc chưa kiểm chứng khi thiếu bằng chứng. Các nội dung giới thiệu, triển khai và demo trong báo cáo phục vụ giải thích sản phẩm; outline này không tổ chức thêm các tài liệu nộp riêng.

Giữ tám thành phần hồ sơ kỹ thuật đã chốt trong phần báo cáo; dùng tài liệu học phần để đối chiếu cách trình bày. Yêu cầu bổ sung của giảng viên về phân công, sử dụng AI và hình ảnh sản phẩm phải được thể hiện trực tiếp trong file DOCX.

**Nguồn nội dung kỹ thuật của báo cáo:** chỉ căn cứ vào source code mới nhất trong workspace tại thời điểm viết, bao gồm firmware, backend, ứng dụng, cấu hình, migration và test tương ứng. Không lấy kế hoạch, README, sơ đồ hoặc đặc tả cũ làm căn cứ mô tả hệ thống. Ghi commit hoặc trạng thái mã được khảo sát; nếu workspace có thay đổi chưa commit, ghi rõ. Source code cho biết hành vi được triển khai, còn kết quả chạy, kiểm thử, vận hành, chi phí và đóng góp phải dựa trên bằng chứng thực tế tương ứng; không suy ra đã nghiệm thu chỉ từ mã nguồn.

**Nguyên tắc biên soạn:** viết nội dung đầy đủ, cụ thể và bám sát hệ thống; dành trọng tâm cho kiến trúc, thiết kế và luồng dữ liệu, đồng thời giải thích cơ sở tính lượng mưa và tốc độ gió. Với mọi hình, đặt **placeholder** thay cho hình chưa chuẩn bị, kèm tên hình, mục đích, các thành phần, hướng mũi tên/nhãn, nguồn dữ liệu cần dùng và chú thích dự kiến. Không tự tạo ảnh, sơ đồ hoặc số liệu rồi coi đó là bằng chứng thực tế. Placeholder chỉ dùng trong outline hoặc bản nháp; bản DOCX nộp cuối phải có hình ảnh sản phẩm thật để đáp ứng yêu cầu của giảng viên. Sơ đồ thiết kế cần được phân biệt với ảnh chụp sản phẩm.

---

## Bố cục báo cáo DOCX

## Phần đầu

- **Trang bìa:** tên trường, học phần, tên đề tài, giảng viên, thành viên, mã sinh viên, lớp và thời gian.
- **Mục lục**, danh mục hình, bảng và từ viết tắt.
- Dùng các cấp Heading trong Word, đánh số hình/bảng và ghi chú thích để tạo mục lục, danh mục tự động; kiểm tra bố cục khi mở lại file `.docx`.
- **Tóm tắt:** bài toán, mục tiêu, cách tiếp cận, sản phẩm và kết quả chính có số liệu hoặc bằng chứng.

## Chương 1. Đặt vấn đề và mục tiêu

### 1.1. Bối cảnh và bài toán
- Nhu cầu theo dõi thời tiết; người dùng và bối cảnh sử dụng của trạm ADHT.
- Vấn đề giải quyết, giới hạn sử dụng và giá trị dự kiến.

### 1.2. Mục tiêu và phạm vi
- Các đại lượng đo, chức năng giám sát, lịch sử, cảnh báo và thao tác thiết bị thuộc phạm vi thực tế.
- Phân biệt tính năng đã triển khai, chưa kiểm chứng và ngoài phạm vi; xác định trạng thái dự báo thời tiết trực tiếp từ source code mới nhất.

### 1.3. Cách tiếp cận và cấu trúc báo cáo
- Khái quát các tầng hệ thống, cách xây dựng và đánh giá.

## Chương 2. Phân tích yêu cầu

### 2.1. Đối tượng và kịch bản sử dụng
- Người theo dõi số đo, người vận hành trạm và người quản trị hệ thống; nhu cầu của từng đối tượng.

### 2.2. Yêu cầu chức năng
- Bảng: **Mã | Chức năng | Đầu vào/thao tác | Kết quả mong đợi | Cách kiểm chứng | Trạng thái**.
- Xem xét thu thập dữ liệu, giám sát hiện tại, lịch sử, quản lý trạm, cảnh báo và điều khiển/cấu hình; chỉ đưa vào phạm vi nghiệm thu những chức năng đã thống nhất.

### 2.3. Yêu cầu phi chức năng
- Bảng: **Mã | Chỉ tiêu và ngưỡng đo được | Điều kiện đo | Phương pháp kiểm chứng | Kết quả | Đạt/chưa đạt/chưa đo**.
- Xem xét độ trễ, độ tin cậy, khả năng phục hồi, bảo mật và khả năng sử dụng. Không đặt số liệu kết quả khi chưa đo.

## Chương 3. Thiết kế hệ thống

### 3.1. Kiến trúc tổng thể bốn lớp
- Sơ đồ thiết bị → mạng/broker → backend và cơ sở dữ liệu → ứng dụng; nhãn giao thức cho từng chặng.
- Giải thích luồng dữ liệu đo, lịch sử, cảnh báo và điều khiển thực tế; phân biệt trạm vật lý với simulator.
- Giải thích lý do lựa chọn và các đánh đổi quan trọng.
- Trình bày trách nhiệm của từng tầng, ranh giới giữa các thành phần, chiều trao đổi, dữ liệu và điều kiện kích hoạt; liên kết từng nhận định với module trong source mới nhất.
- **[PLACEHOLDER HÌNH 3.1 — Kiến trúc bốn lớp]** Vẽ trạm và cảm biến, broker, backend, CSDL, dịch vụ thông báo và app theo các kết nối được xác nhận trong mã; ghi giao thức và chiều mũi tên, đánh dấu kết nối hai chiều và phân biệt simulator với trạm thật. Chú thích nêu phạm vi và phiên bản mã khảo sát.

### 3.2. Thiết kế phần cứng
- **Danh mục vật tư:** linh kiện, thông số quyết định, số lượng, đơn giá, thành tiền, lý do chọn và tổng chi phí.
- **Sơ đồ đấu nối và bảng chân:** nguồn, GND, tín hiệu, GPIO, điện trở và ghi chú; đối chiếu ảnh mạch thật và firmware hiện hành.
- Phương pháp thu nhận và quy đổi số đo; nêu hiệu chuẩn hoặc giới hạn cảm biến nếu có bằng chứng.
- **[PLACEHOLDER HÌNH 3.2 — Đấu nối trạm]** Thể hiện ESP32, từng cảm biến, màn hình, nút và cơ cấu đầu ra; ghi GPIO, nguồn, GND, điện trở và chú thích hướng tín hiệu. Đối chiếu source và ảnh mạch thực tế; đánh dấu các nối dây chưa xác nhận.

#### 3.2.1. Nguyên lý đo và tính lượng mưa
- Giải thích gàu lật tạo xung, thể tích nước mỗi lần lật, diện tích phễu, đổi đơn vị thể tích/diện tích sang mm; viết công thức tổng quát và định nghĩa từng biến, đơn vị, giả thiết.
- Đối chiếu công thức và hằng số hiện hành trong `sensor_manager.cpp` và `config.h`: lượng mưa cộng dồn theo số xung; cường độ ước tính từ số lần lật trong cửa sổ thời gian và quy đổi ra mm/giờ; giải thích chống dội, reset và giới hạn do cửa sổ, lượng tử hóa, hiệu chuẩn.
- Phân biệt lượng mưa cộng dồn trong phiên và lượng mưa theo ngày; chỉ nêu con số ví dụ khi tính lại từ cấu hình mới nhất, ghi rõ là ví dụ.
- **[PLACEHOLDER HÌNH 3.3 — Nguyên lý gàu lật]** Minh họa phễu, diện tích thu nước, gàu hai ngăn, mỗi lần lật tạo xung và đường đi từ bộ đếm xung tới lượng mưa/cường độ; ghi ký hiệu và đơn vị trên hình.

#### 3.2.2. Nguyên lý đo và tính tốc độ gió
- Giải thích chong chóng tạo xung, chu vi theo đường kính, số xung và khoảng thời gian đo; viết công thức được mã sử dụng, định nghĩa biến và đơn vị.
- Mô tả cách firmware tính tốc độ từng khoảng lấy mẫu và giá trị lớn nhất trong cửa sổ trượt, đối chiếu thời gian và hằng số với source mới nhất. Nêu giả thiết số xung/vòng và mối liên hệ tốc độ cánh với tốc độ gió; không khẳng định độ chính xác hay hiệu chuẩn khi chưa đo.
- **[PLACEHOLDER HÌNH 3.4 — Nguyên lý đo gió]** Minh họa chong chóng, đường kính và chu vi, xung theo thời gian, cửa sổ lấy mẫu và cách suy ra tốc độ; đánh dấu giả thiết chuyển đổi cần xác nhận bằng phần cứng.

### 3.3. Thiết kế truyền thông và dữ liệu
- Luồng MQTT, REST và realtime thực tế: topic/endpoint, bên gửi/nhận, cấu trúc bản tin, tần suất và cách xử lý lỗi.
- Phân biệt thời điểm đo với thời điểm nhận/lưu; giải thích các trường tích lũy, đơn vị và múi giờ khi cần.
- Mô tả riêng từng luồng bằng thứ tự các bước, thành phần tham gia, dữ liệu đầu vào/đầu ra, điều kiện rẽ nhánh và xử lý lỗi: (1) lấy mẫu và dữ liệu trực tiếp; (2) tổng hợp/lưu và xem lịch sử; (3) cảnh báo; (4) lệnh/cấu hình và phản hồi; (5) mất kết nối và khôi phục nếu được triển khai. Phân biệt nhánh bật/tắt theo cấu hình và không mặc định mọi bản tin đều được lưu.
- **[PLACEHOLDER HÌNH 3.5 — Luồng dữ liệu đầu cuối]** Sơ đồ tuần tự từ cảm biến qua firmware, MQTT, backend đến app; tách nhánh dữ liệu trực tiếp và lưu trữ, ghi thời điểm, định dạng và điều kiện gửi theo source.
- **[PLACEHOLDER HÌNH 3.6 — Luồng điều khiển và phản hồi]** Mô tả app → API → MQTT → firmware → ACK/trạng thái → app theo đường thực tế, kèm nhánh lỗi/timeout và mã định danh tương ứng nếu có.

### 3.4. Thiết kế cơ sở dữ liệu
- Sơ đồ các bảng và quan hệ; bảng mô tả trường, kiểu, khóa chính/ngoại.
- Chỉ mục và truy vấn được hỗ trợ; đối chiếu schema thực tế với migration, ghi rõ phần chưa áp dụng.
- **[PLACEHOLDER HÌNH 3.7 — Lược đồ dữ liệu]** Vẽ bảng, khóa và quan hệ xác định được từ source/migration; đánh dấu chỗ cần xác nhận trên cơ sở dữ liệu thực tế.

### 3.5. Thiết kế API và giao diện
- Danh sách API: **phương thức | đường dẫn | chức năng | tham số | mã trạng thái | xác thực/quyền**.
- Mẫu request/response và liên kết bộ Postman; mô tả WebSocket hoặc sự kiện sử dụng thực tế.
- Sơ đồ màn hình, tương tác chính và cơ chế thông báo phù hợp phạm vi đã kiểm chứng.

### 3.6. Thiết kế an toàn thông tin
- Mô tả xác thực, phân quyền, bảo vệ kênh truyền và quản lý cấu hình/bí mật theo trạng thái thực tế.
- Nêu hạn chế, ngoại lệ và bằng chứng kiểm chứng; trình bày kết quả liên quan ở Chương 5 hoặc phụ lục của báo cáo.

## Chương 4. Triển khai

### 4.1. Firmware và trạm vật lý
- Cấu trúc chính, xử lý cảm biến, kết nối, hiển thị và chức năng điều khiển thực tế; ảnh thiết bị và mạch.

### 4.2. Backend, broker và cơ sở dữ liệu
- Thành phần được triển khai, luồng xử lý telemetry, lưu trữ, API và thông báo; ảnh hoặc sơ đồ minh họa.

### 4.3. Ứng dụng
- Màn hình chính, lịch sử, cảnh báo và cấu hình được triển khai; ảnh chụp có chú thích và điều kiện tạo ảnh.
- **[PLACEHOLDER HÌNH 4.x — Ảnh màn hình ứng dụng]** Dành vị trí riêng cho từng màn hình cần minh họa; mô tả thông tin, trạng thái, thao tác nổi bật, dữ liệu và thiết bị dùng để chụp. Thay bằng ảnh thật khi có.

### 4.4. Tích hợp toàn hệ thống
- Mô tả một bản ghi dữ liệu thật đi từ cảm biến đến ứng dụng; ghi rõ môi trường và phiên bản được kiểm chứng.
- Đoạn mã tiêu biểu chỉ đưa vào khi giúp giải thích quyết định thiết kế; phần dài để ở phụ lục.

### 4.5. Hình ảnh sản phẩm và minh chứng sử dụng — bắt buộc

- Phải có ảnh chụp sản phẩm thật trong file DOCX, gồm trạm vật lý và giao diện ứng dụng. Các ảnh cần thể hiện được sản phẩm đã triển khai, không chỉ có sơ đồ kiến trúc hoặc ảnh linh kiện rời.
- Mỗi ảnh ghi tên/số hình, nội dung minh họa, trạm và trạng thái/chức năng đang thể hiện; phân biệt dữ liệu cảm biến thật và simulator khi xuất hiện trong ảnh.
- Đặt ảnh ở phần nội dung liên quan và có đoạn giải thích; mục này tổng hợp độ đầy đủ của bộ ảnh, không yêu cầu lặp lại ảnh đã dùng ở mục 4.1 hoặc 4.3.
- Ẩn token, mật khẩu và khóa truy cập nếu chụp log hoặc trang cấu hình dịch vụ.

Bộ ảnh minh chứng đề xuất:

| Nhóm ảnh | Nội dung nên thấy | Vị trí đề xuất |
| --- | --- | --- |
| Tổng thể sản phẩm | Mô hình trạm, ESP32, cảm biến, màn hình và cách bố trí thực tế | 4.1 |
| Phần cứng hoạt động | OLED đang hiển thị và các bộ phận đo/đầu ra tương ứng | 4.1 |
| Giám sát trực tiếp | Dashboard Android có số đo và trạng thái của trạm đang thử | 4.3 |
| Tra cứu lịch sử | Biểu đồ trong ngày và 7 ngày với dữ liệu thực tế đã có | 4.3 |
| Điều khiển/cấu hình | Thao tác đã thực hiện và trạng thái xác nhận tương ứng | 4.3–4.4 |
| Cảnh báo | Cảnh báo trong app hoặc thông báo Android từ tình huống đã kiểm chứng | 4.3, 5.2 |

**[PLACEHOLDER BỘ ẢNH SẢN PHẨM]** Đặt các ảnh dự kiến cùng chú thích ở mục 4.1/4.3 trong bản nháp; thay bằng ảnh thật trước khi hoàn thiện DOCX. Chỉ mô tả kết quả thực sự quan sát được trong từng ảnh.

## Chương 5. Kiểm thử, kết quả và vận hành thử

### 5.1. Môi trường và phương pháp
- Phiên bản phần cứng/phần mềm, cấu hình chính, thời gian, công cụ, dữ liệu thật hoặc mô phỏng; cách thu thập bằng chứng.
- Liên kết từng yêu cầu ở Chương 2 với ca kiểm thử và tiêu chí đạt.

### 5.2. Kiểm thử chức năng và tích hợp
- Bảng: **Mã ca | Yêu cầu | Điều kiện | Bước thực hiện | Kỳ vọng | Thực tế | Kết luận | Bằng chứng**.
- Các luồng phù hợp phạm vi: đọc và hiển thị số đo, lịch sử, chuyển trạm, cảnh báo, cấu hình/điều khiển và xác thực.

### 5.3. Kiểm thử điều kiện bất lợi
- Mất mạng, mất máy chủ, bản tin sai định dạng và tải đột biến; ghi điều kiện, kết quả phục hồi và hạn chế.
- Kiểm chứng hành vi đệm/gửi bù và thời điểm đo nếu tính năng có trong phạm vi; không suy luận từ thiết kế.

### 5.4. Vận hành thử và độ tin cậy
- Ghi khoảng thời gian vận hành thực tế; mục tiêu theo tài liệu môn học là tối thiểu 7 ngày.
- Nhật ký theo ngày: số bản tin thành công/thất bại, lần mất kết nối và thời lượng, can thiệp thủ công, hiện tượng bất thường.
- Ba chỉ tiêu: tỷ lệ bản tin đến đích; thời gian hoạt động liên tục dài nhất không can thiệp; số lần can thiệp thủ công. Nêu cách đếm, loại bản tin, mẫu số và giới hạn phép đo.
- Nếu chưa chạy đủ hoặc chưa đo được, ghi rõ thời lượng và dữ liệu thực có; không tự suy diễn.

### 5.5. Kịch bản demo và video
- Bảng: **Bước | Thao tác | Kết quả mong đợi | Bằng chứng/ghi chú**; bao gồm ít nhất một luồng dữ liệu cảm biến thật.
- Đường dẫn video demo: [Xem video demo ADHT Weather Station](https://drive.google.com/file/d/1k3qdpo2p6jxFX8Tu-HnNv4oxuM228CSs/view?usp=sharing); kiểm tra quyền truy cập và sử dụng video làm phương án dự phòng.

## Chương 6. Đánh giá và bài học

### 6.1. Đối chiếu mục tiêu
- Tổng hợp yêu cầu đã đạt, chưa đạt, chưa kiểm chứng; nêu số liệu, bằng chứng và điều kiện đo.

### 6.2. Ưu điểm và hạn chế
- Đánh giá thiết kế, độ tin cậy, bảo mật, trải nghiệm và giới hạn cảm biến theo kết quả thực tế.

### 6.3. Nhật ký lỗi và bài học
- Bảng: **Thời điểm/bối cảnh | Triệu chứng | Nguyên nhân xác định | Cách xử lý | Kết quả kiểm chứng | Bài học**.
- Lựa chọn lỗi thực sự đã gặp; phân biệt giả thuyết với nguyên nhân đã xác minh.

## Chương 7. Kết luận và hướng phát triển
- Tổng kết kết quả đạt được so với mục tiêu; đề xuất hướng phát triển gắn với hạn chế thực tế và phân biệt với chức năng hiện hành.

## Chương 8. Phân công, đóng góp và sử dụng công cụ AI

### 8.1. Công việc và đóng góp của từng thành viên — bắt buộc

- Liệt kê đầy đủ họ tên, mã sinh viên và phần việc thực tế của từng thành viên.
- Mô tả việc cụ thể đã làm, không chỉ ghi vai trò chung như “firmware”, “backend” hoặc “app”. Ví dụ cần nêu rõ module/chức năng, lắp ráp/đo thử, kiểm thử, tích hợp hoặc phần tài liệu đã thực hiện.
- Tách phần việc chung thành công việc của từng người; nêu người phối hợp và cách phối hợp khi cần.
- Đối chiếu với lịch sử repository, sản phẩm phần cứng, kết quả kiểm thử và tài liệu; không suy luận đóng góp chỉ từ số commit.

| Thành viên / MSSV | Vai trò | Công việc cụ thể đã thực hiện | Phần phối hợp | Sản phẩm/minh chứng | Mức đóng góp nếu nhóm áp dụng |
| --- | --- | --- | --- | --- | --- |
| [Họ tên, MSSV] | [Vai trò] | [Chức năng/module/công việc thực tế] | [Thành viên và phần việc phối hợp] | [File mã nguồn, ảnh, ca test, nội dung báo cáo…] | [Theo xác nhận của nhóm] |

Mỗi thành viên có ít nhất một dòng; có thể tách nhiều dòng nếu có nhiều nhóm công việc. Thông tin phân công cần được các thành viên xác nhận trước khi nộp.

### 8.2. Sử dụng công cụ AI trong quá trình thực hiện — bắt buộc

- Nêu tên công cụ thực sự đã sử dụng và phiên bản/model nếu có thông tin xác nhận. Không tự điền công cụ hoặc model chưa được kiểm chứng.
- Liệt kê AI đã hỗ trợ **những công việc nào**: tìm hiểu kiến thức, đề xuất thiết kế, hỗ trợ viết/sửa code, giải thích lỗi, review, xây dựng/chạy kiểm thử, soạn tài liệu hoặc chuẩn bị nội dung trình bày, tùy tình hình thực tế.
- Với mỗi công việc, mô tả đã cung cấp cho công cụ loại thông tin gì, nhận được hỗ trợ gì, sử dụng phần nào và thành viên đã sửa/loại bỏ phần nào.
- Nêu rõ người phụ trách và cách kiểm chứng kết quả: đối chiếu source/datasheet, review, build, test tự động, chạy mô phỏng hoặc thử trên phần cứng theo những gì đã thực hiện.
- Nếu một công việc không dùng AI, có thể ghi rõ khi cần phân biệt. Không suy đoán tỷ lệ code do AI sinh; chỉ thống kê khi có cách đo và bằng chứng.

| Công cụ AI / model nếu biết | Công việc được hỗ trợ | Cách sử dụng và kết quả nhận được | Phần sử dụng, chỉnh sửa hoặc loại bỏ | Thành viên phụ trách và cách kiểm chứng | Minh chứng nếu có |
| --- | --- | --- | --- | --- | --- |
| [Công cụ thực tế] | [Công việc cụ thể] | [Yêu cầu đầu vào và nội dung hỗ trợ] | [Phần áp dụng vào sản phẩm/tài liệu] | [Người kiểm tra, phép thử và kết quả] | [Đoạn trao đổi rút gọn, bản sửa hoặc kết quả test phù hợp] |

Sau bảng, nhận xét ngắn về lợi ích, sai sót/hạn chế đã gặp khi dùng AI và cách nhóm xử lý. Các thành viên chịu trách nhiệm về nội dung cuối cùng. Minh chứng đưa vào phụ lục phải được kiểm tra để tránh chứa thông tin truy cập riêng.

## Tài liệu tham khảo và phụ lục
- Tài liệu môn học, datasheet, tài liệu công nghệ và nguồn khác đã sử dụng; dẫn nguồn nhất quán.
- Phụ lục: BOM chi tiết, bảng GPIO, schema, API/Postman, ca kiểm thử, log, ảnh, nhật ký lỗi hoặc trích đoạn minh chứng phân công/sử dụng AI khi cần.

### Kiểm tra đủ tám thành phần

| Thành phần theo trang 22 | Vị trí đề xuất |
|---|---|
| Yêu cầu chức năng và phi chức năng | 2.2–2.3 |
| Danh mục vật tư | 3.2 |
| Sơ đồ kiến trúc tổng thể | 3.1 |
| Sơ đồ đấu nối và bảng chân | 3.2 |
| Lược đồ cơ sở dữ liệu | 3.4 |
| Danh sách API và bộ Postman | 3.5, phụ lục |
| Ảnh giao diện và kịch bản demo | 4.3, 5.5 |
| Nhật ký lỗi và bài học | 6.3 |


## Kiểm tra trước khi hoàn thiện file DOCX

- [ ] Có đủ Phần đầu, các Chương 1–8, tài liệu tham khảo và phụ lục cần thiết theo bố cục đã chốt.
- [ ] Kiến trúc, luồng dữ liệu, công thức mưa/gió, cấu hình và hình minh họa khớp phiên bản mã nguồn được khảo sát.
- [ ] **Mục 8.1 có đầy đủ công việc cụ thể của từng thành viên.**
- [ ] **Mục 8.2 mô tả rõ công cụ AI đã dùng trong những công việc nào và cách kiểm tra kết quả.**
- [ ] **Có ảnh thật của sản phẩm và giao diện trong nội dung báo cáo; đã thay placeholder tương ứng.**
- [ ] Phân biệt chức năng đã triển khai với kết quả đã kiểm chứng; số liệu kiểm thử/vận hành có điều kiện đo và bằng chứng.
- [ ] Không có tên thành viên, số liệu, kết quả hoặc thông tin sử dụng AI được tự suy diễn.
- [ ] Mục lục, danh mục hình/bảng, chú thích và định dạng đã được kiểm tra trong Word; tệp nộp có định dạng `.docx`.

---

## Nguồn cần khảo sát khi biên soạn báo cáo

- [Firmware](../../adht-weather-firmware/src/): chân kết nối được cấu hình, cảm biến, xử lý, truyền thông và hành vi thiết bị.
- [Backend](../../adht-weather-backend/src/): controller, service, xác thực, giao thức và xử lý dữ liệu.
- [Ứng dụng](../../adht-weather-app/lib/): màn hình, luồng người dùng, kết nối và hành vi được triển khai.
- [Công cụ](../../tools/), các tệp cấu hình/build và mã test tương ứng: môi trường, mô phỏng và các trường hợp kiểm thử được định nghĩa.
- `database/init.sql` và các mã SQL/migration liên quan: dùng để xác định schema được định nghĩa trong mã; chỉ khẳng định schema đang chạy hoặc migration đã áp dụng khi có bằng chứng thực tế.

Tài liệu học phần được dùng để đối chiếu cấu trúc và yêu cầu báo cáo, không làm nguồn mô tả triển khai dự án. Các tài liệu dự án cũ không là nguồn nội dung báo cáo. Sơ đồ, bảng API và mô tả hệ thống phải được xây dựng lại từ source mới nhất; các kết quả đo và ảnh thực tế cần bằng chứng riêng.
