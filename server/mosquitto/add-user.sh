#!/usr/bin/env bash
# Thêm hoặc đổi mật khẩu một tài khoản MQTT (hỏi mật khẩu, không lưu vào lịch sử shell).
# Dùng: server/mosquitto/add-user.sh <tên>
# Nếu broker đang chạy: docker compose restart mosquitto
set -euo pipefail

if [ $# -ne 1 ]; then
  echo "Dùng: $0 <tên tài khoản>" >&2
  exit 1
fi

config_dir="$(cd "$(dirname "$0")/config" && pwd)"
create_flag=""
[ -e "$config_dir/passwd" ] || create_flag="-c"

docker run --rm -it -v "$config_dir:/mosquitto/config" eclipse-mosquitto:2.0 sh -c '
  mosquitto_passwd '"$create_flag"' /mosquitto/config/passwd "$1" &&
  chown mosquitto:mosquitto /mosquitto/config/passwd &&
  chmod 0600 /mosquitto/config/passwd
' sh "$1"
