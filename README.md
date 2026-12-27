# Humidity Balancer

**Hệ thống cân bằng độ ẩm tự động cho phòng kín · Nhóm 12 “Tam đại con gà”**

Humidity Balancer là đồ án IoT trong lĩnh vực Smart Home. ESP32 đọc độ ẩm tương đối (RH) và nhiệt độ từ cảm biến DHT11 (DHT22 trong mô phỏng), điều khiển máy phun sương hoặc máy hút ẩm qua relay để giữ độ ẩm trong khung phù hợp với nhiệt độ phòng: từ **40%** đến **50–60% RH**, ESP32 tự tính. Vòng điều khiển chạy trên ESP32 để chế độ Auto tiếp tục hoạt động khi mất Wi-Fi. Một trang web kết nối broker MQTT để theo dõi, nhận cảnh báo, dự báo độ ẩm và gửi lệnh từ xa.

**Trạng thái kho:** Hệ thống đã chạy đầu cuối trên phần cứng thật trong mạng LAN:
- **Firmware** ESP32 (PlatformIO, [`firmware/`](firmware/)) chạy với cảm biến, OLED và module relay.
- **Broker** Mosquitto riêng ([`server/mosquitto/`](server/mosquitto/)) có xác thực và ACL, chưa có TLS.
- **Trang web điều khiển** ([`dashboard/web/`](dashboard/README.md)) do nginx phục vụ. Broker và trang web chạy bằng Docker Compose.

Máy hút ẩm chưa mua nên chưa thử với tải thật. Báo cáo và slide LaTeX nằm trong [`docs/`](docs/README.md).

## Kiến trúc hệ thống

```mermaid
flowchart TB
    Hardware["1. Thiết bị<br/>DHT11, OLED và hai relay"]
    ESP["2. Gateway<br/>ESP32 · điều khiển cục bộ"]
    Broker["3. Máy chủ<br/>Mosquitto (Docker)"]
    Web["4. Ứng dụng<br/>Trang web điều khiển (nginx)"]

    Hardware <-->|"1-wire / I2C / GPIO"| ESP
    ESP <-->|"MQTT · 1883"| Broker
    Broker <-->|"MQTT qua WebSocket · 9001"| Web
```

- **Thiết bị và gateway.** DHT11 nối GPIO 4, OLED SSD1306 nối I2C (GPIO 21/22, địa chỉ `0x3C`), relay máy phun sương ở GPIO 26 và relay máy hút ẩm ở GPIO 27. Firmware dùng Arduino cho ESP32, đọc cảm biến mỗi 5 giây bằng `millis()`, lọc số đo (loại bỏ bước nhảy trên 10% RH, trung vị 3 mẫu, cộng offset hiệu chuẩn) và tính điểm sương từ RH và nhiệt độ.
- **Máy chủ.** Docker Compose chạy hai dịch vụ:
  - Broker Mosquitto: không cho kết nối ẩn danh, phân quyền topic bằng ACL, giữ bản tin retained khi khởi động lại.
  - nginx: phục vụ trang web ở cổng 8080.
- **Ứng dụng.** Trang HTML tĩnh kết nối thẳng broker qua MQTT over WebSocket, không cần backend. Trang có các chức năng:
  - Hiển thị số liệu, trạng thái máy và cảnh báo theo thời gian thực.
  - Đánh giá tiện nghi theo các chuẩn ASHRAE 55, WHO, NWS, NOAA.
  - Dự báo RH theo trạng thái máy.
  - Phân tích 24 giờ và đưa lời khuyên.
  - Gửi lệnh điều khiển, có nhật ký lệnh.

  Lịch sử lưu trong trình duyệt (tối đa 7 ngày).

## Điều khiển độ ẩm

| Thiết bị | Điều kiện bật ở chế độ Auto | Điều kiện tắt theo RH | Chạy / nghỉ tối thiểu |
| --- | --- | --- | --- |
| Máy phun sương | RH < 40% | RH ≥ đích | 60 giây / 60 giây |
| Máy hút ẩm | RH > mức trên | RH ≤ đích | không có / 3 phút |

