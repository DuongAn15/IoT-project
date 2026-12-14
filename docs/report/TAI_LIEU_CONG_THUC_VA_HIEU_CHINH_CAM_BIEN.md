# Tài liệu Công thức, Thông số & Hiệu chỉnh Cảm biến (Phục vụ Bảo vệ)

Tài liệu tổng hợp toàn bộ công thức tính toán, thông số cơ khí/điện tử thực tế, lý do lựa chọn tham số và quy trình hiệu chỉnh của trạm quan trắc thời tiết ADHT (`adht_weather_01`), đối chiếu trực tiếp với mã nguồn firmware và backend.

---

## 1. Bảng tổng hợp thông số cấu hình hiện tại

| Thành phần | Hằng số trong mã nguồn | Giá trị | Ý nghĩa & nguồn gốc |
| --- | --- | --- | --- |
| Phễu hứng mưa | `RAIN_FUNNEL_AREA_MM2` | `9498.0f` mm² | Phễu tròn đường kính trong 110 mm ($R = 55\text{ mm}$, $S = \pi R^2 \approx 9498\text{ mm}^2$) |
| Dung tích gầu mưa | `RAIN_BUCKET_ML` | `7.5f` ml/xung | Đo thực nghiệm: nhỏ giọt $60\text{ ml}$ nước $\rightarrow$ gầu lật $8$ lần ($60 / 8 = 7.5\text{ ml}$) |
| Hệ số mưa Backend | `RAIN_CALIBRATION_MM_PER_TIP['rain-bucket-v1']` | `0.78964` mm/xung | Đồng bộ công thức $(10^6 / 9498) \times 7.5 / 1000$ cho bản tin phút v2 |
| Chống dội xung mưa | `RAIN_DEBOUNCE_MS` | `400` ms | Lọc dội cơ khí reed switch & rung lắc sau mỗi lần lật gầu |
| Cửa sổ cường độ mưa | `RAIN_TIMEOUT_SEC` | `180` s | Cửa sổ trượt 3 phút (tối đa `64` xung) để tính `rain_rate` (mm/h) |
| Đường kính tâm gáo gió | `WIND_ANEMOMETER_D_MM` | `165.0f` mm | Đo thực tế từ tâm gáo qua trục sang tâm gáo đối diện ($\approx 16\text{–}17\text{ cm}$) |
| Số xung / vòng gió | — | `1` xung/vòng | Đĩa trục gắn 1 nam châm kích hoạt cảm biến |
| Hệ số khí động học gió | `WIND_CALIBRATION_FACTOR` | `2.5f` | Bù chênh lệch lực cản mặt lõm/lồi của 3 gáo bán cầu & ma sát bạc đạn |
| Chu kỳ tính tốc độ gió | `WIND_SAMPLE_PERIOD_SEC` | `5` s | Đếm xung mỗi 5 giây để tính `wind_speed` tức thời |
| Cửa sổ gió giật | `WIND_GUST_WINDOW_SAMPLES` | `120` mẫu | $120 \times 5\text{ s} = 600\text{ s}$ (10 phút) để lấy cực đại `wind_max` |
| Chống dội xung gió | `WIND_DEBOUNCE_MS` | `3` ms | Cho phép đo tốc độ gió tới $> 65\text{ m/s}$ vẫn lọc nhiễu cơ khí |
| Chu kỳ đọc DHT | `SENSOR_READ_INTERVAL_MS` | `2500` ms | Lớn hơn `MIN_INTERVAL = 2000 ms` của cảm biến DHT để tránh đọc lỗi |
| Timeout lỗi DHT | `DHT_ERROR_TIMEOUT_MS` | `15000` ms | Quá 15 giây không có mẫu hợp lệ $\rightarrow$ đánh dấu lỗi cảm biến |

**Tệp nguồn tham chiếu:**
- Firmware config: `adht-weather-firmware/src/config.h`
- Xử lý cảm biến: `adht-weather-firmware/src/sensors/sensor_manager.cpp`
- Quy đổi log phút v2 ở Backend: `adht-weather-backend/src/modules/telemetry/minute-log-v2.ts`

---

## 2. Nhiệt độ & Độ ẩm (DHT + Bộ lọc Kalman)

### 2.1. Chu kỳ lấy mẫu và kiểm tra hợp lệ
- Cảm biến được đọc mỗi `2500 ms` (`SENSOR_READ_INTERVAL_MS`), đảm bảo lớn hơn chu kỳ tối thiểu `2000 ms` của dòng DHT để không đọc trượt mẫu.
- Nếu giá trị đọc về là `NaN`, firmware giữ nguyên mẫu hợp lệ gần nhất trong tối đa `15000 ms` (`DHT_ERROR_TIMEOUT_MS`). Quá ngưỡng này mới bật cờ lỗi `dht_ok = false` và phát sự kiện `SENSOR_FAULT`.

