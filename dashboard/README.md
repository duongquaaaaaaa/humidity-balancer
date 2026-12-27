# Dashboard

Thư mục dành cho giao diện theo dõi và điều khiển thiết bị qua MQTT. Toàn bộ giao diện là trang web trong [`web/`](web/).

## Trang web điều khiển (`web/`)

Trang HTML tĩnh kết nối thẳng tới Mosquitto qua MQTT over WebSocket (cổng 9001), không cần backend. Thư viện [MQTT.js](https://github.com/mqttjs/MQTT.js) 5.10.4 nằm sẵn trong `web/vendor/` nên trang chạy được trong LAN không có Internet.

- Đánh giá tiện nghi trong [`web/comfort.js`](web/comfort.js), tự tính từ RH và nhiệt độ theo các chuẩn: RH (WHO, ASHRAE 55, biểu đồ Sterling: lý tưởng 40–60%), vùng nhiệt độ tiện nghi (ASHRAE 55), thang điểm sương NWS, chỉ số nhiệt NOAA, nguy cơ đọng sương/nấm mốc và tỉ số ẩm ≤ 12 g/kg. Mức tổng (lý tưởng, dễ chịu, khó chịu, không tốt cho sức khỏe) là mức xấu nhất, có bảng chi tiết từng tiêu chí.
- Mặt biểu cảm theo mức tổng: cười nhún nhảy, mỉm cười, mếu, mắt chữ X; đổ mồ hôi khi nóng, run và bông tuyết khi lạnh, giọt nước khi ẩm, vết nứt khi khô; khung nhấp nháy đỏ ở mức xấu nhất.
- Dự báo RH sau 15, 30 và 60 phút theo trạng thái máy:
  - **Tốc độ đổi RH.** Mỗi trạng thái (tắt máy, phun sương, hút ẩm) có một tốc độ riêng, học từ lịch sử. Trang dùng các đoạn chạy liên tục ≥ 8 phút, bỏ 3 phút đầu. Chưa đủ dữ liệu thì dùng giá trị mặc định +6, −6 và 0 %/giờ.
  - **Chỉnh theo xu hướng.** Khi trạng thái hiện tại đã kéo dài ≥ 5 phút, tốc độ được chỉnh theo xu hướng thực tế của trạng thái đó.
  - **Mô phỏng.** Trang mô phỏng từng phút trong 2 giờ theo đúng luật bật tắt của ESP32: khung độ ẩm, thời gian chạy/nghỉ tối thiểu, thời gian chờ chuyển máy. Bộ định thời lấy theo bản firmware đang chạy (`sim_timers` trong `meta`: `bench`/`wokwi` dùng thời gian rút ngắn). Ở Manual, máy được giả định giữ nguyên trạng thái.
  - **Kết quả.** Kèm khoảng tin cậy, xác suất RH trong dải sau 60 phút và nguy cơ chạm 70%. Biểu đồ tô màu theo trạng thái máy, có mốc máy dự kiến tự bật/tắt. Trang đưa nhận định như “Máy hút ẩm dự kiến tự bật sau khoảng 17 phút”.
- Phân tích 24 giờ và lời khuyên: tỉ lệ thời gian RH lý tưởng và trong khung, RH trung bình/cao nhất, số giờ ≥ 70%, thời gian chạy từng máy; tốc độ máy hút ẩm/phun sương thay đổi RH (phát hiện máy chạy mà RH không đổi), tốc độ phòng tự hấp ẩm khi tắt máy, khung giờ RH cao điểm (cần ≥ 2 ngày). Lời khuyên gộp từ đánh giá hiện tại và lịch sử.
- Lịch sử (RH, nhiệt độ, trạng thái máy) lưu trong `localStorage` của trình duyệt tối đa 7 ngày: 6 giờ gần nhất giữ từng điểm, cũ hơn gộp trung bình 5 phút. Chỉ tích lũy khi trang đang mở, và mỗi trình duyệt có một bản riêng. Hướng phát triển là lưu lịch sử trên máy chủ để trang đọc từ đó (xem [README chính](../README.md#hướng-phát-triển)).
- Xem RH, nhiệt độ, điểm sương, chỉ số nhiệt, tiện nghi, Wi-Fi và trạng thái FSM; thanh độ ẩm cho thấy RH so với khung. Thẻ “Khung phù hợp” so độ ẩm với khung ESP32 tự tính theo nhiệt độ phòng, và nhiệt độ với vùng tiện nghi 23–27 °C.
- Cảnh báo `sensor_fault`, `mold_risk`, `wifi_lost` và thiết bị offline (LWT).
- Chuyển Auto/Manual, bật/tắt máy phun sương và máy hút ẩm (chỉ ở Manual, có thời gian bật tay 1–240 phút), offset hiệu chỉnh, `reset_fault` khi ở `FAULT`. Bật tắt tay có hiệu lực ngay, không phải chờ giữa các lần. ESP32 mất kết nối broker quá 10 giây thì tự về Auto.
- Nút nền sáng/tối ở đầu trang; lựa chọn lưu trong trình duyệt, chưa chọn thì theo hệ thống.
- Bố cục tự đổi theo màn hình: một cột trên điện thoại, 2 cột từ 1200px và 3 cột từ 1500px trên máy tính.
- Mỗi lệnh có `cmd_id` mới; nhật ký hiển thị kết quả từ `cmd/ack` (OK, từ chối kèm lý do, hoặc không phản hồi sau 6 giây). Nhật ký lưu trong `localStorage` (100 lệnh gần nhất) nên còn sau khi tải lại trang, và ghi cả lệnh do trình duyệt khác gửi trong lúc trang đang mở.
- Tự liệt kê các thiết bị thấy dưới `home/humidity/+/`.

### Chạy

```bash
docker compose up -d mosquitto web
```

Mở `http://<IP máy chạy Docker>:8080` trên máy tính hoặc điện thoại cùng Wi-Fi, đăng nhập bằng tài khoản `dashboard`. Ô máy chủ tự điền IP của trang. Tùy chọn “Giữ đăng nhập khi tải lại trang” lưu mật khẩu trong `sessionStorage`: còn khi tải lại trang, tự xóa khi đóng tab hoặc đăng xuất. Mật khẩu không bao giờ được lưu lâu dài trên trình duyệt.

Trang dùng `ws://` không mã hóa nên phải mở bằng `http://`, không mở qua `https://`. Mở trực tiếp tệp `index.html` (file://) cũng được, khi đó tự nhập IP broker.