**Khung tự động.** Mức dưới cố định 40%. Mức trên tối đa 60% (WHO, ASHRAE 55), và hạ xuống khi phòng nóng để điểm sương không quá 16,8 °C (giới hạn 12 g/kg của ASHRAE 55), nhưng không thấp hơn 50%. Đích là điểm giữa. Khung chỉ tính lại khi nhiệt độ lệch từ 1 °C trở lên nên không nhảy liên tục. Người dùng không chỉnh ngưỡng.

| Nhiệt độ phòng | Khung RH | Đích |
| --- | --- | --- |
| ≤ 25 °C | 40–60% | 50% |
| 26 °C | 40–56% | 48% |
| 27 °C | 40–53% | 47% |
| ≥ 28 °C | 40–50% | 45% |

Ngưỡng bật và tắt khác nhau tạo độ trễ (hysteresis), giúp relay tránh đóng ngắt liên tục quanh một ngưỡng. Bộ điều khiển xét thời gian chạy/nghỉ tối thiểu khi chuyển trạng thái bình thường và chờ 60 giây khi chuyển giữa hai máy. Thời gian nghỉ 3 phút của máy hút ẩm để bảo vệ máy nén. Máy trạng thái gồm `BOOT_DELAY`, `IDLE`, `HUMIDIFYING`, `DEHUMIDIFYING` và `FAULT`. Bản `bench` và `wokwi` dùng bộ định thời rút ngắn để kiểm thử.

- **Liên động và khởi động.** Chỉ một máy được phép chạy tại một thời điểm. Khi khởi động lại, cả hai relay ở trạng thái tắt cho đến khi có số đo hợp lệ và hết thời gian chờ khởi động 30 giây.
- **Bảo vệ ưu tiên.** Tắt máy phun sương khi RH ≥ 70%. Tắt máy hút ẩm khi RH ≤ 30%. Nếu không có số đo hợp lệ trong 60 giây, tắt cả hai máy và vào `FAULT`; thoát `FAULT` bằng lệnh `reset_fault`.
- **Điều khiển tay.** Lệnh bật/tắt tay có hiệu lực ngay, không phải chờ thời gian chạy/nghỉ tối thiểu hay 60 giây chuyển máy. Với máy hút ẩm thật, người dùng phải tự chờ 3 phút trước khi bật lại để bảo vệ máy nén. Chế độ tay mặc định hết hạn sau 30 phút (đặt được 1–240 phút qua `duration_min`) rồi hệ thống trở về Auto. ESP32 mất kết nối broker quá 10 giây khi đang ở chế độ tay cũng tự về Auto, vì lúc đó không điều khiển từ xa được. Liên động và giới hạn an toàn áp dụng ở cả hai chế độ.
- **Cảnh báo.** Firmware báo `sensor_fault` (lỗi cảm biến), `wifi_lost` (mất Wi-Fi) và `mold_risk` (nguy cơ nấm mốc khi RH duy trì trên 70% quá một giờ, hoặc nhiệt độ cách điểm sương dưới 2 °C).
- **Chỉ số tiện nghi.** Từ chỉ số nhiệt, điểm sương và RH, firmware xếp loại `GOOD`/`OK`/`POOR`/`BAD` và hiển thị khuôn mặt động trên OLED. Chỉ số này chỉ để hiển thị và gửi telemetry, không điều khiển relay.

## Giao tiếp MQTT

Mỗi thiết bị có nhóm topic riêng dưới tiền tố `home/humidity/<device_id>/`. Thư viện PubSubClient chỉ gửi được QoS 0; đăng ký topic và LWT dùng QoS 1.

