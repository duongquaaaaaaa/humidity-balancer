// Trang điều khiển Humidity Balancer: kết nối Mosquitto qua MQTT over WebSocket.
// Topic: home/humidity/<device_id>/{meta,telemetry,status,cmd,cmd/ack,config}
"use strict";

const PREFIX = "home/humidity/";
const ACK_TIMEOUT_MS = 6000;
const STALE_MS = 30000; // telemetry mỗi 10 s; quá 30 s coi là cũ
const STORE = "hb-dashboard";

const FSM_TEXT = {
  BOOT_DELAY: "Đang khởi động",
  IDLE: "Nghỉ",
  HUMIDIFYING: "Đang phun sương",
  DEHUMIDIFYING: "Đang hút ẩm",
  FAULT: "Lỗi",
};
const COMFORT_TEXT = { good: "Tốt", ok: "Ổn", poor: "Kém", bad: "Rất kém", unknown: "--" };
const ALERT_TEXT = {
  sensor_fault: "Lỗi cảm biến: không có số đo hợp lệ, cả hai máy đã tắt",
  wifi_lost: "ESP32 báo từng mất Wi-Fi",
  mold_risk: "Nguy cơ nấm mốc: RH cao kéo dài hoặc gần điểm sương",
};

const $ = (id) => document.getElementById(id);
const devices = new Map(); // id -> { meta, status, telemetry, telAt }
const pending = new Map(); // cmd_id -> { li, timer }
let client = null;
let everConnected = false;
let selected = null;
let thDirty = false;
let calDirty = false;

// ---------------------------------------------------------------- lưu trữ
function loadSaved() {
  try { return JSON.parse(localStorage.getItem(STORE)) || {}; } catch { return {}; }
}
// Mật khẩu chỉ giữ trong sessionStorage: còn khi tải lại trang, tự xóa khi đóng tab
const PASS_KEY = STORE + ":pass";
const getPass = () => sessionStorage.getItem(PASS_KEY) || "";
const setPass = (p) => (p ? sessionStorage.setItem(PASS_KEY, p) : sessionStorage.removeItem(PASS_KEY));
function save(obj) {
  localStorage.setItem(STORE, JSON.stringify({ ...loadSaved(), ...obj }));
}

// ---------------------------------------------------------------- nền sáng/tối
const THEME_KEY = STORE + ":theme";
function applyTheme(theme) {
  document.documentElement.dataset.theme = theme;
  // nút ghi chế độ sẽ chuyển sang
  $("themeBtn").textContent = theme === "dark" ? "☀️ Nền sáng" : "🌙 Nền tối";
}
function initTheme() {
  const root = document.documentElement;
  applyTheme(root.dataset.theme);
  $("themeBtn").onclick = () => {
    const next = root.dataset.theme === "dark" ? "light" : "dark";
    try { localStorage.setItem(THEME_KEY, next); } catch {}
    applyTheme(next);
  };
  // chưa tự chọn thì đổi theo hệ thống
  matchMedia("(prefers-color-scheme: dark)").addEventListener("change", (e) => {
    let saved = null;
    try { saved = localStorage.getItem(THEME_KEY); } catch {}
    if (!saved) applyTheme(e.matches ? "dark" : "light");
  });
}

// ---------------------------------------------------------------- đăng nhập
function initLogin() {
  const s = loadSaved();
  // bản cũ lưu mật khẩu lâu dài trong localStorage: chuyển sang sessionStorage rồi xóa
  if (s.pass) { setPass(s.pass); save({ pass: undefined }); }
  s.pass = getPass();
  const pageHost = location.protocol.startsWith("http") ? location.hostname : "";
  $("fHost").value = s.host || pageHost || "";
  $("fPort").value = s.port || 9001;
  $("fUser").value = s.user || "dashboard";
  if (s.pass) { $("fPass").value = s.pass; $("fRemember").checked = true; }
  selected = s.device || null;

  $("loginForm").addEventListener("submit", (e) => {
    e.preventDefault();
    const cfg = {
      host: $("fHost").value.trim(),
      port: Number($("fPort").value),
      user: $("fUser").value.trim(),
      pass: $("fPass").value,
    };
    save({ host: cfg.host, port: cfg.port, user: cfg.user });
    setPass($("fRemember").checked ? cfg.pass : "");
    connect(cfg);
  });
  if (s.host && s.pass) connect({ host: s.host, port: s.port, user: s.user, pass: s.pass });
}

// ---------------------------------------------------------------- MQTT
function connect(cfg) {
  if (client) client.end(true);
  everConnected = false;
  $("connectBtn").disabled = true;
  $("loginMsg").textContent = `Đang kết nối ws://${cfg.host}:${cfg.port} ...`;
  setPill("brokerPill", "wait", "Broker: đang nối");

  client = mqtt.connect(`ws://${cfg.host}:${cfg.port}`, {
    username: cfg.user,
    password: cfg.pass,
    clientId: "web-" + Math.random().toString(16).slice(2, 10),
    clean: true,
    connectTimeout: 8000,
    reconnectPeriod: 3000,
    keepalive: 30,
  });

  client.on("connect", () => {
    everConnected = true;
    $("connectBtn").disabled = false;
    $("loginMsg").textContent = "";
    $("loginCard").hidden = true;
    $("app").hidden = false;
    $("logoutBtn").hidden = false;
    setPill("brokerPill", "on", "Broker: đã nối");
    client.subscribe(PREFIX + "#", { qos: 1 }, (err, granted) => {
      if (err || (granted && granted.some((g) => g.qos === 128))) {
        toast("Không đăng ký được topic: kiểm tra ACL của tài khoản");
      }
    });
    render();
  });

  client.on("reconnect", () => setPill("brokerPill", "wait", "Broker: nối lại..."));
  client.on("offline", () => setPill("brokerPill", "off", "Broker: ngắt"));
  client.on("close", () => {
    if (!everConnected) {
      $("connectBtn").disabled = false;
      setPill("brokerPill", "off", "Broker: ngắt");
    }
    render();
  });
  client.on("error", (err) => {
    const msg = /authori|password|bad user/i.test(err.message)
      ? "Sai tài khoản hoặc mật khẩu"
      : err.message;
    if (!everConnected) {
      $("loginMsg").textContent = "Lỗi: " + msg;
      $("connectBtn").disabled = false;
      client.end(true);
    } else {
      toast("Lỗi MQTT: " + msg);
    }
  });

  client.on("message", onMessage);

  // Không tới được broker: mqtt.js chỉ báo close, không báo error
  setTimeout(() => {
    if (client && !everConnected && !client.connected) {
      $("loginMsg").textContent =
        "Không tới được broker. Kiểm tra IP, cổng 9001, broker đã chạy và cùng mạng Wi-Fi.";
      $("connectBtn").disabled = false;
    }
  }, 9000);
}