### 2.2. Bộ lọc Kalman 1 chiều (`SimpleKalmanFilter`)
- Mẫu thô $(T_{\text{raw}}, H_{\text{raw}})$ đi qua hai bộ lọc Kalman độc lập cho nhiệt độ và độ ẩm nhằm làm mượt nhiễu nhảy bậc ($\pm 0.5\text{–}1^\circ\text{C}$ hoặc $\pm 2\%$) của cảm biến giá rẻ.
- **Kỹ thuật khởi tạo (`kalmanSeeded`):**
  - Ở lần đọc hợp lệ đầu tiên khi vừa bật nguồn, `estimateError` được đặt lớn (`10000.0f`) để hệ số Kalman Gain $K \approx 1$, giúp giá trị lọc **bám ngay** vào nhiệt độ/độ ẩm môi trường thực tế thay vì trôi từ `0`.
  - Ngay sau mẫu đầu tiên, `estimateError` được đưa về `2.0f` để ổn định khả năng lọc nhiễu về sau.
- Giá trị sau lọc được kẹp trong miền vật lý hợp lệ của Backend: nhiệt độ $[-40, 80]^\circ\text{C}$, độ ẩm $[0, 100]\%$.

### 2.3. Tổng hợp bản tin 1 phút (v2)
Trong mỗi cửa sổ 60 giây, firmware đếm `dht_expected_count`, `dht_valid_count` và tích lũy `min`, `max`, `sum`, `latest` để tính giá trị trung bình phút:
$$\bar{T} = \frac{\sum T_i}{N_{\text{valid}}}, \qquad \bar{H} = \frac{\sum H_i}{N_{\text{valid}}}$$

---

## 3. Lượng mưa & Cường độ mưa (Tipping Bucket Rain Gauge)

### 3.1. Công thức quy đổi 1 xung (1 lần lật gầu) ra mm
Lượng mưa (mm) được định nghĩa là **chiều cao lớp nước** (mm) trải đều trên diện tích miệng phễu hứng $S$ ($\text{mm}^2$). Vì $1\text{ ml} = 1\text{ cm}^3 = 1000\text{ mm}^3$, khi gầu dung tích $V_{\text{bucket}}$ (ml) lật 1 lần:

$$\text{mm/xung} = \frac{V_{\text{bucket (ml)}} \times 1000\text{ (mm}^3\text{/ml)}}{S_{\text{phễu (mm}^2\text{)}}}$$

Trong firmware (`sensor_manager.cpp`), công thức được viết tương đương:
$$\text{mmPerPulse} = \frac{\left(\frac{1{,}000{,}000}{S_{\text{phễu}}}\right) \times V_{\text{bucket}}}{1000}$$

### 3.2. Quá trình hiệu chỉnh thực tế từ bộ mẫu
- **Thông số mẫu ban đầu:** phễu $S = 9498\text{ mm}^2$ ($R = 55\text{ mm}$, $D = 110\text{ mm}$), gầu mẫu $V_{\text{bucket}} = 6.0\text{ ml}$ $\rightarrow$ `0.63171 mm/xung`.
- **Kiểm tra & hiệu chỉnh thực nghiệm:**
  1. Giữ nguyên kích thước miệng phễu $S = 9498\text{ mm}^2$ ($D = 110\text{ mm}$).
  2. Dùng xi-lanh đong đúng **$60\text{ ml}$** nước, nhỏ giọt từ từ vào phễu (cách nhau $> 0.5\text{ s}$ để không văng nước và không dính thời gian chống dội $400\text{ ms}$) và đếm được **$8$ lần lật gầu**.
  3. Suy ra dung tích thực tế của gầu lật:
     $$V_{\text{bucket}} = \frac{60\text{ ml}}{8\text{ lần}} = 7.5\text{ ml/xung}$$
  4. Độ phân giải lượng mưa sau hiệu chỉnh:
     $$\text{mmPerPulse} = \frac{7.5 \times 1000}{9498} \approx 0.78964\text{ mm/xung}$$
  5. **Kiểm chứng:** Với $8$ lần lật cho $60\text{ ml}$ nước, tổng lượng mưa tính được là $8 \times 0.78964 = 6.317\text{ mm}$, khớp đúng với giá trị lý thuyết $\frac{60 \times 1000}{9498} = 6.3171\text{ mm}$.