| Hậu tố | Hướng | Nội dung | QoS | Retain |
| --- | --- | --- | --- | --- |
| `meta` | ESP32 → broker | Mã thiết bị, phiên bản firmware, kiểu bộ định thời, mức kích relay, IP | 0 | Có |
| `telemetry` | ESP32 → broker | RH, nhiệt độ, điểm sương, chỉ số nhiệt, chỉ số tiện nghi, RSSI | 0 | Không |
| `status` | ESP32 → broker | Online/offline, chế độ, trạng thái FSM, trạng thái máy, khung độ ẩm, offset, cảnh báo | 0 (LWT: 1) | Có |
| `cmd` | Dashboard → ESP32 | `set_mode`, `mist`, `dehum`, `calibrate`, `reset_fault` | 1 | Không |
| `cmd/ack` | ESP32 → dashboard | Kết quả xử lý lệnh theo `cmd_id` | 0 | Không |
| `config` | Broker → ESP32 | Offset hiệu chỉnh | 1 | Có |

ESP32 gửi telemetry mỗi 10 giây. Bản tin `status` được gửi ngay khi trạng thái hoặc cảnh báo thay đổi và định kỳ mỗi 30 giây. Thiết bị công bố `online: true` sau khi kết nối. Last Will and Testament (LWT) cập nhật `online: false` khi broker phát hiện kết nối bị ngắt bất ngờ. Lệnh cũng có thể gửi dạng dòng JSON qua cổng serial.

```json
{
  "ts": "2026-10-08T21:00:05+07:00",
  "rh": 46.2,
  "t": 27.1,
  "dew_point": 14.5,
  "heat_index": 28.3,
  "comfort": "OK",
  "comfort_why": ["hot"],
  "wifi_rssi": -60
}
```

Mỗi lệnh có `cmd_id` duy nhất để phát hiện lệnh trùng và đối chiếu phản hồi. Offset hiệu chỉnh nằm trong ±10% RH và được lưu vào flash. Lệnh `set_threshold` của bản cũ bị từ chối vì khung độ ẩm được tính tự động.

**Bảo mật.** Chỉ bản mô phỏng Wokwi kết nối broker công khai `broker.hivemq.com` (không TLS, không xác thực). Trên ESP32 thật, thiếu `secrets.h` thì firmware tắt MQTT chứ không dùng broker công khai; `firmware/include/secrets.h` (không commit) trỏ firmware tới broker riêng trong [`server/mosquitto/`](server/mosquitto/), có tài khoản riêng và ACL theo thiết bị nhưng chưa có TLS.

## Phần cứng

| Linh kiện | Số lượng | Vai trò |
| --- | --- | --- |
| ESP32 DevKit | 1 | Đọc cảm biến, điều khiển relay và kết nối MQTT |
| DHT11 (hoặc DHT22) | 1 | Đo RH và nhiệt độ, chọn bằng `DHT_TYPE` trong `config.h` |
| OLED SSD1306 0,96" I2C | 1 | Hiển thị số đo, trạng thái và khuôn mặt tiện nghi |
| Module relay hai kênh, cuộn 5 V | 1 | Đóng ngắt hai máy qua tiếp điểm thường mở (NO) |
| Máy phun sương siêu âm 12 V DC | 1 | Tăng độ ẩm (relay 1) |
| Máy hút ẩm | 1 | Giảm độ ẩm (relay 2), chưa mua |
| Adapter 12 V DC ≥ 2 A và sạc USB 5 V | 1 mỗi loại | Cấp nguồn máy phun sương và mạch điều khiển |

Máy hút ẩm phải tự chạy lại khi được cấp điện trở lại, nếu không relay không bật được máy. Phía tải không nối chung GND với ESP32. Phần điện lưới cần được người có chuyên môn kiểm tra trước khi cấp điện. Danh sách linh kiện và sơ đồ đấu nối đầy đủ nằm trong [`firmware/PROJECT_SPEC_AGENT.md`](firmware/PROJECT_SPEC_AGENT.md).

## Demo và kiểm thử