function disconnect() {
  if (client) client.end(true);
  client = null;
  devices.clear();
  setPass("");
  $("fPass").value = "";
  $("fRemember").checked = false;
  $("app").hidden = true;
  $("loginCard").hidden = false;
  $("logoutBtn").hidden = true;
  setPill("brokerPill", "off", "Broker: ngắt");
  setPill("devicePill", "off", "Thiết bị: ?");
  $("deviceLine").textContent = "Chưa kết nối";
}

function onMessage(topic, payload) {
  if (!topic.startsWith(PREFIX)) return;
  const parts = topic.slice(PREFIX.length).split("/");
  const id = parts.shift();
  const kind = parts.join("/");
  let data = null;
  if (payload.length) {
    try { data = JSON.parse(payload.toString()); } catch { return; }
  }
  if (!devices.has(id)) devices.set(id, {});
  const d = devices.get(id);

  switch (kind) {
    case "meta": d.meta = data; break;
    case "status": d.status = data; break;
    case "telemetry":
      d.telemetry = data;
      d.telAt = Date.now();
      if (data && typeof data.rh === "number") {
        const st = d.status || {};
        const flags = (st.mist ? 1 : 0) | (st.dehum ? 2 : 0);
        addHistory(id, d.telAt, data.rh, typeof data.t === "number" ? data.t : null, flags);
      }
      break;
    case "cmd/ack": onAck(data); return;
    case "cmd": onOtherCmd(id, payload.toString()); return;
    default: return;
  }
  if (!selected || !devices.has(selected)) selected = id;
  if (kind === "meta" || !$("deviceSelect").querySelector(`option[value="${CSS.escape(id)}"]`)) fillDeviceSelect();
  if (id === selected) render();
}

// ---------------------------------------------------------------- lệnh
function newCmdId() {
  return "web-" + Date.now().toString(36) + Math.random().toString(36).slice(2, 5);
}

function sendCmd(body, onOk) {
  if (!client || !client.connected || !selected) { toast("Chưa kết nối broker"); return null; }
  const cmd = { cmd_id: newCmdId(), ...body };
  const text = JSON.stringify(cmd);
  const id = String(cmd.cmd_id);
  myCmdIds.add(id);
  addLog({ id, t: Date.now(), device: selected, text, res: "wait", src: "me" });
  client.publish(PREFIX + selected + "/cmd", text, { qos: 1 }, (err) => {
    if (err) finishLog(id, "fail", "không gửi được: " + err.message);
  });
  const timer = setTimeout(() => finishLog(id, "timeout", "ESP32 không phản hồi"), ACK_TIMEOUT_MS);
  pending.set(id, { timer, onOk });
  return id;
}

// ---------------------------------------------------------------- nhật ký lệnh (lưu trong localStorage)
const LOG_KEY = STORE + ":log";
const LOG_MAX = 100;
const myCmdIds = new Set();
let logEntries = [];
try { logEntries = JSON.parse(localStorage.getItem(LOG_KEY)) || []; } catch { logEntries = []; }
// Lệnh còn "chờ" từ lần mở trước: ack không được giữ lại trên broker nên không biết kết quả
for (const e of logEntries) if (e.res === "wait") { e.res = "unknown"; e.reason = "trang đã tải lại trước khi có phản hồi"; }

function saveLog() {
  try { localStorage.setItem(LOG_KEY, JSON.stringify(logEntries)); } catch {}
}

function addLog(entry) {
  if (logEntries.some((e) => e.id === entry.id)) return;
  logEntries.unshift(entry);
  if (logEntries.length > LOG_MAX) logEntries.length = LOG_MAX;
  saveLog();
  renderLog();
}

// Lệnh do trình duyệt/điện thoại khác gửi (tài khoản dashboard đọc được topic cmd)
function onOtherCmd(device, payload) {
  let id = null;
  try { id = String(JSON.parse(payload).cmd_id); } catch {}
  if (!id || myCmdIds.has(id)) return;
  addLog({ id, t: Date.now(), device, text: payload, res: "wait", src: "other" });
  setTimeout(() => {
    const e = logEntries.find((x) => x.id === id);
    if (e && e.res === "wait") { e.res = "timeout"; e.reason = "ESP32 không phản hồi"; saveLog(); renderLog(); }
  }, ACK_TIMEOUT_MS);
}

function onAck(ack) {
  if (!ack || ack.cmd_id == null) return;
  const id = String(ack.cmd_id);
  finishLog(id, ack.ok ? "ok" : "fail", ack.reason);
}

function finishLog(id, res, reason) {
  const e = logEntries.find((x) => x.id === id);
  if (!e) return;
  const p = pending.get(id);
  if (p) { clearTimeout(p.timer); pending.delete(id); }
  // ack đến muộn sau khi đã báo "không phản hồi" vẫn được cập nhật
  if (e.res !== "wait" && !(e.res === "timeout" && (res === "ok" || res === "fail"))) return;
  e.res = res;
  e.reason = res === "ok" ? undefined : reason;
  saveLog();
  renderLog();
  if (e.src === "me") {
    toast(res === "ok" ? "ESP32 đã nhận lệnh" : res === "fail" ? "Bị từ chối: " + (reason || "?") : reason);
    if (res === "ok" && p && p.onOk) p.onOk();
  }
}

const RES_TEXT = { wait: "chờ...", ok: "OK", fail: "từ chối", timeout: "không phản hồi", unknown: "không rõ" };

function renderLog() {
  const ol = $("log");
  ol.innerHTML = "";
  const today = new Date().toDateString();
  for (const e of logEntries) {
    const li = document.createElement("li");
    const d = new Date(e.t);
    const t = document.createElement("time");
    t.textContent = d.toDateString() === today
      ? d.toLocaleTimeString("vi-VN")
      : d.toLocaleDateString("vi-VN", { day: "2-digit", month: "2-digit" }) + " " + d.toLocaleTimeString("vi-VN", { hour: "2-digit", minute: "2-digit" });
    const c = document.createElement("code");
    c.textContent = e.text;
    const r = document.createElement("span");
    r.className = "res " + ({ ok: "ok", fail: "fail", timeout: "fail", wait: "wait", unknown: "wait" }[e.res] || "wait");
    r.textContent = RES_TEXT[e.res] || e.res;
    li.append(t, c, r);
    const notes = [];
    if (e.src === "other") notes.push("gửi từ trình duyệt khác");
    if (devices.size > 1 && e.device) notes.push(e.device);
    if (e.reason) notes.push(e.reason);
    if (notes.length) {
      const why = document.createElement("span");
      why.className = "reason" + (e.reason && e.res !== "unknown" ? "" : " muted");
      why.textContent = notes.join(" · ");
      li.append(why);
    }
    ol.append(li);
  }
  $("logEmpty").hidden = logEntries.length > 0;
}