### 3.3. Công thức tính Cường độ mưa (`rain_rate`, mm/h)
- Nếu tính cường độ mưa theo chu kỳ ngắn (ví dụ 5 giây), chỉ 1 lần gầu lật sẽ gây gai giá trị cực lớn ($0.78964 \times \frac{3600}{5} \approx 568\text{ mm/h}$).
- Vì vậy, firmware lưu dấu thời gian của từng xung vào **cửa sổ trượt 3 phút** (`RAIN_TIMEOUT_SEC = 180 s`, tối đa `64` xung) và quy đổi về đơn vị `mm/h`:

$$\text{rain\_rate (mm/h)} = \left(N_{\text{tips in 180s}} \times \text{mmPerPulse}\right) \times \frac{3600}{180}$$

- **Ý nghĩa vận hành:**
  - Khi mới bắt đầu có 1 xung đầu tiên, cường độ mưa tối thiểu là $0.78964 \times 20 \approx 15.79\text{ mm/h}$ (phản ánh mưa đang rơi mà không vọt ảo lên hàng trăm mm/h).
  - Khi tạnh mưa, các xung cũ tự hết hạn sau $180\text{ s}$ $\rightarrow$ `rain_rate` tự động trở về `0.0 mm/h`.

### 3.4. Chống nhiễu & đồng bộ với Backend
- **Phần cứng & ISR:** Chân `GPIO 15` cấu hình `INPUT_PULLUP`, ngắt sườn xuống `FALLING`. Bên trong ISR `handleRainInterrupt()` kiểm tra ngay `gpio_get_level(PIN_RAIN_SENSOR) == 0` để loại bỏ các xung nhiễu điện từ (EMI) dưới 1 micro-giây, kết hợp chống dội `RAIN_DEBOUNCE_MS = 400 ms`.
- **Đồng bộ Backend:** Bản tin phút v2 chỉ gửi `tip_count_start`, `tip_count_end` và `calibration_version = "rain-bucket-v1"`. Backend tra cứu `RAIN_CALIBRATION_MM_PER_TIP['rain-bucket-v1']` (`0.78964 mm/xung`) để tính lượng mưa lưu DB, đảm bảo cùng một hệ số quy đổi giữa trạm và máy chủ.

---

## 4. Tốc độ gió & Gió giật (Cup Anemometer)

### 4.1. Công thức tính tốc độ gió
Mỗi `WIND_SAMPLE_PERIOD_SEC = 5` giây, firmware đọc số xung từ ngắt ngoài `windPulseCount` (tương ứng số vòng quay vì đĩa gắn **1 nam châm = 1 xung/vòng**):

1. **Chu vi quỹ đạo tâm gáo:**
   $$C = \pi \times D = \pi \times \frac{\text{WIND\_ANEMOMETER\_D\_MM}}{1000} = 3.14159265 \times 0.165 \approx 0.51836\text{ m/vòng}$$
2. **Tốc độ dài của tâm gáo:**
   $$v_{\text{gáo}} = \frac{\text{pulses} \times C}{\Delta t} \quad (\text{m/s}), \qquad \Delta t \approx 5\text{ s}$$
3. **Tốc độ gió hiệu chỉnh:**
   $$v_{\text{gió}} = v_{\text{gáo}} \times K_{\text{wind}} = \frac{\text{pulses} \times C}{\Delta t} \times 2.5 \quad (\text{m/s})$$

### 4.2. Lý do chọn đường kính `165 mm` và hệ số `K = 2.5`
- **Đường kính `165.0f mm`:** Đo thực tế trên mô hình bộ đo gió có đường kính quỹ đạo tâm gáo khoảng $16\text{–}17\text{ cm}$ (thay cho giá trị mẫu $208\text{ mm}$).
- **Tại sao cần nhân hệ số `WIND_CALIBRATION_FACTOR = 2.5f`?**
  1. **Nguyên lý khí động học của gáo bán cầu:** Khi gió thổi, 1 gáo hướng **mặt lõm** đón gió (hệ số cản $C_d \approx 1.3\text{–}1.4$), trong khi các gáo còn lại chuyển động ngược chiều gió bằng **mặt lồi** ($C_d \approx 0.35\text{–}0.4$). Do lực cản ngược chiều trên mặt lồi, vận tốc dài của tâm gáo $v_{\text{gáo}}$ luôn nhỏ hơn vận tốc gió thực $v_{\text{gió}}$. Với cấu trúc 3 gáo bán cầu, tỷ số chuẩn $K = v_{\text{gió}} / v_{\text{gáo}}$ (gọi là *anemometer factor*) thường nằm quanh **$2.2\text{–}2.5$**.
  2. **Ma sát cơ học thực tế:** Với mô hình tự chế / in 3D, ma sát bạc đạn và kích thước gáo nhỏ ($16.5\text{ cm}$) làm giảm tốc độ quay thêm một phần, nên hệ số thực tế thường ở vùng **$2.3\text{–}2.8$**. Chọn **`2.5f`** là điểm khởi đầu hợp lý nhất khi chưa có hầm gió hay máy đo chuẩn đi kèm.
