# Các kỹ thuật lập trình firmware trong hệ thống quan trắc thời tiết ADHT

Tài liệu phân tích firmware C++ chạy trên ESP32, từ thu thập cảm biến, tổ chức đa nhiệm đến giao tiếp MQTT, lưu cấu hình và phục hồi khi có sự cố. Mỗi kỹ thuật được giải thích bằng cơ chế đang có trong mã nguồn, một dẫn chứng trích nguyên văn và nhận xét về tác dụng cùng giới hạn.

Mốc đối chiếu là commit `6bc866b` trên `master`, ngày 14/12/2026. Các trích đoạn được lấy từ thư mục `adht-weather-firmware` ở mốc này. Kết quả đánh giá chủ yếu dựa trên đọc mã nguồn và chạy lại bốn kiểm thử C++ hiện có về chuyển trạng thái lỗi DHT và backlog. Độ chính xác cảm biến, thời gian đáp ứng và độ ổn định trên bo mạch cần được xác nhận bằng phép đo phần cứng.

## 1. Bản đồ các kỹ thuật đã áp dụng

| Nhóm | Kỹ thuật trong firmware | Mục tương ứng |
| --- | --- | --- |
| Tổ chức chương trình | Module theo chức năng, lớp quản lý và callback | 2 |
| Đa nhiệm | FreeRTOS, gán lõi, ưu tiên task, nhường CPU | 3 |
| Đồng bộ | Critical section, spinlock, snapshot dữ liệu, biến `volatile` | 4 |
| Thời gian | Lập lịch bằng `millis()`, xử lý bộ đếm quay vòng, điều khiển theo trạng thái | 5 |
| Thu thập cảm biến | Ngắt phần cứng, ISR trong IRAM, debounce | 6–7 |
| Chất lượng số đo | Kalman, kiểm tra mẫu hợp lệ, phát hiện lỗi và hồi phục | 8–9 |
| Tính toán quan trắc | Hiệu chuẩn, chuyển đổi đơn vị, cửa sổ trượt và bộ tích lũy | 10–11 |
| Mạng | Máy trạng thái Wi-Fi, provisioning, reconnect và timeout | 12 |
| Bảo vệ kết nối | MQTT qua TLS, kiểm tra CA và đồng bộ SNTP | 13 |
| Giao thức | JSON, topic theo trạm, định danh bản tin, LWT và retained status | 14 |
| Bộ nhớ và mất kết nối | FIFO vòng, giới hạn dung lượng, phát bù theo lượt | 15 |
| Lưu bền vững | NVS, phiên bản bản ghi, CRC-32, đọc kiểm tra sau ghi và tương thích dữ liệu cũ | 16 |
| Lệnh từ xa | Request ID, chống lặp, TTL, version cấu hình và ACK lưu bền vững | 17–18 |
| Vận hành tại trạm | Cảnh báo cục bộ, một task điều khiển GPIO, nút bấm và OLED | 19 |
| Vận hành lâu dài | Watchdog, log chẩn đoán, cấu hình build và kiểm thử | 20–21 |

## 2. Phân tách module, đóng gói trạng thái và callback

Firmware chia trách nhiệm thành `SensorManager`, `WifiManager`, `MqttManager`, `StorageManager` và `OledManager`. `main.cpp` ghép các module và tạo task. Ví dụ, `MqttManager` xử lý topic và JSON, rồi gọi callback để chuyển yêu cầu sang phần xử lý lệnh hoặc cấu hình. Kiểu tổ chức này giúp thay đổi cách truyền dữ liệu mà vẫn giữ phần đọc cảm biến và hiển thị độc lập.