function initControls() {
  $("logoutBtn").onclick = disconnect;
  $("clearLog").onclick = () => { logEntries = []; saveLog(); renderLog(); };
  $("deviceSelect").onchange = (e) => {
    selected = e.target.value;
    save({ device: selected });
    thDirty = calDirty = false;
    render();
  };

  document.querySelectorAll(".seg button").forEach((b) => {
    b.onclick = () => {
      if (b.dataset.mode === "demo" && !confirm(
        "Chế độ Demo bỏ 3 phút nghỉ bảo vệ máy nén.\n\n" +
        "Chỉ dùng khi relay 2 đang nối quạt mini, KHÔNG dùng với máy hút ẩm thật. Bật Demo?")) return;
      sendCmd({ cmd: "set_mode", mode: b.dataset.mode });
    };
  });

  document.querySelectorAll("button[data-dev]").forEach((b) => {
    b.onclick = () => {
      const body = { cmd: b.dataset.dev, state: b.dataset.state };
      if (b.dataset.state === "on") {
        const m = Math.round(Number($("durMin").value));
        if (!(m >= 1 && m <= 240)) { toast("Thời gian bật tay phải từ 1 đến 240 phút"); return; }
        body.duration_min = m;
      }
      sendCmd(body);
    };
  });

  $("resetFaultBtn").onclick = () => sendCmd({ cmd: "reset_fault" });

  ["thLow", "thTarget", "thHigh"].forEach((id) => $(id).addEventListener("input", () => { thDirty = true; }));
  $("calOffset").addEventListener("input", () => { calDirty = true; });

  $("thForm").addEventListener("submit", (e) => {
    e.preventDefault();
    const low = Number($("thLow").value), target = Number($("thTarget").value), high = Number($("thHigh").value);
    const err = high - low < 5 ? "Cao − thấp phải ≥ 5"
      : !(low < target && target < high) ? "Cần thấp < đích < cao"
      : (low < 20 || high > 80) ? "Ngưỡng phải nằm trong 20–80" : null;
    if (err) { toast(err); return; }
    sendCmd({ cmd: "set_threshold", low, target, high }, () => { thDirty = false; });
  });

  $("calForm").addEventListener("submit", (e) => {
    e.preventDefault();
    const off = Number($("calOffset").value);
    if (!(Math.abs(off) <= 10)) { toast("Offset phải trong ±10"); return; }
    sendCmd({ cmd: "calibrate", rh_offset: off }, () => { calDirty = false; });
  });
}

// ---------------------------------------------------------------- hiển thị
function fillDeviceSelect() {
  const sel = $("deviceSelect");
  sel.innerHTML = "";
  for (const id of [...devices.keys()].sort()) {
    const o = document.createElement("option");
    o.value = id;
    o.textContent = id;
    sel.append(o);
  }
  if (selected) sel.value = selected;
}

function fmt(v, unit, digits = 1) {
  return typeof v === "number" ? v.toFixed(digits) + unit : "--";
}

function setPill(id, state, text) {
  $(id).dataset.state = state;
  $(id).textContent = text;
}

function render() {
  const d = devices.get(selected) || {};
  const st = d.status || {};
  const tel = d.telemetry || {};
  const brokerUp = !!(client && client.connected);
  const online = st.online === true;
  const canCmd = brokerUp && online;

  // đầu trang
  $("deviceLine").textContent = selected
    ? `${selected}${d.meta ? ` · fw ${d.meta.fw}${d.meta.ip ? " · " + d.meta.ip : ""}` : ""}`
    : "Đang chờ thiết bị gửi dữ liệu...";
  if (!selected) setPill("devicePill", "wait", "Thiết bị: chưa thấy");
  else if (online) setPill("devicePill", "on", "Thiết bị: online");
  else setPill("devicePill", "off", "Thiết bị: offline");

  // cảnh báo
  const alerts = $("alerts");
  alerts.innerHTML = "";
  const addAlert = (text, cls = "") => {
    const div = document.createElement("div");
    div.className = "alert " + cls;
    div.textContent = text;
    alerts.append(div);
  };
  if (selected && st.online === false) addAlert("ESP32 đang offline (mất kết nối broker). Vòng điều khiển cục bộ vẫn chạy.", "warn");
  for (const a of st.alerts || []) addAlert(ALERT_TEXT[a] || a, a === "wifi_lost" ? "warn" : "");

  // số đo
  const stale = !d.telAt || Date.now() - d.telAt > STALE_MS;
  const cur = renderMood(st, tel, stale);
  renderForecast(d, st);
  renderInsights(st, cur);
  document.querySelector(".hero").classList.toggle("stale", stale);
  $("vRh").textContent = typeof tel.rh === "number" ? tel.rh.toFixed(1) : "--";
  $("vT").textContent = fmt(tel.t, " °C");
  $("vDew").textContent = fmt(tel.dew_point, " °C");
  $("vHeat").textContent = fmt(tel.heat_index, " °C");
  const c = tel.comfort || st.comfort || "unknown";
  $("vComfort").textContent = COMFORT_TEXT[c] || c;
  $("vComfort").dataset.c = c;
  $("vRssi").textContent = typeof tel.wifi_rssi === "number" ? tel.wifi_rssi + " dBm" : "--";
  $("vFsm").textContent = FSM_TEXT[st.fsm] || st.fsm || "--";

  const th = st.threshold;
  if (th) {
    $("bandOk").style.left = th.low + "%";
    $("bandOk").style.width = th.high - th.low + "%";
    $("bandTarget").style.left = th.target + "%";
    $("bandText").textContent = `${th.low}–${th.high}% · đích ${th.target}%`;
  }
  if (typeof tel.rh === "number") {
    $("bandMarker").style.display = "block";
    $("bandMarker").style.left = Math.max(0, Math.min(100, tel.rh)) + "%";
  }

  // chế độ
  $("modeAuto").setAttribute("aria-pressed", st.mode === "auto");
  $("modeManual").setAttribute("aria-pressed", st.mode === "manual");
  $("modeDemo").setAttribute("aria-pressed", st.mode === "demo");
  const booting = st.fsm === "BOOT_DELAY";
  document.querySelectorAll(".seg button").forEach((b) => { b.disabled = !canCmd || booting; });
  $("modeHint").textContent = booting
    ? "ESP32 đang khởi động (chờ số đo ổn định, khoảng 30 giây). Sau đó mới đổi chế độ được."
    : st.mode === "demo"
    ? "Demo: bật tắt quạt và máy phun sương thoải mái, không phải chờ. Tắt máy này trước khi bật máy kia. Chỉ dùng khi relay 2 nối quạt mini; hết thời gian tự về Auto."
    : st.mode === "manual"
    ? "Manual: bật tắt bằng tay. Hết thời gian bật tay, ESP32 tự về Auto."
    : "Auto: ESP32 tự bật tắt máy theo ngưỡng. Chuyển sang Manual hoặc Demo để bật tắt bằng tay.";

  // máy
  for (const dev of ["mist", "dehum"]) {
    const on = st[dev] === true;
    $(dev + "Box").classList.toggle("on", on);
    $(dev + "State").textContent = st[dev] == null ? "--" : on ? "ĐANG BẬT" : "TẮT";
    document.querySelectorAll(`button[data-dev="${dev}"]`).forEach((b) => {
      b.disabled = !canCmd || (st.mode !== "manual" && st.mode !== "demo") || st.fsm === "FAULT";
    });
  }
  $("resetFaultBtn").hidden = st.fsm !== "FAULT";
  $("resetFaultBtn").disabled = !canCmd;

  // cài đặt: không ghi đè khi người dùng đang sửa
  if (th && !thDirty) {
    $("thLow").value = th.low;
    $("thTarget").value = th.target;
    $("thHigh").value = th.high;
  }
  if (typeof st.rh_offset === "number" && !calDirty) $("calOffset").value = st.rh_offset;
  document.querySelectorAll("#thForm button, #calForm button").forEach((b) => { b.disabled = !canCmd; });
}

