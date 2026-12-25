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
function save(obj) {
  localStorage.setItem(STORE, JSON.stringify({ ...loadSaved(), ...obj }));
}

// ---------------------------------------------------------------- đăng nhập
function initLogin() {
  const s = loadSaved();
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
    save({ host: cfg.host, port: cfg.port, user: cfg.user, pass: $("fRemember").checked ? cfg.pass : undefined });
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
  save({ pass: undefined });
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
    b.onclick = () => sendCmd({ cmd: "set_mode", mode: b.dataset.mode });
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
  const booting = st.fsm === "BOOT_DELAY";
  document.querySelectorAll(".seg button").forEach((b) => { b.disabled = !canCmd || booting; });
  $("modeHint").textContent = booting
    ? "ESP32 đang khởi động (chờ số đo ổn định, khoảng 30 giây). Sau đó mới đổi chế độ được."
    : st.mode === "manual"
    ? "Manual: bật tắt bằng tay. Hết thời gian bật tay, ESP32 tự về Auto."
    : "Auto: ESP32 tự bật tắt máy theo ngưỡng. Chuyển sang Manual để bật tắt bằng tay.";

  // máy
  for (const dev of ["mist", "dehum"]) {
    const on = st[dev] === true;
    $(dev + "Box").classList.toggle("on", on);
    $(dev + "State").textContent = st[dev] == null ? "--" : on ? "ĐANG BẬT" : "TẮT";
    document.querySelectorAll(`button[data-dev="${dev}"]`).forEach((b) => {
      b.disabled = !canCmd || st.mode !== "manual" || st.fsm === "FAULT";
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
function fitTrend(h, now) {
  const pts = h.filter((p) => now - p[0] <= FIT_MS);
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

function predictAt(fit, minutes) {
  const y = fit.a + fit.b * minutes;
  const err = Math.sqrt(fit.sigma ** 2 + (fit.slopeSe * minutes) ** 2);
  return { y: Math.max(0, Math.min(100, y)), err };
}

function minutesToCross(fit, level) {
  if (Math.abs(fit.b) < 1e-4) return null;
  const m = (level - fit.a) / fit.b;
  return m > 0 ? m : null;
}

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
  const fit = fitTrend(h, now);
  const th = st.threshold || { low: 40, target: 45, high: 50 };
  const msg = $("fcMsg");
  msg.className = "fc-msg";

  if (!fit) {
    const span = h.length ? Math.round((now - h[0][0]) / 60e3) : 0;
    ["fc15", "fc30", "fc60"].forEach((id) => { $(id).textContent = "--"; });
    $("fcTrend").textContent = "";
    msg.textContent = `Đang thu thập số liệu (${h.length} điểm, ${span} phút). Cần ít nhất 3 phút để dự báo.`;
    drawChart(h, null, th, now);
    return;
  }

  for (const m of [15, 30, 60]) {
    const p = predictAt(fit, m);
    $("fc" + m).innerHTML = `${p.y.toFixed(1)}%<small>±${p.err.toFixed(1)}</small>`;
  }
  const perHour = fit.b * 60;
  const arrow = perHour > 0.5 ? "↗ đang tăng" : perHour < -0.5 ? "↘ đang giảm" : "→ ổn định";
  $("fcTrend").textContent = `${arrow} · ${perHour >= 0 ? "+" : ""}${perHour.toFixed(1)}%/giờ`;

  // Nhận định: ngưỡng nào sẽ chạm trong 60 phút tới
  const cur = fit.a;
  const notes = [];
  const auto = st.mode === "auto";
  if (st.fsm === "DEHUMIDIFYING") {
    const m = minutesToCross(fit, th.target);
    notes.push(m != null && m <= 120
      ? `Máy hút ẩm đang chạy; RH về điểm đích ${th.target}% sau ${fmtDur(m)}.`
      : fit.b >= 0 ? "Máy hút ẩm đang chạy nhưng RH chưa giảm." : `Máy hút ẩm đang chạy; RH giảm chậm, chưa tới ${th.target}% trong 2 giờ.`);
  } else if (st.fsm === "HUMIDIFYING") {
    const m = minutesToCross(fit, th.target);
    notes.push(m != null && m <= 120
      ? `Máy phun sương đang chạy; RH lên điểm đích ${th.target}% sau ${fmtDur(m)}.`
      : fit.b <= 0 ? "Máy phun sương đang chạy nhưng RH chưa tăng." : `Máy phun sương đang chạy; RH tăng chậm, chưa tới ${th.target}% trong 2 giờ.`);
  } else if (fit.b > 0 && cur < th.high) {
    const m = minutesToCross(fit, th.high);
    if (m != null && m <= 60) {
      notes.push(`RH sẽ vượt ${th.high}% sau ${fmtDur(m)}` + (auto ? " → máy hút ẩm sẽ tự bật." : "."));
      msg.classList.add("warn");
    }
  } else if (fit.b < 0 && cur > th.low) {
    const m = minutesToCross(fit, th.low);
    if (m != null && m <= 60) {
      notes.push(`RH sẽ xuống dưới ${th.low}% sau ${fmtDur(m)}` + (auto ? " → máy phun sương sẽ tự bật." : "."));
      msg.classList.add("warn");
    }
  }
  const p70 = minutesToCross(fit, 70);
  if (fit.b > 0 && p70 != null && p70 <= 60) {
    notes.push(`Cảnh báo: có thể chạm 70% (nguy cơ nấm mốc) sau ${fmtDur(p70)}.`);
    msg.classList.add("warn");
  }
  if (!notes.length) {
    notes.push(cur >= th.low && cur <= th.high
      ? `RH dự kiến vẫn trong dải ${th.low}–${th.high}% trong 60 phút tới.`
      : "Chưa thấy RH chạm ngưỡng nào trong 60 phút tới.");
    msg.classList.add("ok");
  }
  msg.textContent = notes.join(" ");
  drawChart(h, fit, th, now);
}

function drawChart(h, fit, th, now) {
  const svg = $("chart");
  // vẽ theo đúng kích thước hiển thị để chữ không bị kéo giãn
  const W = Math.max(280, Math.round(svg.clientWidth || 600));
  const H = Math.max(140, Math.round(svg.clientHeight || 220));
  const L = 34, R = 8, T = 10, B = 22;
  svg.setAttribute("viewBox", `0 0 ${W} ${H}`);
  const t0 = now - VIEW_PAST_MS, t1 = now + VIEW_FUTURE_MS;
  const past = h.filter((p) => p[0] >= t0);

  const ys = past.map((p) => p[1]).concat([th.low, th.high]);
  let preds = [];
  if (fit) {
    for (let m = 0; m <= VIEW_FUTURE_MS / 60e3; m += 5) preds.push({ m, ...predictAt(fit, m) });
    preds.forEach((p) => ys.push(p.y + p.err, p.y - p.err));
  }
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

  if (fit) {
    const upper = preds.map((p) => [X(now + p.m * 60e3), Y(Math.min(100, p.y + p.err))]);
    const lower = preds.map((p) => [X(now + p.m * 60e3), Y(Math.max(0, p.y - p.err))]).reverse();
    out += `<polygon class="ci" points="${pts(upper.concat(lower))}"/>`;
    out += `<polyline class="pred" points="${pts(preds.map((p) => [X(now + p.m * 60e3), Y(p.y)]))}"/>`;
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

initLogin();
initControls();
renderLog();
setInterval(tick, 1000);
