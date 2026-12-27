# Hệ thống cân bằng độ ẩm tự động (Nhóm 12)

ESP32 + DHT11 (hoặc DHT22) + OLED SSD1306 + relay 2 kênh (máy phun sương 12 V, máy hút ẩm).
Đặc tả đầy đủ: `PROJECT_SPEC_AGENT.md`.

## 1. Cài đặt (VS Code)

1. Cài extension **PlatformIO IDE** cho VS Code.
2. `File > Open Folder...` rồi mở thư mục này. PlatformIO tự tải toolchain và thư viện.
3. Chép `include/secrets.h.example` thành `include/secrets.h` (không commit) và sửa:
   - `WIFI_SSID`, `WIFI_PASS`: WiFi 2.4 GHz. Nếu để `YOUR_WIFI_SSID` thì thiết bị chạy offline, vẫn tự điều khiển được.
   - `MQTT_HOST`, `MQTT_USER`, `MQTT_PASS`: broker riêng trong mạng LAN, xem [`server/mosquitto/README.md`](../server/mosquitto/README.md). Nếu không đặt `MQTT_HOST`, ESP32 tắt MQTT (vẫn tự điều khiển tại chỗ), không bao giờ tự nối tới broker công cộng.
4. Trong `include/config.h`, `DEVICE_ID` phải trùng `MQTT_USER`. Bản mô phỏng Wokwi dùng broker công cộng nên `DEVICE_ID` của nó phải là tên riêng, vì ai cũng thấy.

## 2. Nạp vào ESP32

Chọn môi trường ở thanh trạng thái dưới đáy VS Code (`env:...`):

| Môi trường | Dùng khi | Timer | Relay |
| --- | --- | --- | --- |
| `esp32dev` (mặc định) | Chạy thật | thật (phút) | active-LOW |
| `bench` | Thử trên bàn, chưa cắm tải | rút ngắn (giây) | active-LOW |
| `wokwi` | Mô phỏng Wokwi | rút ngắn | active-HIGH |

- Nút ✓ (**Build**), → (**Upload**), 🔌 (**Serial Monitor**, 115200).
- Dòng lệnh tương đương: `pio run -e esp32dev -t upload` rồi `pio device monitor`.
- Nếu upload báo lỗi kết nối: giữ nút **BOOT** trên ESP32 khi thấy dòng `Connecting...`.
- Trên Linux cần quyền cổng serial: `sudo usermod -aG uucp $USER` (Arch) hoặc nhóm `dialout` (Ubuntu), rồi đăng nhập lại.

**Kiểm tra relay trước khi cắm tải:** sau khi khởi động, cả 2 relay phải TẮT. Nếu relay lại BẬT, nghĩa là module của bạn là active-HIGH: đổi `-D OUTPUT_ACTIVE_LOW=1` thành `0` trong `platformio.ini`.

## 3. Sơ đồ chân

| ESP32 | Nối tới |
| --- | --- |
| GPIO 4 | DHT11/DHT22 DATA (cảm biến trần cần điện trở 10k kéo lên 3V3) |
| GPIO 21 / 22 | OLED SDA / SCL |
| GPIO 26 | Relay IN1 (máy phun sương) |
| GPIO 27 | Relay IN2 (máy hút ẩm) |
| 3V3 | VCC của cảm biến và OLED |
| VIN (5 V) | VCC của module relay |
| GND | GND của cảm biến, OLED, relay |

Máy phun sương (12 V): dây (+) của adapter vào COM1, NO1 nối máy phun sương (+), dây (−) của adapter nối thẳng vào máy phun sương. **Không** nối 12 V (−) với GND của ESP32.

Máy hút ẩm: relay 2 (COM2/NO2) đóng ngắt nguồn của máy hút ẩm. Xem mục 5.7 trong spec: máy phải **tự chạy lại khi có điện**, và nếu là máy 220 V thì chỉ ngắt dây pha và nhờ người có chuyên môn kiểm tra trước khi cắm điện.

## 4. Lệnh (gõ vào Serial Monitor rồi Enter, hoặc gửi MQTT `home/humidity/<DEVICE_ID>/cmd`)