// ---------------------------------------------------------------- mặt biểu cảm
const MOUTH = {
  good: "M36 74 Q60 100 84 74",
  ok: "M40 80 Q60 88 80 80",
  poor: "M40 86 Q60 78 80 86",
  bad: "M42 90 Q60 66 78 90",
  unknown: "M44 82 Q60 82 76 82",
};
const MOOD_TITLE = {
  good: "Dễ chịu",
  ok: "Tạm ổn",
  poor: "Hơi khó chịu",
  bad: "Rất khó chịu",
  unknown: "Chưa có số đo",
};
const WHY_TEXT = { hot: "🌡️ Nóng", cold: "❄️ Lạnh", humid: "💧 Ẩm", dry: "🏜️ Khô" };

const LEVEL_FACE = ["good", "ok", "poor", "bad"];
const LEVEL_TITLE = ["Lý tưởng", "Dễ chịu", "Khó chịu", "Không tốt cho sức khỏe"];
const TAG_WORD = { hot: "nóng", cold: "lạnh", humid: "ẩm", dry: "khô" };

function renderMood(st, tel, stale) {
  const card = $("moodCard");
  const have = typeof tel.rh === "number" && typeof tel.t === "number";
  const cur = have ? Comfort.evaluate(tel.t, tel.rh) : null;
  const c = cur ? LEVEL_FACE[cur.level] : "unknown";
  const tags = cur ? cur.tags : [];
  card.dataset.c = c;
  for (const k of ["hot", "cold", "humid", "dry"]) card.classList.toggle(k, tags.includes(k));
  card.classList.toggle("alarm", !!cur && cur.level >= 3 && !stale);
  $("mouth").style.d = `path("${MOUTH[c] || MOUTH.unknown}")`;
  $("moodTitle").textContent = cur ? LEVEL_TITLE[cur.level] : MOOD_TITLE.unknown;

  let sub;
  if (!cur) sub = "Đang chờ ESP32 gửi số đo...";
  else {
    const floor = cur.level >= 2 ? 2 : 1;
    const worst = cur.items.filter((i) => i.level >= floor).sort((a, b) => b.level - a.level).slice(0, 3);
    sub = worst.length
      ? worst.map((i) => `${i.name}: ${/^[A-Z]{2}/.test(i.text) ? i.text : i.text.charAt(0).toLowerCase() + i.text.slice(1)}`).join(". ") + "."
      : "Nhiệt độ, độ ẩm và điểm sương đều trong vùng tiện nghi.";
  }
  if (st.fsm === "HUMIDIFYING") sub += " Máy phun sương đang chạy.";
  if (st.fsm === "DEHUMIDIFYING") sub += " Máy hút ẩm đang chạy.";
  if (stale && cur) sub += " (số đo đã cũ)";
  $("moodSub").textContent = sub;

  const tagBox = $("moodTags");
  tagBox.innerHTML = "";
  for (const w of tags) {
    const t = document.createElement("span");
    t.className = "tag";
    t.textContent = WHY_TEXT[w] || TAG_WORD[w] || w;
    tagBox.append(t);
  }

  const ul = $("criteria");
  ul.innerHTML = "";
  $("criteriaBox").hidden = !cur;
  for (const i of cur ? cur.items : []) {
    const li = document.createElement("li");
    li.innerHTML = `<span class="lv lv${i.level}"></span><span></span><b></b><span class="txt"></span>`;
    li.children[1].textContent = i.name;
    li.children[2].textContent = i.value;
    li.children[3].textContent = i.text;
    const ref = document.createElement("span");
    ref.className = "ref";
    ref.textContent = i.ref;
    li.children[3].append(ref);
    ul.append(li);
  }
  return cur;
}

// ---------------------------------------------------------------- lịch sử và dự báo
const HIST_MS = 7 * 24 * 3600e3; // giữ 7 ngày
const RAW_MS = 6 * 3600e3;          // 6 giờ gần nhất giữ từng điểm 10 s
const BUCKET_MS = 5 * 60e3;         // cũ hơn: gộp trung bình 5 phút
const FIT_MS = 30 * 60e3;      // hồi quy trên 30 phút gần nhất
const HALF_LIFE_MS = 10 * 60e3; // điểm mới nặng ký hơn
const MIN_SPAN_MS = 3 * 60e3;  // cần ít nhất 3 phút số liệu
const VIEW_PAST_MS = 60 * 60e3;
const VIEW_FUTURE_MS = 60 * 60e3;