Trích nguyên văn từ [main.cpp, dòng 556](../adht-weather-firmware/src/main.cpp#L556).

```cpp
    // 5. Initialize Network (WiFi, MQTT)
    oledMgr.showBootScreen("Connecting WiFi...");
    wifiMgr.begin();

    mqttMgr.setCommandCallback(handleMqttCommand);
    mqttMgr.setConfigCallback(handleMqttConfig);
    mqttMgr.begin();
```

Hai callback tách bước nhận bản tin khỏi bước áp dụng lệnh. Khi cấu hình mới tới, `onMessageReceived()` tạo `ConfigUpdatePatch` với các cờ `has_*`. Callback hợp nhất riêng các trường được gửi với cấu hình hiện hành. Vì vậy, một request chỉ đổi ngưỡng mưa có thể giữ các ngưỡng còn lại. [Nguồn xử lý patch](../adht-weather-firmware/src/network/mqtt_manager.cpp#L389) · [Kiểu dữ liệu patch](../adht-weather-firmware/src/types.h#L40)

**Đánh giá.** Cách tổ chức phù hợp với một trạm có nhiều phần cứng và giao thức. Các đối tượng manager hiện là biến toàn cục, nên liên kết giữa module vẫn khá chặt. Khi kiểm thử sâu hơn, có thể cô lập giao tiếp với Wi-Fi, NVS và MQTT bằng đối tượng giả. Trong phạm vi hiện tại, bốn kiểm thử host đã tận dụng được phần logic nhỏ tách riêng là `DhtFaultTracker` và `MqttBacklogQueue`.

## 3. Đa nhiệm FreeRTOS trên hai lõi và ưu tiên task

ESP32 được dùng với bốn task có core affinity rõ ràng. Task mạng chạy trên Core 0, còn đọc cảm biến, OLED và cảnh báo chạy trên Core 1.

Trích nguyên văn từ [main.cpp, dòng 569](../adht-weather-firmware/src/main.cpp#L569).

```cpp
    xTaskCreatePinnedToCore(taskSensors, "SensorsTask", 1024 * 4,  NULL, 3, &taskSensorsHandle, 1);
    xTaskCreatePinnedToCore(taskNetwork, "NetworkTask", 1024 * 10, NULL, 2, &taskNetworkHandle, 0);
    xTaskCreatePinnedToCore(taskDisplay, "DisplayTask", 1024 * 4,  NULL, 1, &taskDisplayHandle, 1);
    xTaskCreatePinnedToCore(taskAlert,   "AlertTask",   1024 * 4,  NULL, 1, &taskAlertHandle,   1);
```

| Task | Lõi | Ưu tiên | Stack truyền khi tạo task | Nhịp vòng lặp dự kiến |
| --- | --- | --- | --- | --- |
| `SensorsTask` | 1 | 3 | 4.096 byte | Gọi cập nhật, rồi nghỉ 100 ms |
| `NetworkTask` | 0 | 2 | 10.240 byte | Xử lý mạng, rồi nghỉ 50 ms |
| `DisplayTask` | 1 | 1 | 4.096 byte | Cập nhật OLED, rồi nghỉ 500 ms |
| `AlertTask` | 1 | 1 | 4.096 byte | Quét nút và cập nhật đầu ra, rồi nghỉ 50 ms |

Trong ESP-IDF FreeRTOS, tham số kích thước stack được tính theo byte. Số ưu tiên lớn hơn làm task được ưu tiên khi các task đủ điều kiện chạy trên cùng lõi. Gán task mạng sang Core 0 giúp công việc mạng ít trực tiếp chiếm thời gian của các task ứng dụng trên Core 1. Các task vẫn chia sẻ tài nguyên hệ thống và bộ nhớ, nên cần đồng bộ khi truy cập dữ liệu chung. [Tài liệu FreeRTOS của Espressif](https://docs.espressif.com/projects/esp-idf/en/stable/esp32/api-reference/system/freertos_idf.html)

`vTaskDelay(pdMS_TO_TICKS(...))` đưa task về trạng thái chờ và nhường CPU cho công việc khác. Chu kỳ đọc DHT thực tế được kiểm soát riêng ở 2.500 ms dù task cảm biến thức mỗi 100 ms. Tương tự, vòng lặp mạng 50 ms vẫn chỉ phát telemetry trực tiếp theo mốc 5 giây khi đủ điều kiện. [Task cảm biến và mạng](../adht-weather-firmware/src/main.cpp#L238) · [Các hằng số thời gian](../adht-weather-firmware/src/config.h#L103)

**Đánh giá.** Phân công này giúp cảm biến và cảnh báo tiếp tục chạy khi task mạng đang chờ một thao tác kết nối. Thời gian của một lượt gồm cả thời gian xử lý và thời gian `vTaskDelay`, nên chu kỳ có thể trôi theo tải. Những công việc cần chu kỳ cố định hơn có thể cân nhắc `vTaskDelayUntil()` sau khi đo jitter. Mã tạo task hiện chưa kiểm tra giá trị trả về để phát hiện thất bại cấp phát stack. Kích thước stack cũng cần được đánh giá bằng mức sử dụng thực tế khi TLS, JSON và log cùng hoạt động.

## 4. Đồng bộ giữa task, giữa hai lõi và giữa task với ISR

Ba dạng dữ liệu dùng chung quan trọng là bộ đếm xung từ ISR, ảnh chụp số đo cho các task và cấu hình hoặc trạng thái điều khiển. Firmware dùng các `portMUX_TYPE` riêng cho những nhóm dữ liệu đó. Thao tác lấy số xung rồi đặt lại bộ đếm được thực hiện trong cùng vùng critical section.

Trích nguyên văn từ [sensor_manager.cpp, dòng 208](../adht-weather-firmware/src/sensors/sensor_manager.cpp#L208).

```cpp
        uint32_t pulses = 0;
        portENTER_CRITICAL(&isrMux);
        pulses = windPulseCount;
        windPulseCount = 0;
        portEXIT_CRITICAL(&isrMux);
```

Nếu tách việc đọc và xóa mà thiếu bảo vệ, ISR có thể tăng bộ đếm giữa hai bước rồi giá trị vừa tăng bị ghi đè. Với `isrMux`, ISR và task thống nhất dùng cùng khóa. ISR dùng `portENTER_CRITICAL_ISR`, còn task dùng `portENTER_CRITICAL`. Ở hệ nhiều lõi của ESP32, spinlock giúp bảo vệ truy cập từ lõi còn lại cùng với việc xử lý ngắt trên lõi đang chạy. [Nguồn ISR](../adht-weather-firmware/src/sensors/sensor_manager.cpp#L115) · [Critical sections của ESP-IDF](https://docs.espressif.com/projects/esp-idf/en/stable/esp32/api-reference/system/freertos_idf.html#critical-sections)

`getData()` sao chép cả cấu trúc `WeatherData` trong khóa rồi trả bản sao. Task mạng và OLED dùng snapshot này để xử lý tiếp ngoài khóa, giảm thời gian giữ critical section. `stateMux` bảo vệ việc lấy cấu hình và các cờ điều khiển trong task cảnh báo. Các bộ đếm ISR còn được khai báo `volatile` để trình biên dịch thực hiện các truy cập cần thiết. Tính đồng bộ của chuỗi đọc–sửa–ghi do critical section đảm nhiệm. [Snapshot số đo](../adht-weather-firmware/src/sensors/sensor_manager.cpp#L282) · [Biến ISR](../adht-weather-firmware/src/sensors/sensor_manager.h#L28) · [Snapshot điều khiển](../adht-weather-firmware/src/main.cpp#L432)

**Đánh giá.** Các vùng bảo vệ số đo phổ biến đều ngắn và chủ yếu sao chép dữ liệu. Tuy vậy, cần xem xét đồng bộ theo toàn bộ chuỗi thao tác. `resetRainTotal()` được gọi từ callback mạng và sửa cả trạng thái cửa sổ mưa lẫn bộ tích lũy phút, trong khi `SensorsTask` cũng cập nhật các trường đó. Một số trường được khóa riêng nhưng toàn chuỗi reset chưa được chuyển về một task sở hữu duy nhất. Đây là vùng cần kiểm thử đồng thời và có thể cải thiện bằng gửi yêu cầu reset sang task cảm biến. [Lời gọi reset](../adht-weather-firmware/src/main.cpp#L150) · [Toàn bộ thao tác reset](../adht-weather-firmware/src/sensors/sensor_manager.cpp#L290)

## 5. Lập lịch bằng thời gian trôi qua và xử lý không chặn

Firmware dùng phép so sánh thời gian trôi qua để quyết định lúc đọc DHT, gửi dữ liệu, nháy còi, hết snooze và reboot. Ví dụ, lệnh bật còi ghi thời điểm bắt đầu và khoảng thời gian vào trạng thái chung, rồi trả về callback.

Trích nguyên văn từ [main.cpp, dòng 113](../adht-weather-firmware/src/main.cpp#L113).

```cpp
        portENTER_CRITICAL(&stateMux);
        manualBuzzerActive = true;
        manualBuzzerStartMs = millis();
        manualBuzzerDurationMs = duration;
        portEXIT_CRITICAL(&stateMux);
```

Task cảnh báo đọc trạng thái này và bật hoặc tắt đầu ra theo `now - bStart`. Trong thời gian còi đang bật, các task khác vẫn có cơ hội chạy. Lệnh reboot cũng được lên lịch sau tối thiểu 500 ms để vòng xử lý MQTT có thời gian tiếp tục. [Điều khiển còi theo thời gian](../adht-weather-firmware/src/main.cpp#L448) · [Reboot trì hoãn](../adht-weather-firmware/src/main.cpp#L263)

Kiểu kiểm tra `static_cast<uint32_t>(now - start) >= interval` khai thác phép trừ modulo của số nguyên không dấu. Bộ đếm mili giây 32 bit quay vòng sau khoảng 49,7 ngày, nhưng phép trừ vẫn dùng được cho các khoảng kiểm tra ngắn nếu chương trình tiếp tục kiểm tra trong giới hạn phù hợp. Cách này xuất hiện trong debounce, lịch cập nhật và timeout. [Ví dụ đọc DHT](../adht-weather-firmware/src/sensors/sensor_manager.cpp#L141)

**Đánh giá.** Điều khiển theo trạng thái giảm thời gian chờ trong các callback. Vẫn có những đoạn chờ hữu hạn, như thử Wi-Fi tối đa 15 giây trong task mạng, thao tác TLS và `delay(1000)` lúc khởi động. Vì vậy, độ trễ cần đánh giá ở từng đường chạy. ACK `applied` của lệnh còi hoặc reboot được phát sau bước ghi trạng thái và đánh dấu lệnh, nên xác nhận việc lên lịch thực thi. Muốn chứng minh còi đã phát âm hoặc reboot đã hoàn tất cần quan sát phần cứng hay lần boot tiếp theo.

## 6. Bắt xung bằng ngắt phần cứng và đặt ISR trong IRAM

Cảm biến mưa và gió tạo xung khi cơ cấu cơ khí chuyển động. ISR là hàm chạy khi ngắt xuất hiện, còn IRAM là vùng RAM chứa mã lệnh bên trong vi điều khiển. Firmware dùng ngắt cạnh xuống để tiếp nhận xung mà không phụ thuộc hoàn toàn vào lượt quét 100 ms của task cảm biến.

Trích nguyên văn từ [sensor_manager.cpp, dòng 63](../adht-weather-firmware/src/sensors/sensor_manager.cpp#L63).

```cpp
    pinMode(PIN_RAIN_SENSOR, INPUT_PULLUP);
    attachInterrupt(digitalPinToInterrupt(PIN_RAIN_SENSOR), isrRainPulse, FALLING);

    pinMode(PIN_WIND_SENSOR, INPUT_PULLUP);
    attachInterrupt(digitalPinToInterrupt(PIN_WIND_SENSOR), isrWindPulse, FALLING);
```

Hai hàm wrapper và hai hàm xử lý ngắt đều có `IRAM_ATTR`. ISR chỉ kiểm tra tín hiệu, thời gian và tăng bộ đếm. Việc quy đổi thành mm, mm/h hoặc m/s được thực hiện sau trong task cảm biến. [Wrapper ISR](../adht-weather-firmware/src/sensors/sensor_manager.cpp#L8) · [Xử lý ISR](../adht-weather-firmware/src/sensors/sensor_manager.cpp#L115)

Đặt mã ISR vào IRAM giúp giảm phụ thuộc truy cập mã trong flash. Để một ngắt tiếp tục hoạt động an toàn khi cache flash bị tạm ngừng, còn phải xem cách đăng ký ngắt và toàn bộ hàm, dữ liệu mà ISR truy cập. Kiểm tra thuộc tính trên hàm riêng lẻ chỉ xác nhận được một phần của yêu cầu đó. [Tài liệu ngắt IRAM-safe của Espressif](https://docs.espressif.com/projects/esp-idf/en/stable/esp32/api-reference/system/intr_alloc.html#iram-safe-interrupt-handlers)

**Đánh giá.** ISR ngắn là lựa chọn phù hợp vì gàu lật và chong chóng có thể phát xung trong lúc task mạng hoặc OLED đang chạy. Khi đánh giá tính chính xác, cần thử xung ở tần số cao, thử trong lúc ghi NVS và đo số xung nhận được. Sơ đồ chân và dạng xung thực tế cũng phải khớp cấu hình `FALLING` cùng điện trở kéo lên.

## 7. Debounce và kiểm tra tín hiệu đầu vào

Firmware chống đếm trùng bằng cách loại bỏ các xung đến quá sát nhau. Trong ISR mưa, chân GPIO còn được đọc lại để bỏ qua xung đã trở về mức cao trước khi xử lý.

Trích nguyên văn từ [sensor_manager.cpp, dòng 115](../adht-weather-firmware/src/sensors/sensor_manager.cpp#L115).

```cpp
void IRAM_ATTR SensorManager::handleRainInterrupt() {
    if (gpio_get_level(static_cast<gpio_num_t>(PIN_RAIN_SENSOR)) != 0) {
        return; // Reject sub-microsecond EMI spikes that already returned HIGH
    }
    portENTER_CRITICAL_ISR(&isrMux);
    uint32_t now = static_cast<uint32_t>(esp_timer_get_time() / 1000ULL);
    if (static_cast<uint32_t>(now - lastRainDebounce) >= RAIN_DEBOUNCE_MS) {
        rainPulseCount = rainPulseCount + 1;
        lastRainDebounce = now;
    }
    portEXIT_CRITICAL_ISR(&isrMux);
```

Hằng số hiện tại là 400 ms cho gàu lật và 3 ms cho chong chóng. Với gàu lật, độ trễ cơ khí lớn hơn nên chọn khoảng loại xung dài hơn. Với chong chóng, khoảng 3 ms cho phép tiếp nhận tốc độ xung cao hơn. Mọi xung bị loại đều không được cộng vào số đo. [Hằng số debounce](../adht-weather-firmware/src/config.h#L103)

Nút UP/DOWN dùng kiểm tra mức ổn định sau mốc chống dội. Nút SET ghi thời điểm nhấn, kiểm tra độ dài lần giữ và xử lý khi thả. Nhấn ngắn ít nhất 50 ms đánh thức màn hình, giữ từ 2 giây đến dưới 8 giây tạm tắt còi tự động, còn giữ từ 8 giây rồi thả mở provisioning. [Nút SET](../adht-weather-firmware/src/main.cpp#L357) · [Nút UP/DOWN](../adht-weather-firmware/src/main.cpp#L400)

**Đánh giá.** Debounce bằng phần mềm phù hợp với tiếp điểm cơ khí và dễ hiệu chỉnh. Một ngưỡng quá lớn sẽ bỏ xung hợp lệ, còn quá nhỏ có thể nhận thêm nhiễu. Kiểm tra lại mức chân giúp bỏ một số xung ngắn, nhưng hiệu quả với nhiễu điện từ vẫn cần đo thực tế. SET hiện dựa vào độ dài lần nhấn và chuyển mức, nên cần thử rung tiếp điểm ở cả lúc nhấn và thả.

## 8. Lọc Kalman cho nhiệt độ và độ ẩm

Mỗi đại lượng DHT11 có một bộ lọc `SimpleKalmanFilter` riêng, cùng tham số khởi tạo `(2.0f, 2.0f, 0.04f)`. Với mẫu hợp lệ, firmware cập nhật hai ước lượng. Ở mẫu đầu tiên, sai số ước lượng được đặt lớn để giá trị khởi đầu nhanh tiến sát số đo nhận được. [Khởi tạo bộ lọc](../adht-weather-firmware/src/sensors/sensor_manager.cpp#L17)

Trích nguyên văn từ [sensor_manager.cpp, dòng 148](../adht-weather-firmware/src/sensors/sensor_manager.cpp#L148).

```cpp
        if (!isnan(rawTemp) && !isnan(rawHumi)) {
            if (!kalmanSeeded) {
                // Prime initial estimate error so sample 1 snaps straight to real ambient value
                tempFilter.setEstimateError(10000.0f);
                humiFilter.setEstimateError(10000.0f);
            }

            float filteredTemp = tempFilter.updateEstimate(rawTemp);
            float filteredHumi = humiFilter.updateEstimate(rawHumi);

            if (!kalmanSeeded) {
                tempFilter.setEstimateError(2.0f);
                humiFilter.setEstimateError(2.0f);
                kalmanSeeded = true;
            }
```

Thư viện tính hệ số Kalman từ sai số ước lượng và sai số đo, sau đó điều chỉnh ước lượng trước đó theo chênh lệch với mẫu mới. Khi hệ số lớn, giá trị bám nhanh vào mẫu. Khi hệ số nhỏ, tác động của mẫu mới giảm và đường số đo mượt hơn. Công thức cụ thể trong thư viện đang đi kèm repo được giữ dưới đây.

Trích nguyên văn từ [SimpleKalmanFilter.cpp, dòng 18](../adht-weather-firmware/lib/SimpleKalmanFilter-master/src/SimpleKalmanFilter.cpp#L18).

```cpp
float SimpleKalmanFilter::updateEstimate(float mea)
{
  _kalman_gain = _err_estimate/(_err_estimate + _err_measure);
  _current_estimate = _last_estimate + _kalman_gain * (mea - _last_estimate);
  _err_estimate =  (1.0f - _kalman_gain)*_err_estimate + fabsf(_last_estimate-_current_estimate)*_q;
  _last_estimate=_current_estimate;

  return _current_estimate;
```

**Đánh giá.** Bộ lọc hữu ích để giảm dao động của nhiệt độ và độ ẩm trên Dashboard hoặc OLED. Khả năng làm mượt đi kèm độ trễ khi môi trường thay đổi nhanh. Các tham số hiện là giá trị cố định, cần so sánh chuỗi dữ liệu thô, dữ liệu đã lọc và thiết bị tham chiếu để đánh giá. Độ chính xác tuyệt đối còn phụ thuộc đặc tính DHT11 và hiệu chuẩn. Cảnh báo nhiệt độ, độ ẩm tại trạm dùng chính số đã lọc nên cũng chịu ảnh hưởng của độ trễ lọc.

## 9. Kiểm tra chất lượng số đo và phát hiện lỗi cảm biến

DHT11 được đọc theo mốc 2.500 ms. Firmware chấp nhận mẫu khi cả nhiệt độ và độ ẩm đều vượt qua kiểm tra `isnan`. Giá trị sau lọc được giới hạn trong miền dữ liệu mà backend tiếp nhận. Nếu liên tục chưa có mẫu hợp lệ trong ít nhất 15 giây, `dht_ok` chuyển thành `false`. Khi có mẫu tốt, giá trị và trạng thái được cập nhật trở lại. `has_valid_dht` cho biết đã từng có mẫu hợp lệ từ khi khởi động. [Chu kỳ và kiểm tra mẫu](../adht-weather-firmware/src/sensors/sensor_manager.cpp#L138) · [Xử lý mẫu lỗi](../adht-weather-firmware/src/sensors/sensor_manager.cpp#L189) · [Các cờ chất lượng](../adht-weather-firmware/src/types.h#L7)

Task mạng dùng `DhtFaultTracker` để chỉ phát sự kiện khi trạng thái lỗi đổi. Theo dõi chuyển trạng thái được thực hiện ngay cả lúc MQTT ngắt kết nối, rồi sự kiện được đưa vào hàng đợi để phát sau.

Trích nguyên văn từ [dht_fault_tracker.h, dòng 9](../adht-weather-firmware/src/network/dht_fault_tracker.h#L9).

```cpp
    bool observe(bool dhtFault) {
        if (dhtFault == lastObservedDhtFault) {
            return false;
        }
        lastObservedDhtFault = dhtFault;
        return true;
    }
```

Task mạng chuyển sự thay đổi này thành `SENSOR_FAULT` hoặc `SENSOR_RECOVERED`, đồng thời cập nhật thông tin sức khỏe cho status. Cách xử lý này tránh tạo một sự kiện lỗi mới ở mọi vòng lặp 50 ms. [Nơi sử dụng tracker](../adht-weather-firmware/src/main.cpp#L277)

**Đánh giá.** Firmware đã biểu diễn được tình trạng dữ liệu và độ trễ phát hiện lỗi. Việc giữ mẫu gần nhất khi một lượt đọc thất bại giúp tránh nhảy số đột ngột, nhưng bên nhận phải dùng cờ chất lượng để biết mẫu còn hợp lệ. Mức 15 giây là đánh đổi giữa chịu được lỗi đọc thoáng qua và phát hiện nhanh. Khi DHT mất hẳn, việc tăng `dht_expected_count` trong mỗi lượt đọc dự kiến còn giúp đánh giá độ phủ của bản ghi phút.

## 10. Quy đổi xung, hiệu chuẩn và cửa sổ trượt

### 10.1. Lượng mưa và cường độ mưa

Mỗi lần lật gàu được quy đổi thành một độ sâu mưa dựa trên thể tích gàu và diện tích phễu. Mã hiện dùng 7,5 ml và 9.498 mm², tương đương khoảng 0,790 mm cho một xung. Tổng lượng mưa của phiên được tăng bằng số xung nhân với hệ số đó. Cường độ mưa được tính từ số xung còn trong cửa sổ 180 giây, rồi quy đổi sang mm/h. [Hệ số hiệu chuẩn](../adht-weather-firmware/src/config.h#L27) · [Quy đổi mỗi xung](../adht-weather-firmware/src/sensors/sensor_manager.cpp#L46)

Trích nguyên văn từ [sensor_manager.cpp, dòng 269](../adht-weather-firmware/src/sensors/sensor_manager.cpp#L269).

```cpp
    uint8_t tipsInWindow = pruneAndCountRainTips(now);
    float rateMmPerHour = (static_cast<float>(tipsInWindow) * mmPerPulse) *
                          (3600.0f / static_cast<float>(RAIN_TIMEOUT_SEC));
    portENTER_CRITICAL(&dataMux);
    currentData.rain_rate = rateMmPerHour;
    portEXIT_CRITICAL(&dataMux);
```

Mảng thời điểm mưa có tối đa 64 phần tử. Vị trí ghi quay vòng, còn bước loại cũ kiểm tra phần tử sớm nhất và bỏ dần những xung đã ra khỏi cửa sổ. Khi hết xung còn hiệu lực, cường độ tự về 0. [Ghi và loại xung cũ](../adht-weather-firmware/src/sensors/sensor_manager.cpp#L314)

**Đánh giá.** Tổng mưa và cường độ phản ánh hai khía cạnh khác nhau. Độ phân giải của phép đo phụ thuộc thể tích một lần lật, nên ở mưa nhỏ số đo có thể tăng theo bước khá lớn. Giới hạn 64 timestamp làm cửa sổ đạt trần nếu nhận nhiều xung hợp lệ hơn sức chứa. Với hệ số hiện tại, trần số đếm tương đương khoảng 1.011 mm/h theo công thức cửa sổ. Ví dụ, 10 lần lật trong 180 giây cho cường độ khoảng `10 × 0,790 × 3600 / 180 = 158 mm/h`, còn tổng mưa tăng khoảng 7,90 mm. `rain_total` là tổng trong phiên chạy và có thể bị reset, nên phía lưu lịch sử cần chú ý mốc boot và reset.

### 10.2. Tốc độ gió và gió giật

Firmware lấy số xung trong khoảng lấy mẫu thực tế, nhân với chu vi chong chóng và hệ số hiệu chuẩn 2,5. Khoảng thời gian được đo bằng `millis()` thay vì giả định luôn đúng 5 giây.

Trích nguyên văn từ [sensor_manager.cpp, dòng 203](../adht-weather-firmware/src/sensors/sensor_manager.cpp#L203).

```cpp
    // 2. Calculate Wind Speed every WIND_SAMPLE_PERIOD_SEC (5s)
    if (now - lastWindCalcTime >= (WIND_SAMPLE_PERIOD_SEC * 1000)) {
        float elapsedSec = (now - lastWindCalcTime) / 1000.0f;
        lastWindCalcTime = now;

        uint32_t pulses = 0;
        portENTER_CRITICAL(&isrMux);
        pulses = windPulseCount;
        windPulseCount = 0;
        portEXIT_CRITICAL(&isrMux);

        // Distance = pulses * circumference; Speed = distance / time
        float speed = ((pulses * circumferenceWind) / elapsedSec) * WIND_CALIBRATION_FACTOR;
```

Mỗi mẫu tốc độ đi vào mảng vòng 120 phần tử. Quét mảng để lấy giá trị lớn nhất tạo ra `wind_max`, tương ứng khoảng 10 phút nếu mỗi mẫu cách nhau 5 giây. Dung lượng nhỏ khiến chi phí quét 120 phần tử theo mỗi lượt tính chấp nhận được. [Cửa sổ gió giật](../adht-weather-firmware/src/sensors/sensor_manager.cpp#L229)

**Đánh giá.** Dùng thời gian thực tế giúp phép tính thích nghi với việc task được chạy muộn. Độ đúng của hệ số khí động học cần được đối chiếu với thiết bị đo gió tham chiếu. Cửa sổ gió giật được quản lý theo số mẫu, nên khi việc lấy mẫu bị trễ nhiều, 120 mẫu có thể phủ khoảng dài hơn 10 phút. Đơn vị trong firmware là m/s, phù hợp với trường `wind_speed` của bản tin MQTT. [Thông số cơ khí và hệ số](../adht-weather-firmware/src/config.h#L33) · [Đơn vị số đo](../adht-weather-firmware/src/types.h#L12)

## 11. Bộ tích lũy bản ghi phút và triển khai bằng cờ tính năng

Mỗi cửa sổ phút thu thập tổng, số mẫu hợp lệ, min, max và giá trị gần nhất của nhiệt độ, độ ẩm và gió. Mưa được biểu diễn bằng bộ đếm xung đầu và cuối cửa sổ, có `rain_reset_epoch` để nhận biết reset. Bản ghi còn có thời gian uptime, thời gian UTC khi đồng bộ và số thứ tự cửa sổ. [Cấu trúc bản ghi phút](../adht-weather-firmware/src/types.h#L84) · [Tích lũy mẫu DHT](../adht-weather-firmware/src/sensors/sensor_manager.cpp#L172)

Trích nguyên văn từ [sensor_manager.cpp, dòng 86](../adht-weather-firmware/src/sensors/sensor_manager.cpp#L86).

```cpp
void SensorManager::finalizeActiveMinuteWindow(uint32_t nowMs) {
    activeMinute.uptime_end_ms = nowMs;
    activeMinute.epoch_end_sec = static_cast<int64_t>(time(nullptr));
    activeMinute.clock_synchronized =
        (activeMinute.epoch_start_sec >= 1700000000LL &&
         activeMinute.epoch_end_sec > activeMinute.epoch_start_sec);
    activeMinute.window_sequence = ++minuteSequence;
    activeMinute.tip_count_end = rainTipCounter;

    portENTER_CRITICAL(&dataMux);
    pendingMinute = activeMinute;
    hasPendingMinute = true;
    portEXIT_CRITICAL(&dataMux);

    resetActiveMinuteWindow(nowMs);
```

Giữ tổng và số mẫu cho phép phía sau tính trung bình có trọng số bằng `sum / count`. Độ phủ có thể được đánh giá bằng số lượt đọc hợp lệ so với số lượt đã thử, cùng thời gian cửa sổ. Cửa sổ được đóng khi đủ thời gian trôi qua, nên ranh giới phụ thuộc thời gian chạy của thiết bị. [Đóng cửa sổ](../adht-weather-firmware/src/sensors/sensor_manager.cpp#L276) · [JSON v2 và quality](../adht-weather-firmware/src/network/mqtt_manager.cpp#L199)

**Đánh giá.** Tổng hợp tại trạm giảm lượng dữ liệu cần dùng cho lịch sử, đồng thời giữ được thống kê quan trọng. Bộ đệm `pendingMinute` hiện chỉ chứa một cửa sổ chờ, nên cửa sổ cũ có thể bị thay nếu task mạng chưa lấy kịp. Luồng publish phút v2 và live lease đều nằm sau cờ tính năng mặc định bằng 0 trong `config.h`. Cần xem cấu hình build của bản firmware cụ thể để biết có bật hay chưa. [Bộ đệm bản ghi chờ](../adht-weather-firmware/src/sensors/sensor_manager.h#L58) · [Cờ tính năng](../adht-weather-firmware/src/config.h#L92) · [Điểm gọi publish v2](../adht-weather-firmware/src/main.cpp#L298)

Live lease là thời hạn cho phép gửi dữ liệu trực tiếp khi có người xem. Khi bật gate, firmware dùng phiên bản lease và TTL có giới hạn để bỏ yêu cầu cũ, rồi dừng live khi lease hết hạn. Đây là cơ chế giảm lưu lượng theo nhu cầu xem. [Xử lý live lease](../adht-weather-firmware/src/network/mqtt_manager.cpp#L429)

## 12. Máy trạng thái Wi-Fi, provisioning và phục hồi kết nối

`WifiManager` có hai chế độ `STA` và `PROVISIONING`. Khi đã có thông tin Wi-Fi hợp lệ trong NVS, thiết bị vào STA. Khi chưa có, thiết bị mở AP để cấu hình. Người dùng cũng có thể yêu cầu mở portal bằng cách giữ SET rồi thả. [Khai báo máy trạng thái](../adht-weather-firmware/src/network/wifi_manager.h#L25) · [Khởi động Wi-Fi](../adht-weather-firmware/src/network/wifi_manager.cpp#L42)

Kết nối Wi-Fi thất bại được thử lại theo backoff nhân đôi, từ 5 giây đến tối đa 45 giây. Khi đã kết nối, backoff được đặt lại về mức đầu.

Trích nguyên văn từ [wifi_manager.cpp, dòng 276](../adht-weather-firmware/src/network/wifi_manager.cpp#L276).

```cpp
    if (static_cast<uint32_t>(now - lastReconnectAttemptMs) >= backoffMs) {
        lastReconnectAttemptMs = now;
        Serial.printf("[WiFi] STA disconnected (status=%d); retrying in %lu ms...\n",
                      static_cast<int>(currentStatus), static_cast<unsigned long>(backoffMs));
        WiFi.disconnect(false);
        WiFi.begin(activeSsid.c_str(), activePassword.c_str());
        backoffMs = (backoffMs * 2 <= WIFI_BACKOFF_MAX_MS) ? (backoffMs * 2) : WIFI_BACKOFF_MAX_MS;
    }
```

Portal dùng AP có SSID theo thiết bị, mật khẩu ngẫu nhiên 10 ký tự, DNS và WebServer. Mật khẩu được hiện trên OLED. Luồng lưu thử Wi-Fi mới tối đa 15 giây trước khi gọi lưu NVS, và có đường hủy để trở về Wi-Fi đã lưu. Nếu đã có Wi-Fi cũ, portal có timeout 5 phút để trở về STA. [Tạo AP](../adht-weather-firmware/src/network/wifi_manager.cpp#L65) · [Thử Wi-Fi mới](../adht-weather-firmware/src/network/wifi_manager.cpp#L182) · [Lưu và timeout portal](../adht-weather-firmware/src/network/wifi_manager.cpp#L200)

MQTT có cơ chế phục hồi riêng. `MqttManager::loop()` kiểm tra kết nối và thử reconnect sau khoảng hơn 5 giây kể từ lần thử trước. Sau khi kết nối lại, firmware phát status online, đăng ký lại command/config/live và phát dữ liệu còn chờ. [Vòng lặp reconnect MQTT](../adht-weather-firmware/src/network/mqtt_manager.cpp#L102)

**Đánh giá.** Tách hai tầng phục hồi giúp xử lý được cả mất Wi-Fi lẫn broker gián đoạn. Backoff Wi-Fi giảm số lần thử liên tục trong thời gian mạng lỗi. MQTT dùng khoảng thử cố định, nên nhiều trạm khởi động cùng lúc vẫn có thể thử kết nối đồng thời. Trong bước thử Wi-Fi mới, task mạng có vòng chờ hữu hạn và vẫn nhường CPU mỗi 100 ms. Các task cảm biến, hiển thị và cảnh báo tiếp tục có cơ hội chạy, còn đường xử lý MQTT của cùng task bị chậm trong khoảng thử đó.

## 13. MQTT qua TLS, kiểm tra CA và đồng bộ SNTP

Firmware cấp root CA cho `WiFiClientSecure` và đặt giới hạn thời gian cho TCP, TLS handshake và MQTT socket.

Trích nguyên văn từ [mqtt_manager.cpp, dòng 41](../adht-weather-firmware/src/network/mqtt_manager.cpp#L41).

```cpp
    // Verify broker TLS certificate chain and hostname against embedded Root CAs
    secureClient.setCACert(MQTT_ROOT_CA);
    secureClient.setConnectionTimeout(5000);  // 5s TCP connect timeout
    secureClient.setHandshakeTimeout(10);     // 10s TLS handshake timeout

    mqttClient.setServer(MQTT_BROKER_HOST, MQTT_BROKER_PORT);
    mqttClient.setCallback(staticCallback);
    mqttClient.setBufferSize(1152);
    mqttClient.setSocketTimeout(5);           // 5s MQTT socket timeout
```

Khi Wi-Fi vừa kết nối, `configTime(0, 0, ...)` cấu hình ba máy chủ thời gian. Trước khi kết nối MQTT, firmware kiểm tra đồng hồ đã vượt một mốc epoch hợp lý hay chưa. Nếu chưa, nó chờ các lượt sau để SNTP đồng bộ. Đồng hồ có ý nghĩa đối với kiểm tra thời hạn chứng chỉ, timestamp bản tin và thời hạn lệnh. [Đồng bộ SNTP](../adht-weather-firmware/src/network/wifi_manager.cpp#L262) · [Chờ đồng hồ trước TLS](../adht-weather-firmware/src/network/mqtt_manager.cpp#L60)

TLS mã hóa đường truyền và xác minh máy chủ theo cấu hình CA của client. Với cơ chế hiện tại, trạm kết nối MQTT bằng tài khoản và mật khẩu trên kênh TLS. Việc giới hạn topic cho từng tài khoản còn phụ thuộc ACL phía broker. [CA trong firmware](../adht-weather-firmware/src/network/mqtt_ca_cert.h) · [Cơ chế xác minh máy chủ ESP-TLS](https://docs.espressif.com/projects/esp-idf/en/stable/esp32/api-reference/protocols/esp_tls.html#tls-server-verification)

**Đánh giá.** Chờ giờ hợp lệ giúp tránh dùng đồng hồ khởi động sai khi kiểm tra chứng chỉ. Điều kiện epoch hiện kiểm tra một mốc tối thiểu, nên vẫn cần quan sát độ chính xác và sự thay đổi đồng hồ trong vận hành thực tế. Các timeout giới hạn thời gian chờ ở từng thao tác, nhưng tổng một lần reconnect còn gồm nhiều bước. Root CA nhúng trong firmware và tài khoản broker cần có quy trình cập nhật khi thay đổi hoặc hết hiệu lực.

## 14. Topic theo trạm, JSON và định danh phiên chạy

Các topic được xây từ `DEVICE_ID`, như `adht/weather/{device_id}/telemetry`, `/command`, `/config`, `/ack`, `/status` và `/events`. Trạm chỉ đăng ký command, config và live tương ứng với định danh của mình. Khi nhận command hoặc config, firmware kiểm tra topic, parse JSON theo chiều dài payload và kiểm tra `deployment_id` nếu trường đó được gửi. [Khai báo topic](../adht-weather-firmware/src/config.h#L72) · [Nhận JSON và kiểm tra deployment](../adht-weather-firmware/src/network/mqtt_manager.cpp#L338)

Mỗi lần khởi động tạo một `boot_id` từ hai giá trị ngẫu nhiên và tăng `boot_counter` qua NVS. Telemetry có số thứ tự và `sample_id`, còn sự kiện có `event_id`. Các trường này giúp backend nhận biết bản tin lặp, phiên cũ và thứ tự trong một phiên.

Trích nguyên văn từ [mqtt_manager.cpp, dòng 147](../adht-weather-firmware/src/network/mqtt_manager.cpp#L147).

```cpp
    JsonDocument doc;
    doc["device_id"] = DEVICE_ID;
    doc["boot_id"] = bootId;
    doc["sequence"] = telemetrySequence;
    time_t nowEpoch = time(nullptr);
    if (nowEpoch >= 1700000000L) {
        doc["timestamp"] = static_cast<int64_t>(nowEpoch);
    }
    char sampleId[64];
    snprintf(sampleId, sizeof(sampleId), "%s:%s:%lu",
             DEVICE_ID, bootId, static_cast<unsigned long>(telemetrySequence));
    doc["sample_id"] = sampleId;
```

Status được phát retained để subscriber mới có thể lấy trạng thái gần nhất. LWT được đăng ký với broker ở QoS 1 và retained để báo offline khi broker nhận ra kết nối bị mất bất thường. MQTT publish thông thường của thư viện PubSubClient 2.8 dùng QoS 0. Trạm yêu cầu QoS 1 khi subscribe các topic lệnh. [LWT và subscribe](../adht-weather-firmware/src/network/mqtt_manager.cpp#L73) · [Retained status](../adht-weather-firmware/src/network/mqtt_manager.cpp#L465) · [Giới hạn PubSubClient](https://github.com/knolleary/pubsubclient/tree/v2.8)

**Đánh giá.** Topic và metadata tạo nền tảng cho định tuyến nhiều trạm và chống ghi trùng ở backend. LWT có độ trễ phát hiện kết nối và retained status là trạng thái gần nhất broker giữ, nên trạng thái cần được đọc cùng timestamp, boot và tình trạng cảm biến. Chống trùng cần sự phối hợp của bên nhận. Trường deployment đang được kiểm tra khi có giá trị, còn một số bản tin cũ thiếu trường vẫn được tiếp nhận theo đường tương thích.

## 15. Hàng đợi vòng trong RAM và phát bù có giới hạn

`MqttBacklogQueue` là FIFO dạng vòng với mảng cấp sẵn. Mỗi phần tử giữ topic, payload và cờ retain. Khi đầy, phần tử mới ghi đè mục cũ nhất. Thuật toán dùng chỉ số đầu và số phần tử nên thao tác thêm/lấy không cần dịch cả mảng. [Cài đặt hàng đợi](../adht-weather-firmware/src/network/mqtt_backlog.h#L9)

Trích nguyên văn từ [mqtt_manager.h, dòng 37](../adht-weather-firmware/src/network/mqtt_manager.h#L37).

```cpp
    static constexpr size_t TELEMETRY_BACKLOG_CAPACITY = 12;
    static constexpr size_t TELEMETRY_PAYLOAD_MAX_BYTES = 896;
    using BacklogQueue = MqttBacklogQueue<TELEMETRY_BACKLOG_CAPACITY, TELEMETRY_PAYLOAD_MAX_BYTES>;
```

Với 12 mục, payload tối đa 896 byte và topic 72 byte, riêng phần mảng của backlog cần khoảng 11,6 KB RAM, trước khi tính các trường quản lý và căn chỉnh cấu trúc. `flushBacklog()` ưu tiên status đang chờ và gửi tối đa hai mục FIFO mỗi lượt. ACK dùng đường riêng cũng được giới hạn hai bản tin mỗi lượt phát. Cách chia lượt giúp vòng xử lý mạng có cơ hội tiếp tục làm các công việc khác. [Phát backlog](../adht-weather-firmware/src/network/mqtt_manager.cpp#L127) · [Phát ACK chờ](../adht-weather-firmware/src/network/mqtt_manager.cpp#L285)

Đối với sự kiện lỗi và hồi phục DHT, nếu còn backlog, sự kiện mới cũng được xếp hàng. Bản JSON đã tạo được giữ nguyên nên `event_id` và số thứ tự vẫn khớp lúc phát lại. Status chỉ cần giữ một payload mới nhất trong ô riêng. [Xếp sự kiện theo FIFO](../adht-weather-firmware/src/network/mqtt_manager.cpp#L498) · [Ô status đang chờ](../adht-weather-firmware/src/network/mqtt_manager.cpp#L487)

**Đánh giá.** Dung lượng cố định giúp kiểm soát RAM, nhưng khả năng giữ dữ liệu phụ thuộc từng đường gọi. `publishTelemetry()` có nhánh xếp hàng khi offline, còn vòng `taskNetwork()` hiện chỉ gọi hàm đó khi MQTT đang kết nối. Vì vậy, khoảng mất mạng hoàn toàn có thể thiếu các snapshot live chưa từng được tạo thành bản tin. Publish v2, khi được bật, vẫn có đường đưa bản ghi vào backlog khi mất mạng. Các bản đã xếp hàng cũng có thể mất khi đầy hoặc mất điện. Với publish QoS 0, kết quả thành công của API chưa cung cấp xác nhận backend đã ghi database. [Điều kiện gọi telemetry live](../adht-weather-firmware/src/main.cpp#L289) · [Nhánh backlog của telemetry](../adht-weather-firmware/src/network/mqtt_manager.cpp#L171) · [Nhánh v2](../adht-weather-firmware/src/network/mqtt_manager.cpp#L268)

## 16. NVS, CRC-32, đọc kiểm tra sau ghi và dữ liệu cũ

`StorageManager` mở ba namespace NVS cho cấu hình, Wi-Fi và thao tác điều khiển. Preferences dùng NVS trong flash để giữ dữ liệu qua lần reset. Cấu hình chính là một bản ghi có magic/version, `SystemConfig` và CRC-32. Wi-Fi cũng có version, SSID, password và CRC. [Namespace NVS](../adht-weather-firmware/src/storage/storage_manager.cpp#L10) · [Định dạng bản ghi](../adht-weather-firmware/src/types.h#L31) · [Preferences của Espressif](https://docs.espressif.com/projects/arduino-esp32/en/latest/libraries/preferences.html)

Sau khi ghi cấu hình bằng `putBytes()`, mã đọc lại để kiểm tra kích thước, magic, CRC và phiên bản cấu hình.

Trích nguyên văn từ [storage_manager.cpp, dòng 157](../adht-weather-firmware/src/storage/storage_manager.cpp#L157).

```cpp
    // Read-back verification before declaring NVS persistence successful
    SystemConfigNvsRecord verifyRec;
    size_t verifyLen = prefs.getBytes("cfg_rec", &verifyRec, sizeof(verifyRec));
    if (verifyLen != sizeof(verifyRec) ||
        verifyRec.magic != SystemConfigNvsRecord::MAGIC_VERSION ||
        verifyRec.crc32 != computeConfigCrc(verifyRec) ||
        verifyRec.config.version != cfg.version) {
        return false;
    }
```

Trước khi áp dụng config vào RAM, `handleMqttConfig()` gọi `saveConfig()` và chỉ đi tiếp khi hàm trả thành công. Luồng này giúp trạng thái báo về app bám theo cấu hình đã qua kiểm tra ghi bền vững. Khi tải cấu hình, firmware ưu tiên bản ghi mới. Nếu bản ghi mới chưa hợp lệ, nó lấy các khóa cấu hình cũ với giá trị mặc định. [Thứ tự lưu và áp dụng](../adht-weather-firmware/src/main.cpp#L219) · [Tải config cũ](../adht-weather-firmware/src/storage/storage_manager.cpp#L124)

**Đánh giá.** CRC-32 phát hiện nhiều dạng sai khác byte của bản ghi, còn read-back kiểm tra lại kết quả ghi. Tính bí mật và xác thực nội dung cần cơ chế bảo vệ khác, như mã hóa NVS và kiểm soát truy cập vật lý khi có yêu cầu. Ghi một blob giúp gom các trường cấu hình liên quan, nhưng toàn chuỗi blob mới, khóa cũ và RAM gồm nhiều bước. Đường fallback sang khóa cũ và việc lưu cấu trúc nhị phân cũng cần được thử khi nâng version hoặc đổi layout struct. [Cách tính CRC](../adht-weather-firmware/src/storage/storage_manager.cpp#L109) · [NVS của Espressif](https://docs.espressif.com/projects/esp-idf/en/stable/esp32/api-reference/storage/nvs_flash.html)

Wi-Fi được đọc kiểm tra theo CRC rồi so sánh lại SSID và password sau khi ghi. Nhập sai Wi-Fi mới bị loại trước bước lưu. Nếu ghi flash đã được thực hiện rồi bước read-back thất bại, cần đánh giá trạng thái còn lại bằng kiểm thử mất điện hoặc lỗi flash tại các mốc cụ thể. [Lưu và kiểm tra Wi-Fi](../adht-weather-firmware/src/storage/storage_manager.cpp#L217)

## 17. Chống thực thi lệnh trùng, TTL và phiên bản cấu hình

### 17.1. Request ID và trạng thái trước/sau thực thi

Firmware dùng vùng NVS có 64 ô để ghi nhớ mã lệnh. Lệnh có mã mới được đánh dấu pending trước khi xử lý và applied sau khi xử lý. Bản ghi được giữ tối thiểu 3.900 giây theo điều kiện thời gian, dài hơn TTL backend tối đa được ghi trong chú thích mã. Nếu lệnh cũ đã applied, firmware trả lại kết quả. Nếu còn pending từ lần chạy trước, firmware trả `result_unknown` để backend biết kết quả còn cần đối soát.

Trích nguyên văn từ [main.cpp, dòng 80](../adht-weather-firmware/src/main.cpp#L80).

```cpp
    int priorState = storageMgr.commandRequestState(requestId);
    if (priorState == 2) {
        mqttMgr.publishOperationAck(requestId.c_str(), "command", "applied");
        return;
    }
    if (priorState == 1) {
        mqttMgr.publishOperationAck(requestId.c_str(), "command", "accepted", 0,
                                    "result_unknown", "Command was interrupted before its result was saved");
        return;
    }
```

**Đánh giá.** Ghi trạng thái trước thao tác hạn chế việc nhận lặp rồi bật còi hoặc reset nhiều lần. Mất điện giữa bước đánh dấu và thực thi, hoặc giữa thực thi và ghi kết quả, tạo ra trạng thái chưa xác định. Giao thức đã có cách biểu diễn trường hợp này. Khi 64 ô chưa hết hạn đều bận, mã từ chối ghi mã mới thay vì tự đẩy mã còn hiệu lực ra ngoài. Lệnh cũ thiếu `request_id` vẫn đi qua đường tương thích, nên lợi ích chống trùng đầy đủ phụ thuộc backend gửi mã. [Bộ nhớ mã lệnh và thời hạn](../adht-weather-firmware/src/storage/storage_manager.cpp#L24) · [Giới hạn số ô](../adht-weather-firmware/src/storage/storage_manager.h#L30)

### 17.2. TTL và kiểm tra dữ liệu đầu vào

`isIsoExpired()` so thời gian hiện tại với `expires_at` khi parse được và đồng hồ đã vượt mốc tối thiểu. Danh sách lệnh được giới hạn ở `buzzer`, `led`, `reset`, `reboot` và `reset_rain`. Thời gian bật còi được giới hạn từ 50 ms đến 10 giây. Các ngưỡng config được kiểm tra sau khi hợp nhất patch. [Kiểm tra TTL](../adht-weather-firmware/src/main.cpp#L56) · [Danh sách lệnh và thời gian còi](../adht-weather-firmware/src/main.cpp#L90) · [Kiểm tra miền config](../adht-weather-firmware/src/main.cpp#L209)

**Đánh giá.** TTL giảm nguy cơ thực thi một lệnh đã nằm chờ quá lâu. Nhánh thời gian hiện tại chủ động bỏ qua việc kết luận hết hạn khi đồng hồ chưa sẵn sàng hoặc chuỗi thời hạn chưa parse được. Vì vậy, backend cần gửi đúng định dạng thời hạn và kiểm soát thời gian của lệnh trước khi publish. Việc giới hạn giá trị tại cả backend và firmware giúp ngăn dữ liệu lỗi lan tới phần cứng.

### 17.3. Phiên bản cấu hình và cập nhật từng phần

Config có trường `version`. Phiên bản thấp hơn bị từ chối. Cùng phiên bản và cùng nội dung nhận lại ACK applied, còn cùng phiên bản nhưng khác nội dung bị báo `version_conflict`. Phiên bản mới được hợp nhất, kiểm tra, lưu NVS rồi cập nhật RAM. Cơ chế này phù hợp với việc backend retry cùng một yêu cầu. [Kiểm tra version và nội dung](../adht-weather-firmware/src/main.cpp#L178)

**Đánh giá.** Version ngăn yêu cầu cũ ghi đè config mới khi bản tin đến chậm hoặc lặp. Patch `has_*` giúp thay một vài trường mà vẫn bảo toàn các giá trị khác. Đường nhận hiện vẫn hỗ trợ patch thiếu version, nên backend cần luôn cấp version để tận dụng đầy đủ cơ chế quản lý thứ tự.

## 18. ACK được lưu bền vững và phát lại sau reconnect

ACK có `request_id`, `device_id`, `deployment_id`, `boot_id`, loại thao tác, trạng thái và thông tin lỗi khi có. Firmware thử lưu JSON ACK vào một trong tám ô NVS trước khi phát. Nếu queue NVS đầy hoặc lỗi ghi, nó thử publish trực tiếp hoặc giữ trong backlog RAM khi cần. [Định dạng và lưu ACK](../adht-weather-firmware/src/network/mqtt_manager.cpp#L297) · [Số ô ACK](../adht-weather-firmware/src/storage/storage_manager.h#L20)

Trích nguyên văn từ [mqtt_manager.cpp, dòng 285](../adht-weather-firmware/src/network/mqtt_manager.cpp#L285).

```cpp
void MqttManager::flushPendingAcks() {
    if (!mqttClient.connected()) return;
    size_t sent = 0;
    for (size_t i = 0; i < StorageManager::ACK_SLOTS && sent < 2; ++i) {
        String payload = storageMgr.pendingAck(i);
        if (payload.isEmpty()) continue;
        if (!mqttClient.publish(TOPIC_ACK, payload.c_str())) break;
        storageMgr.clearPendingAck(i);
        sent++;
    }
```

Mỗi lượt phát tối đa hai ACK đang chờ. Bản ghi NVS được xóa khi `publish()` trả thành công. Giữ ACK trong NVS giúp nó còn tồn tại qua reset ở giai đoạn trước khi được phát thành công theo kết quả API.

**Đánh giá.** Việc lưu ACK và mã lệnh tạo cơ sở cho đối soát giữa app, backend và trạm. Với transport publish QoS 0 hiện tại, ACK có thể bị xóa khỏi NVS sau khi API chấp nhận gửi mà backend chưa thực sự nhận. Nếu yêu cầu bảo đảm đầu cuối cao hơn, cần thiết kế thêm xác nhận từ backend hoặc transport phù hợp. Cấu hình đã qua lưu NVS và lệnh bật còi đã được lên lịch là hai kiểu kết quả khác nhau cần trình bày đúng khi giải thích trạng thái ACK.

## 19. Cảnh báo cục bộ, một task sở hữu GPIO và quản lý OLED

### 19.1. Cảnh báo hoạt động tại trạm

Task cảnh báo lấy snapshot số đo và cấu hình rồi so ngưỡng. Các phép so nhiệt độ và độ ẩm yêu cầu `has_valid_dht` và `dht_ok`. Khi bật `auto_warning`, firmware chọn thông báo theo thứ tự nhiệt độ cao, nhiệt độ thấp, gió mạnh, mưa lớn và độ ẩm cao. Chuỗi `else if` chọn một thông báo ưu tiên khi nhiều điều kiện cùng đúng. [Luồng quyết định cảnh báo](../adht-weather-firmware/src/main.cpp#L432)

Còi và LED được cập nhật tập trung trong `taskAlert()` sau bước khởi tạo GPIO. Lệnh MQTT chủ yếu ghi cờ và thời điểm, còn task này tổng hợp cảnh báo tự động, điều khiển thủ công và snooze thành đầu ra.

Trích nguyên văn từ [main.cpp, dòng 502](../adht-weather-firmware/src/main.cpp#L502).

```cpp
        // Alarm Snooze check (wrap-safe): suppress buzzer while snoozed
        if (snoozeActive && static_cast<uint32_t>(now - snoozeStartMs) >= ALARM_SNOOZE_DURATION_MS) {
            snoozeActive = false;
        }
        bool isAlarmSnoozed = snoozeActive;
        bool buzzerOut = buzzerManualOn || (triggerAlarm && cfg.buzzer_enabled && alarmPulseOn && !isAlarmSnoozed);
        bool ledOut = triggerAlarm ? alarmPulseOn : (ledOverride ? ledManualState : false);

        digitalWrite(PIN_BUZZER, buzzerOut ? HIGH : LOW);
        digitalWrite(PIN_LED, ledOut ? LED_ON_LEVEL : LED_OFF_LEVEL);

        vTaskDelay(pdMS_TO_TICKS(50));
```

**Đánh giá.** Tập trung quyết định đầu ra giúp quy tắc ưu tiên được nhìn thấy tại một nơi. Snooze chỉ chặn nhánh còi cảnh báo tự động, còn lệnh còi thủ công vẫn có thể phát. Khi trạm mất mạng, logic so ngưỡng và đầu ra vẫn nằm trong firmware để tiếp tục hoạt động. Cảnh báo cục bộ hiện so trực tiếp với ngưỡng, nên số đo dao động quanh ngưỡng có thể làm trạng thái thay đổi liên tiếp. Nếu quan sát thấy hiện tượng đó, có thể bổ sung hysteresis hoặc điều kiện duy trì sau khi đo hành vi thực tế.

### 19.2. Quản lý vòng đời hiển thị

OLED có timeout I2C 50 ms và cờ khởi tạo thành công. Nếu khởi tạo màn hình lỗi, đường cập nhật hiển thị trả về sớm để các phần khác tiếp tục chạy. Khi không có tương tác trong 2 phút, màn hình tắt. Sau 10 phút ngủ, màn hình thức 30 giây và xoay ba trang theo khoảng 10 giây. Cảnh báo đang hoạt động đánh thức màn hình. [Khởi tạo OLED](../adht-weather-firmware/src/display/oled_manager.cpp#L21) · [Chu kỳ ngủ/thức](../adht-weather-firmware/src/display/oled_manager.cpp#L271) · [Thông số hiển thị](../adht-weather-firmware/src/config.h#L126)

**Đánh giá.** Tắt màn hình khi không cần giúp giảm thời gian phát sáng và lưu lượng I2C trong lúc ngủ. Các biến trạng thái màn hình được bảo vệ bằng `oledMux`. Một số hàm đánh thức từ task nút vẫn gọi lệnh OLED ngoài khóa, trong khi task hiển thị cũng giao tiếp với thiết bị. Nếu cần tăng độ chắc chắn, có thể chuyển mọi lệnh I2C/OLED về một task và gửi yêu cầu hiển thị bằng cờ hoặc queue. Hiệu quả giảm burn-in và mức tiết kiệm điện cần được đo trên màn hình thực tế.

## 20. Task Watchdog và khả năng vận hành lâu dài

Firmware cấu hình timeout watchdog 30 giây và bật panic khi quá hạn theo nhánh ESP-IDF mới. Hai task đăng ký rõ trong ứng dụng là cảm biến và mạng. Mỗi task gọi reset watchdog khi vòng xử lý tiến triển. Nhánh ESP-IDF mới còn cấu hình giám sát idle của Core 0.

Trích nguyên văn từ [main.cpp, dòng 238](../adht-weather-firmware/src/main.cpp#L238).

```cpp
void taskSensors(void *pvParameters) {
    esp_task_wdt_add(NULL);

    while (1) {
        esp_task_wdt_reset();
        sensorMgr.update();
        vTaskDelay(pdMS_TO_TICKS(100));
    }
```

Task mạng feed watchdog trước và sau lượt xử lý Wi-Fi/MQTT. Trong lúc thử Wi-Fi mới, vòng chờ cũng feed watchdog và nhường CPU. Watchdog phát hiện task đã đăng ký không feed trong thời hạn, rồi hành vi sau đó phụ thuộc cấu hình panic và reset của bản build. [Cấu hình watchdog](../adht-weather-firmware/src/main.cpp#L38) · [Feed trong task mạng](../adht-weather-firmware/src/main.cpp#L251) · [Task Watchdog của Espressif](https://docs.espressif.com/projects/esp-idf/en/stable/esp32/api-reference/system/wdts.html)

**Đánh giá.** Watchdog là lớp phục hồi khi một đường chạy bị kẹt, đồng thời log giúp xác định điểm lỗi. Hai task display và alert hiện chưa có lời gọi đăng ký watchdog riêng trong mã ứng dụng. Một task vẫn feed đều nhưng xử lý sai nghiệp vụ cũng có thể vượt qua kiểm tra này. Độ ổn định dài hạn cần kiểm tra thêm heap, stack, số lần reconnect, lý do reset và số xung bị mất trong nhiều giờ hoặc nhiều ngày. Runbook hiện còn để kiểm thử soak trên board thật ở trạng thái chưa xác minh. [Mốc kiểm chứng vận hành](p08-runbooks.md#L99)

## 21. Kiểm soát bộ nhớ, log, cấu hình build và kiểm thử

Các buffer ký tự cho topic, JSON, mã lệnh và status có kích thước giới hạn. `snprintf()` được dùng để ghi vào buffer có truyền sức chứa. Publish v2 còn kiểm tra kích thước kết quả serialize. Mảng vòng dùng bộ nhớ cố định, trong khi `String`, `JsonDocument`, TLS và stack task vẫn có sử dụng bộ nhớ động. [Buffer MQTT](../adht-weather-firmware/src/network/mqtt_manager.h#L37) · [Kiểm tra serialize v2](../adht-weather-firmware/src/network/mqtt_manager.cpp#L268)

Log Serial chia theo module như `[WiFi]`, `[MQTT]`, `[COMMAND]`, `[STORAGE]` và `[WDT]`. Các thông tin `boot_id`, sequence, uptime và RSSI trong bản tin giúp đối chiếu log của trạm với backend khi xảy ra reconnect hoặc dữ liệu cũ. Thời gian log và mức chiếm đường Serial cần được tính đến khi đo độ trễ. [Metadata telemetry](../adht-weather-firmware/src/network/mqtt_manager.cpp#L144)

PlatformIO cố định phiên bản platform và một số thư viện mạng/JSON. Script `load_env.py` đưa cấu hình môi trường vào macro lúc biên dịch. Việc này thuận tiện cho build nhiều trạm. Thông tin đưa vào macro vẫn có mặt trong firmware đã biên dịch, nên quyền broker và cách bảo quản firmware cần phù hợp với môi trường triển khai. Các cờ build phải được kiểm tra trên bản firmware thực tế trước khi khẳng định minute log hoặc live lease đang chạy. [PlatformIO](../adht-weather-firmware/platformio.ini) · [Đọc cấu hình build](../adht-weather-firmware/load_env.py)

CI có build PlatformIO, chạy kiểm thử C++ cho DHT/backlog và chạy simulator. Trong lần lập tài liệu này, lệnh kiểm thử C++ hiện có được chạy lại thành công.

```text
All 4 firmware DHT transition & backlog tests passed.
```

Bốn ca tập trung vào lỗi/hồi phục DHT khi mất mạng và giữ định danh, thứ tự sự kiện sau publish lỗi. Bài test dùng `DhtFaultTracker` và queue thật với MQTT client mô phỏng, nên kết quả phản ánh phần logic được kiểm thử. TLS, NVS, IRQ trên bo mạch và mức sử dụng stack cần phép thử riêng. [Kiểm thử C++](../adht-weather-firmware/test/test_dht_transitions.cpp) · [Job firmware trong CI](../.github/workflows/ci-and-secret-scan.yml#L65)

## 22. Nhận xét tổng hợp để dùng trong báo cáo và thuyết trình

| Khía cạnh | Nhận xét từ mã nguồn | Bằng chứng nên bổ sung khi nghiệm thu |
| --- | --- | --- |
| Phân công xử lý | Bốn task có lõi và ưu tiên rõ, tách công việc mạng khỏi các task chính của trạm | Jitter chu kỳ đo, stack còn dư và phản ứng khi TLS chờ lâu |
| Thu thập số đo | ISR, debounce, Kalman và cửa sổ trượt đã kết hợp thành chuỗi xử lý | Đối chiếu cảm biến tham chiếu, nguồn xung và dữ liệu thô/đã lọc |
| Cấu hình | Patch, version, kiểm tra miền, CRC và read-back giúp kiểm soát việc áp dụng | Thử mất điện ở từng bước ghi và nâng cấp định dạng bản ghi |
| Điều khiển | Request ID và ACK giúp backend đối soát, kể cả trạng thái kết quả chưa rõ | Lệnh lặp, queue đầy, reset giữa thao tác và ACK bị gián đoạn |
| Mất mạng | Có reconnect Wi-Fi/MQTT, status pending và backlog giới hạn | Khoảng dữ liệu bị thiếu thực tế, phục hồi sau mất Wi-Fi và sau reboot |
| Cảnh báo và hiển thị | Ngưỡng được xử lý tại trạm, đầu ra có quy tắc ưu tiên và OLED có ngủ/thức | Biến động quanh ngưỡng, snooze, thao tác nút khi OLED cập nhật |
| Vận hành dài hạn | Có watchdog, log, giới hạn queue và CI | Soak test nhiều giờ/ngày, thống kê reset, heap, stack và số xung |

Khi trình bày, có thể đi theo một chuỗi thực tế. Xung cảm biến được ISR tiếp nhận và debounce, task cảm biến chuyển đổi và lọc số đo, task mạng tạo bản tin có định danh để gửi MQTT, còn task cảnh báo và OLED xử lý tại trạm. Lệnh từ backend đi chiều ngược lại, được kiểm tra mã, thời hạn và phiên bản, lưu trạng thái cần thiết rồi trả ACK. NVS, reconnect và watchdog hỗ trợ thiết bị khôi phục qua những loại sự cố khác nhau. Các phép thử phần cứng ở bảng trên cho biết mức hiệu quả đạt được khi trạm chạy ngoài thực tế.
