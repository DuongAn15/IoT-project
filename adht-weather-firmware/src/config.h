#ifndef CONFIG_H
#define CONFIG_H

#include <Arduino.h>

// ==========================================
// 1. HARDWARE PINOUTS
// ==========================================
#define PIN_DHT11         26    // DHT11 Sensor
#define PIN_RAIN_SENSOR   15    // Rain tipping bucket (Interrupt)
#define PIN_WIND_SENSOR   13    // Anemometer pulse (Interrupt)

#define PIN_OLED_SDA      21    // I2C OLED SDA
#define PIN_OLED_SCL      22    // I2C OLED SCL
#define OLED_I2C_ADDR     0x3C  // OLED SH1106 / SSD1306 128x64

#define PIN_LED           33    // Status LED (Active-LOW: LOW = Sáng, HIGH = Tắt)
#define LED_ON_LEVEL      LOW
#define LED_OFF_LEVEL     HIGH
#define PIN_BUZZER        2     // Alert Buzzer (Active-HIGH)

#define PIN_BTN_SET       32    // Button SET
#define PIN_BTN_UP        35    // Button UP
#define PIN_BTN_DOWN      34    // Button DOWN

// ==========================================
// 2. SENSOR MECHANICAL SPECS
// ==========================================
// Rain Gauge: Phễu bán kính 55mm (S=9498 mm2), đo thực nghiệm 60ml / 8 lần lật = 7.5ml
#define RAIN_FUNNEL_AREA_MM2    9498.0f
#define RAIN_BUCKET_ML          7.5f
#define RAIN_SAMPLE_PERIOD_SEC  60       // Chu kỳ tính lượng mưa (giây)

// Anemometer: Đường kính quỹ đạo tâm gáo ~165mm (0.165m), 1 xung/vòng, hệ số khí động học 2.5
#define WIND_ANEMOMETER_D_MM    165.0f   // mm
#define WIND_CALIBRATION_FACTOR 2.5f     // Hệ số bù lực cản gáo bán cầu & ma sát bạc đạn
#define WIND_SAMPLE_PERIOD_SEC  5        // Chu kỳ tính tốc độ gió (giây)

// ==========================================
// 3. WIFI CREDENTIALS (Load từ .env)
// ==========================================
#ifndef DEFAULT_WIFI_SSID
#define DEFAULT_WIFI_SSID       "Your_WiFi_SSID"
#endif

#ifndef DEFAULT_WIFI_PASS
#define DEFAULT_WIFI_PASS       "Your_WiFi_Password"
#endif

// ==========================================
// 4. EMQX CLOUD (MQTT BROKER) (Load từ .env)
// ==========================================
#ifndef MQTT_BROKER_HOST
#define MQTT_BROKER_HOST        "xxxxxxxx.ala.asia-southeast1.emqxsl.com"
#endif

#ifndef MQTT_BROKER_PORT
#define MQTT_BROKER_PORT        8883     // TLS/SSL Port
#endif

#ifndef MQTT_USERNAME
#define MQTT_USERNAME           "adht_device"
#endif

#ifndef MQTT_PASSWORD
#define MQTT_PASSWORD           "Your_Mqtt_Password"
#endif

#ifndef DEVICE_ID
#define DEVICE_ID               "adht_weather_01"
#endif

// MQTT Topics (Định danh riêng theo từng trạm DEVICE_ID; Status dùng event stream chung)
#define TOPIC_TELEMETRY         "adht/weather/" DEVICE_ID "/telemetry"
#define TOPIC_TELEMETRY_LOG     "adht/weather/" DEVICE_ID "/telemetry/log"
#define TOPIC_STATUS            "adht/weather/status"
#define TOPIC_DEVICE_STATUS     "adht/weather/" DEVICE_ID "/status"
#define TOPIC_COMMAND           "adht/weather/" DEVICE_ID "/command"
#define TOPIC_CONFIG            "adht/weather/" DEVICE_ID "/config"
#define TOPIC_ACK               "adht/weather/" DEVICE_ID "/ack"
#define TOPIC_LIVE              "adht/weather/" DEVICE_ID "/live"
#define TOPIC_EVENTS            "adht/weather/" DEVICE_ID "/events"

