# Firmware ESP32

Dự án PlatformIO (Arduino, `espressif32@6.9.0`) cho ESP32 và tệp mô phỏng Wokwi. Firmware đọc cảm biến DHT11 (DHT22 trong Wokwi), hiển thị trên OLED SSD1306, điều khiển hai relay tại chỗ (máy phun sương và máy hút ẩm), gửi dữ liệu qua MQTT và xử lý lệnh từ dashboard hoặc cổng serial.

| Đường dẫn | Nội dung |
| --- | --- |
| `src/main.cpp` | Toàn bộ firmware |
| `src/diag.cpp` | Chương trình chẩn đoán phần cứng (môi trường `diag`) |
| `include/config.h` | Wi-Fi, MQTT, chân GPIO, loại cảm biến, giới hạn của khung độ ẩm tự động |
| `include/secrets.h.example` | Mẫu Wi-Fi và tài khoản broker riêng; chép thành `secrets.h` (không commit) |
| `platformio.ini` | Các môi trường `esp32dev`, `bench`, `wokwi`, `diag` |
| `diagram.json`, `wokwi.toml` | Mạch mô phỏng Wokwi |
| `PROJECT_SPEC_AGENT.md` | Đặc tả chi tiết (phần cứng, hành vi, lệnh, MQTT, kế hoạch kiểm thử) |
| `README_vi.md` | Hướng dẫn sử dụng |

Build và nạp:

```sh
pio run -e esp32dev -t upload   # phần cứng thật
pio run -e bench -t upload      # phần cứng thật, bộ định thời ngắn
pio run -e wokwi                # mô phỏng Wokwi
pio device monitor              # 115200, lệnh JSON gửi khi nhấn Enter
```
