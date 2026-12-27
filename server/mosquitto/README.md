# MQTT broker (Mosquitto)

Broker Mosquitto 2.0 chạy bằng Docker Compose trên một máy trong mạng LAN. ESP32 kết nối tới broker qua Wi-Fi, và dashboard hoặc MQTTX gửi lệnh điều khiển qua broker. Broker không cho kết nối ẩn danh; quyền theo topic nằm trong [`config/acl`](config/acl). Quy ước topic nằm trong [README chính](../../README.md#giao-tiếp-mqtt).

| Cổng | Giao thức | Dùng cho |
| --- | --- | --- |
| 1883 | MQTT TCP | ESP32, MQTTX |
| 9001 | MQTT qua WebSocket | Dashboard trên trình duyệt |

Persistence bật, nên bản tin retained (`meta`, `status`, `config`) còn sau khi khởi động lại broker.

## Tài khoản

| Tài khoản | Quyền |
| --- | --- |
| `<DEVICE_ID>` (ví dụ `humidity-ctrl-g12-single`) | Ghi `meta`, `telemetry`, `status`, `cmd/ack`; đọc `cmd`, `config`, chỉ trong `home/humidity/<DEVICE_ID>/` |
| `dashboard` | Đọc `home/humidity/#`; ghi `cmd`, `config` |

Tên tài khoản của ESP32 phải trùng `DEVICE_ID`, vì ACL dùng `%u` để giới hạn mỗi thiết bị trong topic của chính nó.

## 1. Chạy broker

Cần Docker và plugin Compose (Arch: `sudo pacman -S docker docker-compose && sudo systemctl enable --now docker`).

```bash
# Tạo tài khoản (lệnh hỏi mật khẩu); tệp passwd không được commit
server/mosquitto/add-user.sh humidity-ctrl-g12-single
server/mosquitto/add-user.sh dashboard

docker compose up -d mosquitto
docker compose logs -f mosquitto
```

Sau khi thêm hoặc đổi mật khẩu khi broker đang chạy: `docker compose restart mosquitto`. Thư mục `config/` được gắn chỉ đọc vào container, nên broker không sửa được cấu hình. Các tệp trong đó thuộc user `mosquitto` (uid 1883) như Mosquitto yêu cầu, nên sửa `acl` cần `sudo`. Nếu máy có tường lửa, mở cổng 1883 (và 9001 nếu dùng dashboard trên trình duyệt) cho mạng LAN.

## 2. Nối ESP32 qua Wi-Fi

1. Lấy IP LAN của máy chạy broker: `ip -4 addr`. Nên đặt IP tĩnh hoặc DHCP reservation trên router để IP không đổi.
2. Chép `firmware/include/secrets.h.example` thành `firmware/include/secrets.h` (đã nằm trong `.gitignore`) và điền Wi-Fi 2.4 GHz, `MQTT_HOST` là IP ở bước 1, `MQTT_USER` là `DEVICE_ID`, `MQTT_PASS` là mật khẩu vừa tạo.
3. Nạp `bench` hoặc `esp32dev`. Serial Monitor phải in `[MQTT] connected`; log broker hiện `New client connected ... u'humidity-ctrl-g12-single'`.

ESP32 và máy chạy broker phải cùng mạng Wi-Fi/LAN. Bản `wokwi` bỏ qua `secrets.h` và vẫn dùng `broker.hivemq.com`, vì mô phỏng không tới được mạng LAN.

## 3. Điều khiển

Cách dễ nhất là trang web trong [`dashboard/web/`](../../dashboard/README.md): chạy `docker compose up -d web` rồi mở `http://<IP broker>:8080`.

Cũng có thể dùng MQTTX (hoặc ứng dụng MQTT trên điện thoại cùng Wi-Fi): host là IP của broker, cổng 1883, tài khoản `dashboard`. Đăng ký `home/humidity/#` để xem số liệu, gửi lệnh JSON vào `home/humidity/<DEVICE_ID>/cmd` với QoS 1 và xem kết quả ở `cmd/ack`.

Hoặc dùng dòng lệnh trên máy chạy broker:

```bash
# Theo dõi
docker compose exec mosquitto mosquitto_sub -u dashboard -P '<mật khẩu>' -t 'home/humidity/#' -v

# Chuyển sang chế độ tay rồi bật máy phun sương 1 phút
docker compose exec mosquitto mosquitto_pub -u dashboard -P '<mật khẩu>' -q 1 \
  -t home/humidity/humidity-ctrl-g12-single/cmd \
  -m '{"cmd_id":"c1","cmd":"set_mode","mode":"manual"}'
docker compose exec mosquitto mosquitto_pub -u dashboard -P '<mật khẩu>' -q 1 \
  -t home/humidity/humidity-ctrl-g12-single/cmd \
  -m '{"cmd_id":"c2","cmd":"mist","state":"on","duration_min":1}'
```

Danh sách lệnh đầy đủ nằm ở mục 7 của [`firmware/PROJECT_SPEC_AGENT.md`](../../firmware/PROJECT_SPEC_AGENT.md). Mỗi lệnh cần `cmd_id` mới; lệnh trùng `cmd_id` bị từ chối với ack `duplicate cmd_id`.

## Chưa làm

Chưa có TLS (cổng 8883, WSS). Firmware đang dùng `WiFiClient` thường; bật TLS cần đổi sang `WiFiClientSecure` và nạp CA vào ESP32. Chỉ chạy broker này trong mạng LAN tin cậy, không mở cổng ra Internet.