#ifndef DEPLOYMENT_ID
#define DEPLOYMENT_ID           "dep-001"
#endif

#ifndef RAIN_CALIBRATION_VERSION
#define RAIN_CALIBRATION_VERSION "rain-bucket-v1"
#endif

#ifndef ENABLE_V2_MINUTE_LOG_PUBLISHER
#define ENABLE_V2_MINUTE_LOG_PUBLISHER 0 // Gate P04: chi bat sau khi backend receiver v2 da san sang
#endif

#ifndef ENABLE_LIVE_LEASE_GATE
#define ENABLE_LIVE_LEASE_GATE 0 // Gate P07: bat = 1 de chi gui live 5s khi co viewer lease
#endif

// ==========================================
// 5. TIMING INTERVALS & PROTECTION
// ==========================================
#define WIND_DEBOUNCE_MS         3        // 3ms debounce (> 65 m/s)
#define RAIN_DEBOUNCE_MS         400      // 400ms debounce to filter reed-switch bounce & magnet-pass chatter
#define SENSOR_READ_INTERVAL_MS  2500     // 2.5s đọc DHT11 (tránh trượt MIN_INTERVAL 2000ms của DHT.cpp)
#define DHT_ERROR_TIMEOUT_MS     15000    // 15s không đọc được DHT11 -> báo lỗi OLED
#define MQTT_PUBLISH_INTERVAL_MS 5000     // 5 giây publish MQTT 1 lần (giữ nguyên hợp đồng Backend)
#define DISPLAY_UPDATE_MS        500      // 500ms cập nhật màn hình OLED
#define WDT_TIMEOUT_MS           30000    // 30s Task Watchdog Timer
#define WIFI_FORCE_RECONNECT_MS  45000    // 45s mất WiFi liên tục mới ép reconnect lại

// Rain & Wind calculation parameters
#define RAIN_TIMEOUT_SEC          180     // 3 phút cửa sổ trượt & timeout -> rain_rate tự về 0.0 mm/h
#define RAIN_RATE_WINDOW_MAX_TIPS 64      // Số xung tối đa lưu trong cửa sổ 3 phút
#define WIND_GUST_WINDOW_SAMPLES  120     // Cửa sổ trượt 10 phút: 120 mẫu x 5s = 600s

// Button & Screen parameters
#define ENABLE_EXTERNAL_BUTTONS_UP_DOWN 1 // 1 = Bật (GPIO 34/35 active-low với pull-up ngoài, dùng INPUT)
#define BTN_DEBOUNCE_MS          50       // 50ms chống rung nút bấm
#define BTN_LONG_PRESS_MS        2000     // 2s..8s nhấn giữ SET rồi thả để tạm tắt còi (Snooze Alarm)
#define BTN_PROVISION_PRESS_MS   8000     // >=8s nhấn giữ SET rồi thả để mở Wi-Fi Provisioning Portal
#define WIFI_PORTAL_TIMEOUT_MS   300000   // 5 phút timeout AP portal nếu đã có credentials cũ
#define WIFI_BACKOFF_MIN_MS      5000     // 5s initial STA reconnect backoff
#define WIFI_BACKOFF_MAX_MS      45000    // 45s max STA reconnect backoff
#define ALARM_SNOOZE_DURATION_MS 300000   // 5 phút tạm tắt còi sau khi nhấn giữ
#define SCREEN_SAVER_TIMEOUT_MS  120000   // 2 phút không tương tác tay -> tắt màn hình chống burn-in
#define OLED_PERIODIC_WAKE_INTERVAL_MS 600000 // 10 phút tự động bật màn hình 1 lần (10 * 60 * 1000)
#define OLED_PERIODIC_WAKE_DURATION_MS 30000  // Mỗi lần bật định kỳ kéo dài 30 giây (30 * 1000)
#define OLED_PAGE_ROTATE_INTERVAL_MS   10000  // Tự động lướt trang mỗi 10 giây trong 30s tour (3 trang)

#endif // CONFIG_H
