# Dashboard

Thư mục dành cho giao diện theo dõi và điều khiển thiết bị qua MQTT. Hiện có trang web điều khiển trong [`web/`](web/); flow Node-RED và Grafana (lịch sử RH, nhiệt độ) sẽ bổ sung sau.

## Trang web điều khiển (`web/`)

Trang HTML tĩnh kết nối thẳng tới Mosquitto qua MQTT over WebSocket (cổng 9001), không cần backend. Thư viện [MQTT.js](https://github.com/mqttjs/MQTT.js) 5.10.4 nằm sẵn trong `web/vendor/` nên trang chạy được trong LAN không có Internet.

- Đánh giá tiện nghi trong [`web/comfort.js`](web/comfort.js), tự tính từ RH và nhiệt độ theo các chuẩn: RH (WHO, ASHRAE 55, biểu đồ Sterling: lý tưởng 40–60%), vùng nhiệt độ tiện nghi (ASHRAE 55), thang điểm sương NWS, chỉ số nhiệt NOAA, nguy cơ đọng sương/nấm mốc và tỉ số ẩm ≤ 12 g/kg. Mức tổng (lý tưởng, dễ chịu, khó chịu, không tốt cho sức khỏe) là mức xấu nhất, có bảng chi tiết từng tiêu chí.
- Mặt biểu cảm theo mức tổng: cười nhún nhảy, mỉm cười, mếu, mắt chữ X; đổ mồ hôi khi nóng, run và bông tuyết khi lạnh, giọt nước khi ẩm, vết nứt khi khô; khung nhấp nháy đỏ ở mức xấu nhất.
- Dự báo RH sau 15, 30 và 60 phút: hồi quy tuyến tính có trọng số (chu kỳ bán rã 10 phút) trên 30 phút gần nhất, kèm khoảng sai số, biểu đồ 60 phút qua và 60 phút tới, và nhận định như “RH sẽ vượt 50% sau khoảng 12 phút → máy hút ẩm sẽ tự bật”. Dự báo giả định máy giữ nguyên trạng thái; cần ít nhất 3 phút số liệu.
- Phân tích 24 giờ và lời khuyên: tỉ lệ thời gian RH lý tưởng và trong ngưỡng, RH trung bình/cao nhất, số giờ ≥ 70%, thời gian chạy từng máy; tốc độ máy hút ẩm/phun sương thay đổi RH (phát hiện máy chạy mà RH không đổi), tốc độ phòng tự hấp ẩm khi tắt máy, khung giờ RH cao điểm (cần ≥ 2 ngày). Lời khuyên gộp từ đánh giá hiện tại và lịch sử.
- Lịch sử (RH, nhiệt độ, trạng thái máy) lưu trong `localStorage` của trình duyệt tối đa 7 ngày: 6 giờ gần nhất giữ từng điểm, cũ hơn gộp trung bình 5 phút. Chỉ tích lũy khi trang đang mở.
- Xem RH, nhiệt độ, điểm sương, chỉ số nhiệt, tiện nghi, Wi-Fi và trạng thái FSM; thanh ngưỡng cho thấy RH so với dải bật/tắt.
- Cảnh báo `sensor_fault`, `mold_risk`, `wifi_lost` và thiết bị offline (LWT).
- Chuyển Auto/Manual, bật/tắt máy phun sương và máy hút ẩm (chỉ ở Manual, có thời gian bật tay 1–240 phút), đổi ngưỡng, offset hiệu chỉnh, `reset_fault` khi ở `FAULT`.
- Mỗi lệnh có `cmd_id` mới; nhật ký hiển thị kết quả từ `cmd/ack` (OK, từ chối kèm lý do, hoặc không phản hồi sau 6 giây). Nhật ký lưu trong `localStorage` (100 lệnh gần nhất) nên còn sau khi tải lại trang, và ghi cả lệnh do trình duyệt khác gửi trong lúc trang đang mở.
- Tự liệt kê các thiết bị thấy dưới `home/humidity/+/`.

### Chạy

```bash
docker compose up -d mosquitto web
```

Mở `http://<IP máy chạy Docker>:8080` trên máy tính hoặc điện thoại cùng Wi-Fi, đăng nhập bằng tài khoản `dashboard`. Ô máy chủ tự điền IP của trang. Tùy chọn “Giữ đăng nhập khi tải lại trang” lưu mật khẩu trong `sessionStorage`: còn khi tải lại trang, tự xóa khi đóng tab hoặc đăng xuất. Mật khẩu không bao giờ được lưu lâu dài trên trình duyệt.

Trang dùng `ws://` không mã hóa nên phải mở bằng `http://`, không mở qua `https://`. Mở trực tiếp tệp `index.html` (file://) cũng được, khi đó tự nhập IP broker.