// Mô hình theo trạng thái máy: mỗi trạng thái (0 tắt, 1 phun sương, 2 hút ẩm)
// có một tốc độ đổi RH riêng, đo từ lịch sử; mô phỏng từng phút tới trước theo
// đúng luật bật tắt của ESP32, với bộ định thời của bản firmware đang chạy.
const SIM_STEP_MIN = 1;
const SIM_HORIZON_MIN = 120;          // mô phỏng 2 giờ, hiển thị 60 phút
const SEG_MIN_MS = 8 * 60e3;          // chỉ học từ đoạn chạy liên tục ≥ 8 phút
const SEG_SKIP_MS = 3 * 60e3;         // bỏ 3 phút đầu mỗi đoạn (máy chưa có tác dụng)
const LIVE_MIN_MS = 5 * 60e3;         // trạng thái hiện tại kéo dài ≥ 5 phút mới dùng xu hướng trực tiếp
// Giá trị mặc định khi chưa đủ lịch sử (%RH mỗi giờ) và độ bất định của chúng
const PRIOR_RATE = { 0: 0, 1: 6, 2: -6 };
const PRIOR_SE = 4;
// Luật của firmware: giới hạn cứng (%RH) và thời gian tối thiểu (phút).
// meta.sim_timers = true khi ESP32 chạy bản bench/wokwi (bộ định thời rút ngắn).
const FW = { hardMist: 70, hardDehum: 30 };
const FW_TIMERS = { mistMinOn: 1, mistMinOff: 1, dehumMinOn: 5, dehumMinOff: 3, lockout: 1 };
const FW_TIMERS_SHORT = { mistMinOn: 10 / 60, mistMinOff: 10 / 60, dehumMinOn: 10 / 60, dehumMinOff: 10 / 60, lockout: 5 / 60 };
const STATE_NAME = { 0: "tắt máy", 1: "phun sương", 2: "hút ẩm" };
const histKey = (id) => STORE + ":hist:" + id;
const histCache = new Map();
let histSaveTimer = null;

function getHistory(id) {
  if (!histCache.has(id)) {
    let h = [];
    try { h = JSON.parse(localStorage.getItem(histKey(id))) || []; } catch {}
    h = h.filter((p) => Array.isArray(p) && typeof p[1] === "number");
    compactHistory(h, Date.now());
    histCache.set(id, h);
  }
  return histCache.get(id);
}

function addHistory(id, t, rh, temp, flags) {
  const h = getHistory(id);
  const last = h[h.length - 1];
  if (last && t - last[0] < 2000) return; // tin nhắn retained trùng
  h.push([t, rh, temp, flags]);
  clearTimeout(histSaveTimer);
  histSaveTimer = setTimeout(() => {
    compactHistory(h, Date.now());
    try { localStorage.setItem(histKey(id), JSON.stringify(h)); } catch {}
  }, 1000);
}

// Bỏ điểm quá 7 ngày; điểm cũ hơn 6 giờ gộp thành trung bình 5 phút
function compactHistory(h, now) {
  const out = [];
  let bucket = null;
  const flush = () => {
    if (!bucket) return;
    const n = bucket.pts.length;
    const temps = bucket.pts.map((p) => p[2]).filter((v) => typeof v === "number");
    out.push([
      Math.round(bucket.pts.reduce((a, p) => a + p[0], 0) / n),
      Math.round((bucket.pts.reduce((a, p) => a + p[1], 0) / n) * 10) / 10,
      temps.length ? Math.round((temps.reduce((a, b) => a + b, 0) / temps.length) * 10) / 10 : null,
      bucket.pts.reduce((a, p) => a | (p[3] || 0), 0),
    ]);
    bucket = null;
  };
  for (const p of h) {
    if (now - p[0] > HIST_MS) continue;
    if (now - p[0] <= RAW_MS) { flush(); out.push(p); continue; }
    const k = Math.floor(p[0] / BUCKET_MS);
    if (!bucket || bucket.k !== k) { flush(); bucket = { k, pts: [] }; }
    bucket.pts.push(p);
  }
  flush();
  h.length = 0;
  h.push(...out);
}

// Hồi quy tuyến tính có trọng số mũ: rh ≈ a + b·(t − now)
function fitTrend(h, now, since = 0) {
  const pts = h.filter((p) => now - p[0] <= FIT_MS && p[0] >= since);
  if (pts.length < 6 || pts[pts.length - 1][0] - pts[0][0] < MIN_SPAN_MS) return null;
  let sw = 0, sx = 0, sy = 0, sxx = 0, sxy = 0;
  for (const [t, y] of pts) {
    const x = (t - now) / 60e3; // phút
    const w = Math.pow(0.5, (now - t) / HALF_LIFE_MS);
    sw += w; sx += w * x; sy += w * y; sxx += w * x * x; sxy += w * x * y;
  }
  const den = sw * sxx - sx * sx;
  if (Math.abs(den) < 1e-9) return null;
  const b = (sw * sxy - sx * sy) / den; // %RH mỗi phút
  const a = (sy - b * sx) / sw;
  let sse = 0;
  for (const [t, y] of pts) {
    const x = (t - now) / 60e3;
    const w = Math.pow(0.5, (now - t) / HALF_LIFE_MS);
    sse += w * (y - (a + b * x)) ** 2;
  }
  // DHT11 làm tròn 1% nên sai số tối thiểu ~0.5%
  const sigma = Math.max(0.5, Math.sqrt(sse / sw));
  const xMean = sx / sw;
  const varX = sxx / sw - xMean * xMean;
  const nEff = (sw * sw) / pts.reduce((acc, [t]) => acc + Math.pow(0.5, 2 * (now - t) / HALF_LIFE_MS), 0);
  const slopeSe = sigma / Math.sqrt(Math.max(varX * nEff, 1e-6));
  return { a, b, sigma, slopeSe, n: pts.length };
}

// Tốc độ đổi RH (%/giờ) của từng trạng thái máy, học từ toàn bộ lịch sử (≤ 7 ngày)
function learnRates(h) {
  const out = {};
  const groups = { 0: [], 1: [], 2: [] };
  let seg = null;
  const close = () => {
    if (!seg) return;
    const len = seg.pts[seg.pts.length - 1][0] - seg.pts[0][0];
    if (len >= SEG_MIN_MS && groups[seg.key]) {
      const body = seg.pts.filter((p) => p[0] - seg.pts[0][0] >= SEG_SKIP_MS);
      const k = slopePerHour(body);
      if (k != null) groups[seg.key].push({ k, w: len });
    }
    seg = null;
  };
  for (let i = 0; i < h.length; i++) {
    const p = h[i], key = (p[3] || 0) & 3;
    const gap = i && p[0] - h[i - 1][0] > 2 * BUCKET_MS;
    if (!seg || seg.key !== key || gap) { close(); seg = { key, pts: [] }; }
    seg.pts.push(p);
  }
  close();
  for (const key of [0, 1, 2]) {
    const g = groups[key];
    const W = g.reduce((a, x) => a + x.w, 0);
    if (!g.length || W < SEG_MIN_MS) { out[key] = { k: PRIOR_RATE[key], se: PRIOR_SE, hours: 0, prior: true }; continue; }
    const k = g.reduce((a, x) => a + x.k * x.w, 0) / W;
    const sd = g.length > 1 ? Math.sqrt(g.reduce((a, x) => a + x.w * (x.k - k) ** 2, 0) / W) : 2;
    out[key] = { k, se: Math.max(1, sd / Math.sqrt(g.length)), hours: W / 3600e3, prior: false };
  }
  return out;
}