```json
{"cmd_id":"a1","cmd":"set_mode","mode":"manual"}
{"cmd_id":"a7","cmd":"set_mode","mode":"demo"}
{"cmd_id":"a2","cmd":"set_threshold","low":40,"target":45,"high":50}
{"cmd_id":"a3","cmd":"mist","state":"on","duration_min":1}
{"cmd_id":"a4","cmd":"dehum","state":"off"}
{"cmd_id":"a5","cmd":"calibrate","rh_offset":-1.5}
{"cmd_id":"a6","cmd":"reset_fault"}
```

Mỗi lệnh phải có `cmd_id` mới (lệnh trùng sẽ bị từ chối). Thiết bị trả lời bằng `{"cmd_id":"a2","ok":true}` hoặc `ok:false` kèm `reason`.

Các topic MQTT đều có dạng `home/humidity/<DEVICE_ID>/...`: `meta`, `telemetry`, `status`, `cmd`, `cmd/ack`, `config`.
Có thể theo dõi bằng MQTT Explorer hoặc `mosquitto_sub` với tài khoản của broker riêng (xem `server/mosquitto/README.md`). Riêng bản mô phỏng Wokwi dùng broker công cộng: `mosquitto_sub -h broker.hivemq.com -t 'home/humidity/#' -v`.

## 5. Mô phỏng Wokwi trong VS Code (tùy chọn)

1. Cài extension **Wokwi Simulator** (cần license miễn phí).
2. Build: `pio run -e wokwi`.
3. Mở `diagram.json` rồi bấm **Start Simulation**. Kéo thanh trượt của DHT22 để đổi độ ẩm. LED xanh là máy phun sương, LED đỏ là máy hút ẩm.

## 6. Thời gian bảo vệ máy nén

Khi chạy thật (`esp32dev`), máy hút ẩm đã bật thì chạy ít nhất 5 phút, đã tắt thì nghỉ ít nhất 3 phút mới được bật lại, để bảo vệ máy nén. OLED hiện `Min on ...s` hoặc `Dehum rest ...s` trong lúc chờ. Bản `bench` rút ngắn còn 10 giây.

Ở chế độ Manual, lệnh bật/tắt tay có hiệu lực ngay, không chờ thời gian chạy/nghỉ tối thiểu, trừ 3 phút nghỉ của máy hút ẩm: bật lại máy hút ẩm khi chưa nghỉ đủ sẽ bị từ chối (`compressor protection`).

Chế độ **Demo** (`"mode":"demo"`, hoặc nút Demo trên trang web) bỏ cả 3 phút nghỉ này để bật tắt liên tục khi trình bày. **Chỉ dùng khi relay 2 nối quạt mini**, không dùng với máy hút ẩm thật vì có thể hỏng máy nén. Hai máy vẫn không chạy cùng lúc, giới hạn RH 70 % / 30 % vẫn áp dụng, và hết 30 phút (hoặc `duration_min`) thì tự về Auto.

## 7. Màn hình OLED và mặt cười

Cột trái: chế độ và trạng thái, độ ẩm (chữ to), nhiệt độ và điểm sương, `Feels` (nhiệt độ cảm nhận theo Heat Index của NOAA), ngưỡng hoặc thời gian chờ. Góc phải là mặt cười, dòng cuối là đánh giá (hoặc cảnh báo).

| Đánh giá | Mặt | Khi nào (tóm tắt) |
| --- | --- | --- |
| GOOD | cười, nháy mắt, nhún nhảy | 20–26 °C, RH 40–60 %, điểm sương ≤ 16.8 °C |
| OK | miệng thẳng | lệch nhẹ khỏi vùng dễ chịu |
| POOR | mếu, có nước mắt | cảm nhận ≥ 27 °C, điểm sương ≥ 20 °C, RH > 70 % hoặc < 30 % |
| BAD | mắt X, há miệng, nhấp nháy | cảm nhận ≥ 32 °C, điểm sương ≥ 24 °C, RH ≥ 80 % hoặc < 25 % |

Thêm `HOT`/`HUMID` thì có giọt mồ hôi rơi, `COLD` thì mặt run. Đánh giá chỉ để hiển thị, **không** điều khiển relay. Các giới hạn nằm trong `include/config.h` (`COMFORT_*`). Chi tiết: spec mục 6.11.

## 8. Hiệu chuẩn

Đặt cảm biến vào hộp kín có muối ẩm (khoảng 75 % RH) trong 6-8 giờ. Lấy 75 trừ giá trị đọc được để ra độ lệch, rồi gửi `calibrate` với `rh_offset` bằng độ lệch đó.