1. **Mô phỏng Wokwi.** Dùng DHT22, OLED và hai module relay với LED xanh (phun sương) và đỏ (hút ẩm) trên tiếp điểm NO. Build bằng `pio run -e wokwi`. Với Auto và bộ định thời đã sẵn sàng, để 27 °C và đặt RH lần lượt ở 35%, 47%, 57% và 47%. Kiểm tra máy tương ứng bật khi vượt ngưỡng khởi động, tắt ở điểm đích và hai LED không sáng đồng thời.
2. **Theo dõi bằng MQTTX.** Đăng ký `home/humidity/#` để xem telemetry và trạng thái. Ngắt kết nối mô phỏng để kiểm tra LWT. Trong mô phỏng mất Wi-Fi, kiểm tra vòng điều khiển cục bộ vẫn chạy.
3. **Broker và trang web.** Chạy `docker compose up -d`, mở `http://<IP máy chủ>:8080`. Kiểm tra số liệu cập nhật, lệnh hợp lệ được OK và lệnh vi phạm bị từ chối kèm lý do trong nhật ký lệnh, trạng thái offline khi rút điện ESP32 (LWT). Kết nối không tài khoản hoặc sai mật khẩu phải bị broker từ chối.
4. **Thử trên phần cứng.** Chạy bản `bench` (bộ định thời ngắn) trước khi nối tải, sau đó dùng `esp32dev`. Hiệu chỉnh cảm biến với ẩm kế tham chiếu bằng lệnh `calibrate`. Kiểm tra mất số đo, khởi động lại và điều khiển trong phòng thực tế.

Mục tiêu kiểm thử gồm phản hồi lệnh **≤ 2 giây** trong điều kiện mạng bình thường và dashboard cập nhật dữ liệu **≤ 30 giây**.

## Cấu trúc kho

Các thư mục dưới đây có hướng dẫn ngắn cho từng phần.

| Đường dẫn | Nội dung |
| --- | --- |
| [`firmware/`](firmware/) | Firmware ESP32 (PlatformIO), cấu hình mô phỏng Wokwi và đặc tả |
| [`server/mosquitto/`](server/mosquitto/) | Cấu hình broker Mosquitto, ACL và script tạo tài khoản |
| [`dashboard/`](dashboard/) | Trang web điều khiển qua MQTT/WebSocket |
| [`docs/`](docs/) | Báo cáo và slide thuyết trình (LaTeX), kèm bản PDF |
| [`docker-compose.yml`](docker-compose.yml) | Dịch vụ Mosquitto và nginx (trang web) |
| [`server/ingest/`](server/ingest/), [`server/writer/`](server/writer/) | Dự kiến, chưa có mã: lưu lịch sử trên máy chủ (xem bên dưới) |
| [`.env.example`](.env.example) | Mẫu biến môi trường cho các dịch vụ dự kiến đó |

## Hướng phát triển

- **Lưu lịch sử trên máy chủ.** Hiện lịch sử nằm trong `localStorage` của từng trình duyệt: chỉ ghi khi trang đang mở, và mỗi máy có một bản riêng. Hướng dự kiến:
  - Một tiến trình trên máy chủ ghi số liệu MQTT vào cơ sở dữ liệu (InfluxDB) liên tục, kể cả khi không ai mở trang. Theo thiết kế ban đầu: ingest → RabbitMQ → writer, writer chỉ xác nhận bản tin sau khi ghi thành công.
  - Trang web đọc lịch sử từ máy chủ qua một API nhỏ thay vì từ trình duyệt, nên mọi máy thấy chung một lịch sử và dự báo có đủ dữ liệu nhiều ngày.
  - Không cần Grafana, vì trang web đã có biểu đồ và phân tích.
- **TLS** cho MQTT (cổng 8883) và WebSocket (WSS); firmware dùng `WiFiClientSecure`.
- **Kiểm thử với tải thật** khi có máy hút ẩm.