function slopePerHour(pts) {
  if (pts.length < 4) return null;
  const t0 = pts[0][0];
  let n = 0, sx = 0, sy = 0, sxx = 0, sxy = 0;
  for (const [t, y] of pts) {
    const x = (t - t0) / 3600e3;
    n++; sx += x; sy += y; sxx += x * x; sxy += x * y;
  }
  const den = n * sxx - sx * sx;
  return Math.abs(den) < 1e-12 ? null : (n * sxy - sx * sy) / den;
}

// Mốc trạng thái máy hiện tại bắt đầu, và lần đổi gần nhất của từng máy
function stateTimes(h, now) {
  const last = { mist: null, dehum: null };
  let since = h.length ? h[0][0] : now;
  for (let i = h.length - 1; i > 0; i--) {
    const a = (h[i][3] || 0) & 3, b = (h[i - 1][3] || 0) & 3;
    if (a === b) continue;
    if (since === h[0][0]) since = h[i][0];
    if (last.mist == null && (a & 1) !== (b & 1)) last.mist = h[i][0];
    if (last.dehum == null && (a & 2) !== (b & 2)) last.dehum = h[i][0];
    if (last.mist != null && last.dehum != null) break;
  }
  return { since, last };
}

// Mô phỏng RH từng phút tới trước theo luật điều khiển của ESP32
function simulate(h, st, now, th, timers) {
  const pts = h.filter((p) => now - p[0] <= FIT_MS);
  if (pts.length < 6 || pts[pts.length - 1][0] - pts[0][0] < MIN_SPAN_MS) return null;

  const rates = learnRates(h);
  const { since, last } = stateTimes(h, now);
  const state0 = (st.mist ? 1 : 0) | (st.dehum ? 2 : 0);

  // Xu hướng trực tiếp của trạng thái hiện tại (chỉ từ lúc trạng thái bắt đầu)
  // Lịch sử có thể chưa kịp ghi trạng thái mới (status về trước telemetry)
  const histState = h.length ? (h[h.length - 1][3] || 0) & 3 : state0;
  const live = histState === state0 && now - since >= LIVE_MIN_MS ? fitTrend(h, now, since) : null;
  const all = fitTrend(h, now);
  const rh0 = (live || all).a;
  const sigma = (live || all).sigma;

  // Điều kiện phòng lúc này khác lịch sử bao nhiêu: áp độ lệch cho mọi trạng thái
  let offset = 0, liveUsed = false;
  if (live && rates[state0]) {
    offset = live.b * 60 - rates[state0].k;
    liveUsed = true;
  } else if (!live && histState === state0 && rates[state0].prior) {
    offset = all.b * 60 - rates[state0].k;   // chưa có gì tốt hơn xu hướng 30 phút
  }
  const rate = (s) => (rates[s].k + offset) / 60;                     // %/phút
  const se = (s) => (s === state0 && liveUsed ? live.slopeSe * 60 : rates[s].se) / 60;

  const auto = st.mode === "auto" && st.fsm !== "FAULT" && st.fsm !== "BOOT_DELAY";
  const frozen = st.fsm === "FAULT" || st.fsm === "BOOT_DELAY";
  let mist = !frozen && !!st.mist, dehum = !frozen && !!st.dehum;
  const ago = (t) => (t == null ? 1e9 : (now - t) / 60e3);
  let tMist = -ago(last.mist), tDehum = -ago(last.dehum);   // phút, âm = đã qua

  let y = rh0, drift = 0;
  const path = [{ m: 0, y, err: sigma, s: (mist ? 1 : 0) | (dehum ? 2 : 0) }];
  const events = [];
  for (let m = SIM_STEP_MIN; m <= SIM_HORIZON_MIN; m += SIM_STEP_MIN) {
    const s = (mist ? 1 : 0) | (dehum ? 2 : 0);
    y += rate(s) * SIM_STEP_MIN;
    drift += se(s) * SIM_STEP_MIN;
    y = Math.max(0, Math.min(100, y));
    const set = (dev, on, why) => {
      if (dev === "mist") { mist = on; tMist = m; } else { dehum = on; tDehum = m; }
      events.push({ m, dev, on, why, y });
    };
    // Giới hạn cứng: mọi chế độ
    if (mist && y >= FW.hardMist) set("mist", false, "RH chạm 70%, giới hạn an toàn");
    if (dehum && y <= FW.hardDehum) set("dehum", false, "RH chạm 30%, giới hạn an toàn");
    if (auto) {
      if (mist && y >= th.target && m - tMist >= timers.mistMinOn) set("mist", false, `RH lên ${th.target}%`);
      if (dehum && y <= th.target && m - tDehum >= timers.dehumMinOn) set("dehum", false, `RH về ${th.target}%`);
      if (!mist && !dehum) {
        if (y < th.low && m - tMist >= timers.mistMinOff && m - tDehum >= timers.lockout) set("mist", true, `RH dưới ${th.low}%`);
        else if (y > th.high && m - tDehum >= timers.dehumMinOff && m - tMist >= timers.lockout) set("dehum", true, `RH vượt ${th.high}%`);
      }
    }
    path.push({ m, y, err: Math.sqrt(sigma ** 2 + drift ** 2), s: (mist ? 1 : 0) | (dehum ? 2 : 0) });
  }
  return { path, events, rates, state0, offset, liveUsed, auto, rh0, sinceMin: (now - since) / 60e3 };
}