- **Công thức tinh chỉnh nếu đo đối chiếu sau này:** Khi đặt cạnh máy đo gió cầm tay chuẩn (hoặc chạy ở vận tốc tham chiếu $v_{\text{chuẩn}}$):
  $$K_{\text{mới}} = 2.5 \times \frac{v_{\text{chuẩn}}}{v_{\text{ESP32}}}$$

### 4.3. Gió giật (`wind_max`) & Chống dội xung gió
- **Gió giật 10 phút:** Firmware duy trì ring buffer gồm `120` mẫu tốc độ gió 5 giây gần nhất ($120 \times 5\text{ s} = 600\text{ s} = 10\text{ phút}$). Giá trị `wind_max` là giá trị lớn nhất trong cửa sổ này, đúng quy ước quan trắc khí tượng cho gió giật (*wind gust*).
- **Chống dội `WIND_DEBOUNCE_MS = 3 ms`:** Tần số tối đa có thể đếm là $\frac{1000}{3} \approx 333\text{ xung/s}$, tương ứng tốc độ gió $> 65\text{ m/s}$ ($> 230\text{ km/h}$), vừa đủ để không bỏ sót gió bão vừa lọc được nhiễu đóng-mở tiếp điểm.

---

## 5. Gợi ý trả lời nhanh câu hỏi Hội đồng khi Bảo vệ

1. **Hỏi:** *Tại sao lượng mưa không dùng thẳng thông số mẫu mà phải đong lại?*
   **Đáp:** Vì cùng là phễu $110\text{ mm}$ ($9498\text{ mm}^2$), nhưng gầu bập bênh in 3D/gia công thực tế có dung tích lật phụ thuộc vào độ cân bằng đối trọng và cữ chặn. Khi đong thực nghiệm $60\text{ ml}$ nước nhỏ giọt chậm thì gầu lật $8$ lần ($7.5\text{ ml/lần}$) thay vì $10$ lần ($6.0\text{ ml/lần}$). Nếu giữ $6.0\text{ ml}$ sẽ bị sai số thiếu khoảng $20\%$.

2. **Hỏi:** *Tại sao tính cường độ mưa `mm/h` lại dùng cửa sổ 3 phút (180s) thay vì 5 giây hay 1 phút?*
   **Đáp:** Cảm biến gầu lật là cảm biến rời rạc theo từng xung ($0.79\text{ mm/xung}$). Nếu quy đổi từ cửa sổ 5 giây thì chỉ 1 giọt làm lật gầu cũng vọt lên $> 500\text{ mm/h}$. Cửa sổ trượt 180 giây giúp làm mượt độ phân giải theo thời gian, phản ứng kịp khi mưa lớn và tự động trả `rain_rate` về `0` sau 3 phút tạnh mưa.

3. **Hỏi:** *Tại sao tốc độ gió phải nhân hệ số $2.5$? Con số này lấy ở đâu?*
   **Đáp:** Vì công thức $\pi D \times f$ mới chỉ là **vận tốc dài của tâm gáo**, chưa phải **vận tốc gió**. Do các gáo quay ngược gió vẫn chịu lực cản trên mặt lồi và ma sát trục bạc đạn, tâm gáo quay chậm hơn gió thật. Theo đặc tính khí động học của bộ 3 gáo bán cầu (*anemometer factor*), tỷ số $v_{\text{gió}}/v_{\text{gáo}}$ nằm trong khoảng $2.2\text{–}2.8$, nên em chọn giá trị chuẩn $2.5$ và tách thành hằng số `WIND_CALIBRATION_FACTOR` để dễ tinh chỉnh khi có thiết bị chuẩn đối chiếu.

4. **Hỏi:** *Làm sao tránh sai số khi mất kết nối mạng hoặc nhiễu xung cảm biến?*
   **Đáp:**
   - Với nhiễu xung: phần cứng/ISR lọc bằng `gpio_get_level == 0` (loại xung EMI $< 1\ \mu\text{s}$) và debounce $400\text{ ms}$ (mưa) / $3\text{ ms}$ (gió); nhiệt độ/độ ẩm lọc bằng Kalman.
   - Với mất mạng: ở bản tin phút v2, ESP32 chỉ gửi bộ đếm xung tích lũy (`tip_count_start`, `tip_count_end`) kèm `calibration_version` và lưu vào backlog khi rớt mạng; Backend dùng chung hệ số `RAIN_CALIBRATION_MM_PER_TIP` để tính lại lượng mưa chuẩn xác và chống ghi trùng.