// Xác suất phân phối chuẩn
function normCdf(z) {
  const t = 1 / (1 + 0.3275911 * Math.abs(z) / Math.SQRT2);
  const e = 1 - (((((1.061405429 * t - 1.453152027) * t) + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-(z * z) / 2);
  return z >= 0 ? (1 + e) / 2 : (1 - e) / 2;
}

function at(sim, m) { return sim.path[Math.min(sim.path.length - 1, Math.round(m / SIM_STEP_MIN))]; }

function fmtDur(m) {
  if (m < 1) return "chưa tới 1 phút";
  if (m < 60) return `khoảng ${Math.round(m)} phút`;
  const h = Math.floor(m / 60), r = Math.round(m % 60);
  return `khoảng ${h} giờ${r ? " " + r + " phút" : ""}`;
}

function renderInsights(st, cur) {
  const th = st.threshold || { low: 40, target: 45, high: 50 };
  const h = selected ? getHistory(selected) : [];
  const stats = Comfort.analyze(h, Date.now(), th);
  const box = $("anStats");
  box.innerHTML = "";
  const tile = (label, value, small) => {
    const div = document.createElement("div");
    div.className = "metric";
    div.innerHTML = "<span></span><b></b>";
    div.children[0].textContent = label;
    div.children[1].textContent = value;
    if (small) {
      const sm = document.createElement("small");
      sm.textContent = " " + small;
      div.children[1].append(sm);
    }
    box.append(div);
  };
  const hm = (t) => new Date(t).toLocaleTimeString("vi-VN", { hour: "2-digit", minute: "2-digit" });
  const hrs = (v) => (v < 1 ? `${Math.round(v * 60)} phút` : `${v.toFixed(1)} giờ`);

  if (!stats || stats.tooShort) {
    $("anCoverage").textContent = stats ? `mới có ${hrs(stats.coverageH)} số liệu` : "chưa có số liệu";
    tile("Cần thêm số liệu", "≥ 30 phút", "để phân tích");
  } else {
    $("anCoverage").textContent = `dựa trên ${hrs(stats.coverageH)} số liệu từ ${hm(stats.since)}`;
    tile("RH lý tưởng 40–60%", `${Math.round(stats.ideal * 100)}%`, "thời gian");
    tile(`Trong ngưỡng ${th.low}–${th.high}%`, `${Math.round(stats.inBand * 100)}%`, "thời gian");
    tile("RH trung bình", `${stats.rhAvg.toFixed(1)}%`, `${stats.rhMin.v}–${stats.rhMax.v}%`);
    tile("RH cao nhất", `${stats.rhMax.v}%`, "lúc " + hm(stats.rhMax.t));
    if (stats.tAvg != null) tile("Nhiệt độ TB", `${stats.tAvg.toFixed(1)} °C`, `cao nhất ${stats.tMax.toFixed(1)}`);
    tile("RH ≥ 70% (nấm mốc)", hrs(stats.hAbove70), stats.longest70 ? `liền nhất ${hrs(stats.longest70)}` : "");
    tile("Máy hút ẩm chạy", hrs(stats.dehumH), stats.rateDehum ? fmtRateHr(stats.rateDehum.perHour) : "");
    tile("Máy phun sương chạy", hrs(stats.mistH), stats.rateMist ? fmtRateHr(stats.rateMist.perHour) : "");
  }

  const ul = $("advice");
  ul.innerHTML = "";
  for (const a of Comfort.advise(cur, stats, st, th)) {
    const li = document.createElement("li");
    li.innerHTML = `<span class="lv lv${a.level}"></span><span></span>`;
    li.children[1].textContent = a.text;
    ul.append(li);
  }
}

function fmtRateHr(k) { return `${k >= 0 ? "+" : "−"}${Math.abs(k).toFixed(1)}%/giờ`; }

function renderForecast(d, st) {
  const now = Date.now();
  const h = selected ? getHistory(selected) : [];
  const th = st.threshold || { low: 40, target: 45, high: 50 };
  const timers = d.meta && d.meta.sim_timers ? FW_TIMERS_SHORT : FW_TIMERS;
  const sim = simulate(h, st, now, th, timers);
  const msg = $("fcMsg");
  msg.className = "fc-msg";

  if (!sim) {
    const span = h.length ? Math.round((now - h[0][0]) / 60e3) : 0;
    ["fc15", "fc30", "fc60"].forEach((id) => { $(id).textContent = "--"; });
    $("fcTrend").textContent = "";
    $("fcModel").textContent = "";
    msg.textContent = `Đang thu thập số liệu (${h.length} điểm, ${span} phút). Cần ít nhất 3 phút để dự báo.`;
    drawChart(h, null, th, now);
    return;
  }

  for (const m of [15, 30, 60]) {
    const p = at(sim, m);
    $("fc" + m).innerHTML = `${p.y.toFixed(1)}%<small>±${p.err.toFixed(1)}</small>`;
  }
  const perHour = (sim.rates[sim.state0].k + sim.offset);
  const arrow = perHour > 0.5 ? "↗ đang tăng" : perHour < -0.5 ? "↘ đang giảm" : "→ ổn định";
  $("fcTrend").textContent = `${arrow} · ${fmtRateHr(perHour)}`;

  // Nhận định từ các sự kiện bật tắt mô phỏng trong 60 phút
  const notes = [];
  const name = { mist: "Máy phun sương", dehum: "Máy hút ẩm" };
  const ev = sim.events.filter((e) => e.m <= 60);
  for (const e of ev.slice(0, 3)) {
    notes.push(`${name[e.dev]} dự kiến tự ${e.on ? "bật" : "tắt"} sau ${fmtDur(e.m)} (${e.why}).`);
  }
  if (!ev.length) {
    const p60 = at(sim, 60);
    if (sim.state0 === 2) notes.push(`Máy hút ẩm đang chạy; RH khoảng ${p60.y.toFixed(0)}% sau 60 phút, chưa về ${th.target}%.`);
    else if (sim.state0 === 1) notes.push(`Máy phun sương đang chạy; RH khoảng ${p60.y.toFixed(0)}% sau 60 phút, chưa lên ${th.target}%.`);
  }
  if (!sim.auto && (st.mist || st.dehum)) notes.push(`Chế độ ${st.mode === "demo" ? "Demo" : "Manual"}: dự báo giả định máy giữ nguyên trạng thái.`);

  // Xác suất: RH trong dải sau 60 phút, và chạm 70% trong 60 phút
  const p60 = at(sim, 60);
  const pBand = normCdf((th.high - p60.y) / p60.err) - normCdf((th.low - p60.y) / p60.err);
  let p70 = 0;
  for (const p of sim.path) if (p.m <= 60) p70 = Math.max(p70, 1 - normCdf((70 - p.y) / p.err));
  notes.push(`Khả năng RH trong dải ${th.low}–${th.high}% sau 60 phút: ${Math.round(pBand * 100)}%.`);
  if (p70 >= 0.05) { notes.push(`Khả năng chạm 70% (nấm mốc) trong 60 phút: ${Math.round(p70 * 100)}%.`); msg.classList.add("warn"); }
  else if (pBand >= 0.7) msg.classList.add("ok");
  else if (pBand < 0.4) msg.classList.add("warn");
  msg.textContent = notes.join(" ");

  // Tốc độ mô hình đang dùng
  const r = sim.rates;
  const src = (s) => (s === sim.state0 && sim.liveUsed ? "trực tiếp" : r[s].prior ? "mặc định" : `${r[s].hours.toFixed(1)} giờ lịch sử`);
  const val = (s) => fmtRateHr(r[s].k + sim.offset);
  $("fcModel").textContent = [0, 1, 2].map((s) => `${STATE_NAME[s]} ${val(s)} (${src(s)})`).join(" · ")
    + (Math.abs(sim.offset) >= 0.5 ? ` · đã chỉnh ${fmtRateHr(sim.offset)} theo điều kiện phòng hiện tại` : "");

  drawChart(h, sim, th, now);
}

function drawChart(h, sim, th, now) {
  const svg = $("chart");
  // vẽ theo đúng kích thước hiển thị để chữ không bị kéo giãn
  const W = Math.max(280, Math.round(svg.clientWidth || 600));
  const H = Math.max(140, Math.round(svg.clientHeight || 220));
  const L = 34, R = 8, T = 10, B = 22;
  svg.setAttribute("viewBox", `0 0 ${W} ${H}`);
  const t0 = now - VIEW_PAST_MS, t1 = now + VIEW_FUTURE_MS;
  const past = h.filter((p) => p[0] >= t0);

  const ys = past.map((p) => p[1]).concat([th.low, th.high]);
  const preds = sim ? sim.path.filter((p) => p.m <= VIEW_FUTURE_MS / 60e3) : [];
  preds.forEach((p) => ys.push(p.y + p.err, p.y - p.err));
  let lo = Math.floor(Math.min(...ys) / 5) * 5 - 5, hi = Math.ceil(Math.max(...ys) / 5) * 5 + 5;
  lo = Math.max(0, lo); hi = Math.min(100, hi);
  if (hi - lo < 15) { hi = Math.min(100, lo + 15); }

  const X = (t) => L + ((t - t0) / (t1 - t0)) * (W - L - R);
  const Y = (v) => T + (1 - (v - lo) / (hi - lo)) * (H - T - B);
  const pts = (arr) => arr.map(([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`).join(" ");
  let out = "";

  out += `<rect class="okband" x="${L}" width="${W - L - R}" y="${Y(th.high)}" height="${Y(th.low) - Y(th.high)}"/>`;
  const step = hi - lo > 40 ? 20 : hi - lo > 20 ? 10 : 5;
  for (let v = Math.ceil(lo / step) * step; v <= hi; v += step) {
    out += `<line class="grid" x1="${L}" x2="${W - R}" y1="${Y(v)}" y2="${Y(v)}"/>`;
    out += `<text class="axis" x="${L - 6}" y="${Y(v) + 4}" text-anchor="end">${v}</text>`;
  }
  out += `<line class="target" x1="${L}" x2="${W - R}" y1="${Y(th.target)}" y2="${Y(th.target)}"/>`;
  for (const [t, label] of [[t0, "-60 phút"], [now - 30 * 60e3, "-30"], [now, "bây giờ"], [now + 30 * 60e3, "+30"], [t1, "+60 phút"]]) {
    const anchor = t === t0 ? "start" : t === t1 ? "end" : "middle";
    out += `<text class="axis" x="${X(t)}" y="${H - 6}" text-anchor="${anchor}">${label}</text>`;
  }
  out += `<line class="now" x1="${X(now)}" x2="${X(now)}" y1="${T}" y2="${H - B}"/>`;

  if (sim) {
    const upper = preds.map((p) => [X(now + p.m * 60e3), Y(Math.min(100, p.y + p.err))]);
    const lower = preds.map((p) => [X(now + p.m * 60e3), Y(Math.max(0, p.y - p.err))]).reverse();
    out += `<polygon class="ci" points="${pts(upper.concat(lower))}"/>`;
    // tô màu đường dự báo theo trạng thái máy
    // đoạn từ điểm i-1 tới i chạy ở trạng thái preds[i-1].s
    let key = preds[0].s, run = [preds[0]];
    const flushRun = () => {
      if (run.length > 1) out += `<polyline class="pred s${key}" points="${pts(run.map((p) => [X(now + p.m * 60e3), Y(p.y)]))}"/>`;
    };
    for (let i = 1; i < preds.length; i++) {
      if (preds[i - 1].s !== key) { flushRun(); key = preds[i - 1].s; run = [preds[i - 1]]; }
      run.push(preds[i]);
    }
    flushRun();
    for (const e of sim.events.filter((e) => e.m <= VIEW_FUTURE_MS / 60e3)) {
      const x = X(now + e.m * 60e3), yy = Y(e.y);
      const label = (e.dev === "mist" ? "phun sương " : "hút ẩm ") + (e.on ? "bật" : "tắt");
      out += `<circle class="ev ${e.dev}" cx="${x.toFixed(1)}" cy="${yy.toFixed(1)}" r="4"/>`;
      out += `<text class="evlabel" x="${x.toFixed(1)}" y="${(yy - 8).toFixed(1)}" text-anchor="middle">${label}</text>`;
    }
  }
  if (past.length > 1) out += `<polyline class="hist" points="${pts(past.map(([t, v]) => [X(t), Y(v)]))}"/>`;
  else if (past.length === 1) out += `<circle cx="${X(past[0][0])}" cy="${Y(past[0][1])}" r="3" fill="currentColor"/>`;
  svg.innerHTML = out;
}

function tick() {
  if ($("app").hidden) return;
  const d = devices.get(selected);
  if (!d || !d.telAt) { $("lastSeen").textContent = "Chưa có số đo"; return; }
  const s = Math.round((Date.now() - d.telAt) / 1000);
  $("lastSeen").textContent = `Số đo cập nhật ${s} giây trước`;
  document.querySelector(".hero").classList.toggle("stale", s * 1000 > STALE_MS);
}

let resizeTimer;
window.addEventListener("resize", () => {
  clearTimeout(resizeTimer);
  resizeTimer = setTimeout(() => { if (!$("app").hidden) render(); }, 150);
});

let toastTimer;
function toast(text) {
  const t = $("toast");
  t.textContent = text;
  t.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove("show"), 2600);
}

initTheme();
initLogin();
initControls();
renderLog();
setInterval(tick, 1000);
