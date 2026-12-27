// Automatic Humidity Balancing System - Group 12 "Tam dai con ga"
// ESP32 + DHT11/DHT22 + SSD1306 OLED + 2-channel relay (mist maker, dehumidifier)
// Behaviour follows PROJECT_SPEC_AGENT.md section 6-8.

#include <Arduino.h>
#include <WiFi.h>
#include <Wire.h>
#include <Preferences.h>
#include <PubSubClient.h>
#include <ArduinoJson.h>
#include <DHT.h>
#include <Adafruit_GFX.h>
#include <Adafruit_SSD1306.h>
#include <esp_task_wdt.h>
#include <time.h>
#include <math.h>

#include "config.h"

#define FW_VERSION "1.3.0"

// ============================================================================
// Timers (ms)
// ============================================================================
#if SIM_TIMERS
static const uint32_t MIST_MIN_ON_MS    = 10000;
static const uint32_t MIST_MIN_OFF_MS   = 10000;
static const uint32_t DEHUM_MIN_ON_MS   = 10000;
static const uint32_t DEHUM_MIN_OFF_MS  = 10000;
static const uint32_t SWITCH_LOCKOUT_MS = 5000;
static const uint32_t BOOT_DELAY_MS     = 15000;
static const uint32_t SAMPLE_MS         = 3000;
static const uint32_t MOLD_MS           = 60000;
#else
static const uint32_t MIST_MIN_ON_MS    = 60000;
static const uint32_t MIST_MIN_OFF_MS   = 60000;
// Compressor protection: a dehumidifier must not restart within ~3 min of stopping.
static const uint32_t DEHUM_MIN_ON_MS   = 5UL * 60UL * 1000UL;
static const uint32_t DEHUM_MIN_OFF_MS  = 3UL * 60UL * 1000UL;
static const uint32_t SWITCH_LOCKOUT_MS = 60000;
static const uint32_t BOOT_DELAY_MS     = 30000;
static const uint32_t SAMPLE_MS         = 5000;
static const uint32_t MOLD_MS           = 60UL * 60UL * 1000UL;
#endif
static const uint32_t SENSOR_STALE_MS   = 60000;
static const uint32_t TELEMETRY_MS      = 10000;
static const uint32_t STATUS_MS         = 30000;
static const uint32_t OLED_MS           = 120;    // ~8 fps for the face animation
static const uint32_t MANUAL_DEFAULT_MS = 30UL * 60UL * 1000UL;
static const uint32_t WIFI_RETRY_MS     = 30000;
static const uint32_t MQTT_RETRY_MS     = 5000;
static const uint32_t WDT_TIMEOUT_S     = 15;

// Hard limits (all modes)
static const float HARD_MIST_OFF_RH = 70.0f;
static const float HARD_DEHUM_OFF_RH = 30.0f;
static const float MOLD_RH          = 70.0f;
static const float MOLD_DP_MARGIN_C = 2.0f;
static const float MAX_JUMP_RH      = 10.0f;

// ============================================================================
// Types and global state
// ============================================================================
enum Fsm  { FSM_BOOT_DELAY, FSM_IDLE, FSM_HUMIDIFYING, FSM_DEHUMIDIFYING, FSM_FAULT };
// DEMO = Manual without the compressor rest time. Only for a stand-in load
// (mini fan) on relay 2, never for a real dehumidifier.
enum Mode { MODE_AUTO, MODE_MANUAL, MODE_DEMO };

static const char* modeName(Mode m) {
  switch (m) {
    case MODE_AUTO:   return "auto";
    case MODE_MANUAL: return "manual";
    case MODE_DEMO:   return "demo";
  }
  return "?";
}

static const char* fsmName(Fsm f) {
  switch (f) {
    case FSM_BOOT_DELAY:  return "BOOT_DELAY";
    case FSM_IDLE:        return "IDLE";
    case FSM_HUMIDIFYING: return "HUMIDIFYING";
    case FSM_DEHUMIDIFYING: return "DEHUMIDIFYING";
    case FSM_FAULT:       return "FAULT";
  }
  return "?";
}

struct Actuator {
  const char* name;
  uint8_t     pin;
  uint32_t    minOnMs;
  uint32_t    minOffMs;
  bool        on;
  bool        everChanged;   // false until first switch: min-off counts as satisfied at boot
  uint32_t    lastChangeMs;
};

static Actuator mist = {"mist", PIN_MIST, MIST_MIN_ON_MS, MIST_MIN_OFF_MS, false, false, 0};
static Actuator dehum = {"dehum", PIN_DEHUM, DEHUM_MIN_ON_MS, DEHUM_MIN_OFF_MS, false, false, 0};

struct Config {
  float low    = DEFAULT_LOW;
  float target = DEFAULT_TARGET;
  float high   = DEFAULT_HIGH;
  float rhOffset = 0.0f;
} cfg;

static Fsm      fsm  = FSM_BOOT_DELAY;
static Mode     mode = MODE_AUTO;
static uint32_t bootStartMs = 0;
static uint32_t manualStartMs = 0;
static uint32_t manualDurMs = 0;

// Sensor
static DHT dht(PIN_DHT, DHT_TYPE);
static float    rawH[3], rawT[3];
static uint8_t  filtCount = 0, filtIdx = 0;
static bool     havePrevRaw = false;
static float    prevRawH = 0;
static bool     haveReading = false;   // filter full (3 samples)
static bool     everReading = false;   // at least one filtered value exists
static float    rh = NAN, tempC = NAN, dewC = NAN;
static uint32_t lastValidMs = 0;
static uint32_t lastSampleMs = 0;

// Alerts
static uint32_t moldStartMs = 0;
static bool     moldTiming = false;
static bool     alertMold = false, alertSensor = false, alertWifi = false;

// Comfort (display/report only)
enum Comfort { CF_GOOD, CF_OK, CF_POOR, CF_BAD, CF_UNKNOWN };
enum { WHY_HOT = 1, WHY_COLD = 2, WHY_HUMID = 4, WHY_DRY = 8 };
static Comfort  comfort = CF_UNKNOWN;
static uint8_t  comfortWhy = 0;
static float    heatIdxC = NAN;

static const char* comfortName(Comfort c) {
  switch (c) {
    case CF_GOOD: return "good";
    case CF_OK:   return "ok";
    case CF_POOR: return "poor";
    case CF_BAD:  return "bad";
    default:      return "unknown";
  }
}

// Network
static const bool wifiEnabled = (strlen(WIFI_SSID) > 0) && (strcmp(WIFI_SSID, "YOUR_WIFI_SSID") != 0);
// No broker configured (no secrets.h on a real board): stay off MQTT, never use a public broker
static const bool mqttEnabled = wifiEnabled && strlen(MQTT_HOST) > 0;
static WiFiClient   wifiClient;
static PubSubClient mqtt(wifiClient);
static uint32_t lastWifiTryMs = 0, lastMqttTryMs = 0;
static uint32_t lastTelemetryMs = 0, lastStatusMs = 0;
static String   lastStatusSig;
static bool     ntpStarted = false;

static String tMeta, tTelemetry, tStatus, tCmd, tAck, tConfig;

// Incoming MQTT messages are copied here and processed in loop()
// (PubSubClient's buffer is reused when we publish from inside the callback).
struct Pending { bool used; bool isConfig; uint16_t len; char data[512]; };
static Pending pending[4];

// Command de-duplication
static String  recentIds[8];
static uint8_t recentIdx = 0;

// OLED
static Adafruit_SSD1306 display(128, 64, &Wire, -1);
static bool     oledOk = false;
static uint32_t lastOledMs = 0;

// Serial line buffer
static char     serialBuf[512];
static size_t   serialLen = 0;

static Preferences prefs;

// ============================================================================
// Helpers
// ============================================================================
static inline bool elapsed(uint32_t now, uint32_t since, uint32_t dur) {
  return (uint32_t)(now - since) >= dur;
}

static float dewPoint(float t, float h) {
  if (h <= 0.0f) h = 0.1f;
  const float a = 17.62f, b = 243.12f;
  float g = logf(h / 100.0f) + a * t / (b + t);
  return b * g / (a - g);
}

static bool getNumber(JsonVariantConst v, float& out) {
  if (v.is<float>() || v.is<long>() || v.is<double>()) { out = v.as<float>(); return true; }
  return false;
}

static bool timestamp(char* buf, size_t n) {
  struct tm tm;
  if (!getLocalTime(&tm, 0) || tm.tm_year < (2024 - 1900)) return false;
  size_t w = strftime(buf, n, "%Y-%m-%dT%H:%M:%S", &tm);
  if (w == 0) return false;
  snprintf(buf + w, n - w, "%s", TZ_ISO_SUFFIX);
  return true;
}

static void publish(const String& topic, const String& payload, bool retained) {
  if (mqtt.connected()) mqtt.publish(topic.c_str(), payload.c_str(), retained);
}

// ============================================================================
// Persistence
// ============================================================================
static const char* validateThresholds(float low, float target, float high) {
  if (low < 20 || low > 80 || target < 20 || target > 80 || high < 20 || high > 80)
    return "thresholds must be within 20-80";
  if (high - low < 5) return "low must be at least 5 below high";
  if (!(low < target && target < high)) return "require low < target < high";
  return nullptr;
}

static void loadConfig() {
  prefs.begin("humctl4", true);
  float low    = prefs.getFloat("low", DEFAULT_LOW);
  float target = prefs.getFloat("target", DEFAULT_TARGET);
  float high   = prefs.getFloat("high", DEFAULT_HIGH);
  float off    = prefs.getFloat("rh_offset", 0.0f);
  prefs.end();
  if (validateThresholds(low, target, high) == nullptr) {
    cfg.low = low; cfg.target = target; cfg.high = high;
  } else {
    Serial.println(F("[CFG] stored thresholds invalid, using defaults"));
  }
  cfg.rhOffset = (fabsf(off) <= 10.0f) ? off : 0.0f;
  Serial.printf("[CFG] low=%.1f target=%.1f high=%.1f rh_offset=%.1f\n",
                cfg.low, cfg.target, cfg.high, cfg.rhOffset);
}

static void saveConfig() {
  prefs.begin("humctl4", false);
  prefs.putFloat("low", cfg.low);
  prefs.putFloat("target", cfg.target);
  prefs.putFloat("high", cfg.high);
  prefs.putFloat("rh_offset", cfg.rhOffset);
  prefs.end();
}

static void publishConfig() {
  JsonDocument d;
  d["low"] = cfg.low; d["target"] = cfg.target; d["high"] = cfg.high; d["rh_offset"] = cfg.rhOffset;
  String s; serializeJson(d, s);
  publish(tConfig, s, true);
}

// ============================================================================
// Actuators (software interlock lives here: every switch goes through these)
// ============================================================================
static void writeOutput(uint8_t pin, bool on) {
  bool level = OUTPUT_ACTIVE_LOW ? !on : on;
  digitalWrite(pin, level ? HIGH : LOW);
}

static Actuator& otherOf(Actuator& a) { return (&a == &mist) ? dehum : mist; }

// Returns nullptr if the appliance may be switched ON, otherwise the reason.
// manual = true (a Manual command) skips the timing rules except the
// dehumidifier min OFF, which protects the compressor; Demo mode skips that too.
// Interlock, hard limits and readiness always apply.
static const char* onBlocker(Actuator& a, uint32_t now, bool manual) {
  Actuator& o = otherOf(a);
  if (fsm == FSM_FAULT) return "controller in FAULT";
  if (fsm == FSM_BOOT_DELAY || !haveReading) return "not ready (no valid reading yet)";
  if (o.on) return "interlock: other appliance is on";
  if (&a == &mist && rh >= HARD_MIST_OFF_RH) return "hard limit: RH too high for mist";
  if (&a == &dehum && rh <= HARD_DEHUM_OFF_RH) return "hard limit: RH too low for dehumidifier";
  if (&a == &dehum && mode != MODE_DEMO && a.everChanged && !elapsed(now, a.lastChangeMs, a.minOffMs))
    return "dehumidifier min OFF time not elapsed (compressor protection)";
  if (manual) return nullptr;
  if (a.everChanged && !elapsed(now, a.lastChangeMs, a.minOffMs)) return "minimum off time not reached";
  if (o.everChanged && !elapsed(now, o.lastChangeMs, SWITCH_LOCKOUT_MS)) return "lockout between appliances";
  return nullptr;
}

static const char* switchOn(Actuator& a, uint32_t now, bool manual = false) {
  if (a.on) return nullptr;
  const char* r = onBlocker(a, now, manual);
  if (r) return r;
  if (otherOf(a).on) return "interlock: other appliance is on";  // final guard
  a.on = true; a.everChanged = true; a.lastChangeMs = now;
  writeOutput(a.pin, true);
  Serial.printf("[ACT] %s ON (RH %.1f%%)\n", a.name, rh);
  return nullptr;
}

// force = true bypasses the minimum ON time (hard limits, fault, Manual OFF).
static const char* switchOff(Actuator& a, uint32_t now, bool force, const char* why) {
  if (!a.on) return nullptr;
  if (!force && !elapsed(now, a.lastChangeMs, a.minOnMs)) return "minimum on time not reached";
  a.on = false; a.everChanged = true; a.lastChangeMs = now;
  writeOutput(a.pin, false);
  Serial.printf("[ACT] %s OFF (%s, RH %.1f%%)\n", a.name, why, rh);
  return nullptr;
}

static void allOff(uint32_t now, const char* why) {
  switchOff(mist, now, true, why);
  switchOff(dehum, now, true, why);
}

// ============================================================================
// Sensor
// ============================================================================
static void resetFilter() {
  filtCount = 0; filtIdx = 0; haveReading = false; havePrevRaw = false;
}

static float median3(const float* v) {
  float a = v[0], b = v[1], c = v[2];
  if (a > b) { float t = a; a = b; b = t; }
  if (b > c) { float t = b; b = c; c = t; }
  if (a > b) { float t = a; a = b; b = t; }
  return b;
}

static void sampleSensor(uint32_t now) {
  float h = dht.readHumidity();
  float t = dht.readTemperature();
  if (isnan(h) || isnan(t) || h < 0 || h > 100 || t < -40 || t > 80) {
    Serial.println(F("[DHT] invalid reading"));
    return;
  }
  bool jump = havePrevRaw && fabsf(h - prevRawH) > MAX_JUMP_RH;
  prevRawH = h; havePrevRaw = true;       // a real step change is accepted on the next sample
  if (jump) {
    Serial.printf("[DHT] rejected jump to %.1f%%\n", h);
    return;
  }
  lastValidMs = now;
  rawH[filtIdx] = h; rawT[filtIdx] = t;
  filtIdx = (filtIdx + 1) % 3;
  if (filtCount < 3) filtCount++;

  float mh, mt;
  if (filtCount == 3) { mh = median3(rawH); mt = median3(rawT); }
  else {
    // not enough samples for a median: use the latest
    uint8_t last = (filtIdx + 2) % 3;
    mh = rawH[last]; mt = rawT[last];
  }
  float adj = mh + cfg.rhOffset;
  if (adj < 0) adj = 0;
  if (adj > 100) adj = 100;
  rh = adj; tempC = mt; dewC = dewPoint(tempC, rh);
  everReading = true;
  haveReading = (filtCount == 3);
}

// ============================================================================
// Comfort index
// ============================================================================
// NOAA heat index (Rothfusz regression with Steadman's simple formula below 80 F).
static float heatIndexC(float tc, float h) {
  float T = tc * 9.0f / 5.0f + 32.0f;
  float hi = 0.5f * (T + 61.0f + (T - 68.0f) * 1.2f + h * 0.094f);
  if ((hi + T) / 2.0f >= 80.0f) {
    hi = -42.379f + 2.04901523f * T + 10.14333127f * h - 0.22475541f * T * h
         - 0.00683783f * T * T - 0.05481717f * h * h + 0.00122874f * T * T * h
         + 0.00085282f * T * h * h - 0.00000199f * T * T * h * h;
    if (h < 13 && T >= 80 && T <= 112) hi -= ((13 - h) / 4) * sqrtf((17 - fabsf(T - 95)) / 17);
    else if (h > 85 && T >= 80 && T <= 87) hi += ((h - 85) / 10) * ((87 - T) / 5);
  }
  return (hi - 32.0f) * 5.0f / 9.0f;
}

static void updateComfort() {
  if (!everReading || fsm == FSM_FAULT) { comfort = CF_UNKNOWN; comfortWhy = 0; heatIdxC = NAN; return; }
  heatIdxC = heatIndexC(tempC, rh);
  uint8_t why = 0;
  if (tempC > COMFORT_T_MAX || heatIdxC > COMFORT_T_MAX + 1) why |= WHY_HOT;
  if (tempC < COMFORT_T_MIN)                                  why |= WHY_COLD;
  if (rh > COMFORT_RH_MAX || dewC > COMFORT_DP_MAX)           why |= WHY_HUMID;
  if (rh < COMFORT_RH_MIN)                                    why |= WHY_DRY;
  // NOAA heat index: >= 27 C "caution", >= 32 C "extreme caution".
  // Dew point: >= 20 C uncomfortable, >= 24 C oppressive.
  bool bad  = heatIdxC >= 32 || dewC >= 24 || rh >= 80 || rh < 25 || tempC < 16 || tempC > 32;
  bool poor = heatIdxC >= 27 || dewC >= 20 || rh > 70  || rh < 30 || tempC < 18 || tempC > 29;
  comfortWhy = why;
  comfort = bad ? CF_BAD : poor ? CF_POOR : why ? CF_OK : CF_GOOD;
}

static void comfortText(char* buf, size_t n) {
  static const char* LBL[] = {"GOOD", "OK", "POOR", "BAD", "?"};
  int w = snprintf(buf, n, "%s", LBL[comfort]);
  if (comfortWhy) {
    w += snprintf(buf + w, n - w, ":");
    if (comfortWhy & WHY_HOT)   w += snprintf(buf + w, n - w, " HOT");
    if (comfortWhy & WHY_COLD)  w += snprintf(buf + w, n - w, " COLD");
    if (comfortWhy & WHY_HUMID) w += snprintf(buf + w, n - w, " HUMID");
    if (comfortWhy & WHY_DRY)   w += snprintf(buf + w, n - w, " DRY");
  }
}

// ============================================================================
// Control
// ============================================================================
static void setFsm(Fsm f) {
  if (f == fsm) return;
  Serial.printf("[FSM] %s -> %s\n", fsmName(fsm), fsmName(f));
  fsm = f;
}

static void enterBootDelay(uint32_t now) {
  allOff(now, "boot");
  bootStartMs = now;
  lastValidMs = now;
  resetFilter();
  setFsm(FSM_BOOT_DELAY);
}

static void enforceHardLimits(uint32_t now) {
  if (!everReading) return;
  if (mist.on && rh >= HARD_MIST_OFF_RH) switchOff(mist, now, true, "hard limit");
  if (dehum.on && rh <= HARD_DEHUM_OFF_RH) switchOff(dehum, now, true, "hard limit");
}

static void autoControl(uint32_t now) {
  if (!haveReading) return;
  if (mist.on && rh >= cfg.target) switchOff(mist, now, false, "target reached");
  if (dehum.on && rh <= cfg.target) switchOff(dehum, now, false, "target reached");
  if (!mist.on && !dehum.on) {
    if (rh < cfg.low) switchOn(mist, now);
    else if (rh > cfg.high) switchOn(dehum, now);
  }
}

static void updateAlerts(uint32_t now) {
  if (everReading && rh > MOLD_RH) {
    if (!moldTiming) { moldTiming = true; moldStartMs = now; }
  } else moldTiming = false;
  bool moldTime = moldTiming && elapsed(now, moldStartMs, MOLD_MS);
  bool moldDp   = everReading && (tempC - dewC) < MOLD_DP_MARGIN_C;
  alertMold   = moldTime || moldDp;
  alertSensor = (fsm == FSM_FAULT);
  alertWifi   = wifiEnabled && WiFi.status() != WL_CONNECTED;
}

static void controlStep(uint32_t now) {
  // Sensor stale -> FAULT
  if (fsm != FSM_FAULT && elapsed(now, lastValidMs, SENSOR_STALE_MS)) {
    Serial.println(F("[FSM] no valid reading for 60 s -> FAULT"));
    allOff(now, "sensor fault");
    setFsm(FSM_FAULT);
  }

  // Manual/Demo timeout
  if (mode != MODE_AUTO && elapsed(now, manualStartMs, manualDurMs)) {
    mode = MODE_AUTO;
    Serial.println(F("[MODE] timeout -> AUTO"));
  }

  switch (fsm) {
    case FSM_FAULT:
      allOff(now, "fault");
      break;
    case FSM_BOOT_DELAY:
      allOff(now, "boot");
      if (haveReading && elapsed(now, bootStartMs, BOOT_DELAY_MS)) {
        mode = MODE_AUTO;
        setFsm(FSM_IDLE);
      }
      break;
    default:
      enforceHardLimits(now);
      if (mode == MODE_AUTO) autoControl(now);
      setFsm(mist.on ? FSM_HUMIDIFYING : dehum.on ? FSM_DEHUMIDIFYING : FSM_IDLE);
      break;
  }
  updateAlerts(now);
  updateComfort();
}

// ============================================================================
// Status / telemetry
// ============================================================================
static void buildStatus(JsonDocument& d) {
  d["online"] = true;
  d["mode"] = modeName(mode);
  d["fsm"] = fsmName(fsm);
  d["mist"] = mist.on;
  d["dehum"] = dehum.on;
  JsonObject th = d["threshold"].to<JsonObject>();
  th["low"] = cfg.low; th["target"] = cfg.target; th["high"] = cfg.high;
  d["rh_offset"] = cfg.rhOffset;
  JsonArray al = d["alerts"].to<JsonArray>();
  if (alertMold)   al.add("mold_risk");
  if (alertSensor) al.add("sensor_fault");
  if (alertWifi)   al.add("wifi_lost");
  d["comfort"] = comfortName(comfort);
  if (fsm == FSM_FAULT) d["error"] = "sensor_fault";
  else d["error"] = nullptr;
  d["uptime_s"] = millis() / 1000;
}

static String statusSignature() {
  char b[96];
  snprintf(b, sizeof(b), "%d%d%d%d%d%d%d%d|%.1f|%.1f|%.1f|%.1f",
           mode, fsm, mist.on, dehum.on, alertMold, alertSensor, alertWifi, comfort,
           cfg.low, cfg.target, cfg.high, cfg.rhOffset);
  return String(b);
}

static void publishStatus() {
  JsonDocument d; buildStatus(d);
  String s; serializeJson(d, s);
  publish(tStatus, s, true);
}

static void publishTelemetry() {
  JsonDocument d;
  char ts[40];
  if (timestamp(ts, sizeof(ts))) d["ts"] = ts;
  else d["uptime_s"] = millis() / 1000;
  if (everReading) {
    d["rh"] = roundf(rh * 10) / 10;
    d["t"] = roundf(tempC * 10) / 10;
    d["dew_point"] = roundf(dewC * 10) / 10;
    if (!isnan(heatIdxC)) d["heat_index"] = roundf(heatIdxC * 10) / 10;
  } else {
    d["rh"] = nullptr; d["t"] = nullptr; d["dew_point"] = nullptr;
  }
  d["comfort"] = comfortName(comfort);
  JsonArray why = d["comfort_why"].to<JsonArray>();
  if (comfortWhy & WHY_HOT)   why.add("hot");
  if (comfortWhy & WHY_COLD)  why.add("cold");
  if (comfortWhy & WHY_HUMID) why.add("humid");
  if (comfortWhy & WHY_DRY)   why.add("dry");
  if (WiFi.status() == WL_CONNECTED) d["wifi_rssi"] = WiFi.RSSI();
  String s; serializeJson(d, s);
  publish(tTelemetry, s, false);
  Serial.printf("[TEL] %s | %s %s mist=%s dehum=%s\n", s.c_str(),
                modeName(mode), fsmName(fsm),
                mist.on ? "ON" : "OFF", dehum.on ? "ON" : "OFF");
}

static void publishMeta() {
  JsonDocument d;
  d["device_id"] = DEVICE_ID;
  d["fw"] = FW_VERSION;
  d["model"] = "ESP32 humidity balancer (DHT, mist maker, dehumidifier)";
  d["sim_timers"] = (bool)SIM_TIMERS;
  d["output_active_low"] = (bool)OUTPUT_ACTIVE_LOW;
  d["ip"] = WiFi.localIP().toString();
  String s; serializeJson(d, s);
  publish(tMeta, s, true);
}

// ============================================================================
// Commands
// ============================================================================
static void sendAck(JsonVariantConst id, bool ok, const char* reason) {
  JsonDocument d;
  d["cmd_id"] = id;
  d["ok"] = ok;
  if (!ok && reason) d["reason"] = reason;
  String s; serializeJson(d, s);
  Serial.printf("[ACK] %s\n", s.c_str());
  publish(tAck, s, false);
}

static bool isDuplicate(const String& id) {
  for (auto& s : recentIds) if (s.length() && s == id) return true;
  return false;
}
static void rememberId(const String& id) {
  recentIds[recentIdx] = id;
  recentIdx = (recentIdx + 1) % 8;
}

// m is MODE_MANUAL or MODE_DEMO; both return to Auto after durMs.
static void startManual(Mode m, uint32_t now, uint32_t durMs) {
  if (mode != m) Serial.printf("[MODE] -> %s\n", modeName(m));
  mode = m;
  manualStartMs = now;
  manualDurMs = durMs;
}

static const char* cmdApplianceSwitch(JsonDocument& doc, Actuator& a, uint32_t now) {
  const char* st = doc["state"] | (const char*)nullptr;
  if (!st || (strcmp(st, "on") != 0 && strcmp(st, "off") != 0)) return "state must be on/off";
  if (mode == MODE_AUTO) return "manual or demo mode required";
  uint32_t durMs = MANUAL_DEFAULT_MS;
  if (!doc["duration_min"].isNull()) {
    if (!doc["duration_min"].is<long>()) return "duration_min must be an integer";
    long dm = doc["duration_min"].as<long>();
    if (dm < 1 || dm > 240) return "duration_min must be 1-240";
    durMs = (uint32_t)dm * 60000UL;
  }
  if (strcmp(st, "on") == 0) {
    const char* r = switchOn(a, now, true);
    if (r) return r;
    startManual(mode, now, durMs);
    return nullptr;
  }
  return switchOff(a, now, true, "manual command");
}

static const char* applyThresholds(JsonVariantConst src, bool& changed) {
  float low = cfg.low, target = cfg.target, high = cfg.high;
  if (!src["low"].isNull()    && !getNumber(src["low"], low))       return "low must be a number";
  if (!src["target"].isNull() && !getNumber(src["target"], target)) return "target must be a number";
  if (!src["high"].isNull()   && !getNumber(src["high"], high))     return "high must be a number";
  const char* r = validateThresholds(low, target, high);
  if (r) return r;
  changed = (low != cfg.low || target != cfg.target || high != cfg.high);
  cfg.low = low; cfg.target = target; cfg.high = high;
  return nullptr;
}

static const char* applyOffset(JsonVariantConst v, bool& changed) {
  float off;
  if (!getNumber(v, off)) return "rh_offset must be a number";
  if (fabsf(off) > 10.0f) return "rh_offset must be within +/-10";
  changed = (off != cfg.rhOffset);
  cfg.rhOffset = off;
  if (changed) {
    resetFilter();
    lastValidMs = millis();
  }
  return nullptr;
}

static void processCommand(const char* json, size_t len) {
  uint32_t now = millis();
  JsonDocument doc;
  DeserializationError err = deserializeJson(doc, json, len);
  if (err) { sendAck(JsonVariantConst(), false, "malformed JSON"); return; }
  if (!doc.is<JsonObject>()) { sendAck(JsonVariantConst(), false, "payload must be a JSON object"); return; }

  JsonVariantConst idV = doc["cmd_id"];
  if (idV.isNull() || !(idV.is<const char*>() || idV.is<long>())) {
    sendAck(JsonVariantConst(), false, "missing cmd_id"); return;
  }
  String id = idV.as<String>();
  if (id.length() == 0) { sendAck(idV, false, "missing cmd_id"); return; }
  const char* cmd = doc["cmd"] | (const char*)nullptr;
  if (!cmd) { sendAck(idV, false, "missing cmd"); return; }
  if (isDuplicate(id)) { sendAck(idV, false, "duplicate cmd_id"); return; }
  rememberId(id);

  const char* r = nullptr;
  if (strcmp(cmd, "set_mode") == 0) {
    const char* m = doc["mode"] | (const char*)nullptr;
    if (m && strcmp(m, "auto") == 0) {
      if (mode != MODE_AUTO) Serial.println(F("[MODE] -> AUTO"));
      mode = MODE_AUTO;
    } else if (m && strcmp(m, "manual") == 0) {
      startManual(MODE_MANUAL, now, MANUAL_DEFAULT_MS);
    } else if (m && strcmp(m, "demo") == 0) {
      startManual(MODE_DEMO, now, MANUAL_DEFAULT_MS);
    } else r = "mode must be auto, manual or demo";
  } else if (strcmp(cmd, "set_threshold") == 0) {
    if (doc["low"].isNull() && doc["target"].isNull() && doc["high"].isNull())
      r = "low/target/high required";
    else {
      bool changed = false;
      r = applyThresholds(doc.as<JsonVariantConst>(), changed);
      if (!r && changed) { saveConfig(); publishConfig(); }
    }
  } else if (strcmp(cmd, "mist") == 0) {
    r = cmdApplianceSwitch(doc, mist, now);
  } else if (strcmp(cmd, "dehum") == 0) {
    r = cmdApplianceSwitch(doc, dehum, now);
  } else if (strcmp(cmd, "calibrate") == 0) {
    if (doc["rh_offset"].isNull()) r = "rh_offset required";
    else {
      bool changed = false;
      r = applyOffset(doc["rh_offset"], changed);
      if (!r && changed) { saveConfig(); publishConfig(); }
    }
  } else if (strcmp(cmd, "reset_fault") == 0) {
    if (fsm != FSM_FAULT) r = "not in FAULT";
    else { Serial.println(F("[FSM] fault reset")); enterBootDelay(now); }
  } else {
    r = "unknown command";
  }
  sendAck(idV, r == nullptr, r);
  controlStep(millis());
}

static void processConfigMessage(const char* json, size_t len) {
  JsonDocument doc;
  if (deserializeJson(doc, json, len) || !doc.is<JsonObject>()) {
    Serial.println(F("[CFG] config topic: malformed JSON ignored"));
    return;
  }
  // Validate everything first, then apply atomically.
  Config backup = cfg;
  bool c1 = false, c2 = false;
  const char* r = applyThresholds(doc.as<JsonVariantConst>(), c1);
  if (!r && !doc["rh_offset"].isNull()) r = applyOffset(doc["rh_offset"], c2);
  if (r) {
    cfg = backup;
    Serial.printf("[CFG] config topic rejected: %s\n", r);
    return;
  }
  if (c1 || c2) {
    saveConfig();
    Serial.printf("[CFG] updated from MQTT: low=%.1f target=%.1f high=%.1f rh_offset=%.1f\n",
                  cfg.low, cfg.target, cfg.high, cfg.rhOffset);
  }
}

// ============================================================================
// Network
// ============================================================================
static void mqttCallback(char* topic, byte* payload, unsigned int len) {
  bool isConfig = (tConfig == topic);
  if (!isConfig && tCmd != topic) return;
  for (auto& p : pending) {
    if (!p.used) {
      if (len >= sizeof(p.data)) { Serial.println(F("[MQTT] message too large, dropped")); return; }
      memcpy(p.data, payload, len);
      p.data[len] = 0; p.len = len; p.isConfig = isConfig; p.used = true;
      return;
    }
  }
  Serial.println(F("[MQTT] queue full, message dropped"));
}

static void processPending() {
  for (auto& p : pending) {
    if (!p.used) continue;
    if (p.isConfig) processConfigMessage(p.data, p.len);
    else processCommand(p.data, p.len);
    p.used = false;
  }
}

static void networkStep(uint32_t now) {
  if (!wifiEnabled) return;
  if (WiFi.status() != WL_CONNECTED) {
    if (elapsed(now, lastWifiTryMs, WIFI_RETRY_MS)) {
      lastWifiTryMs = now;
      Serial.println(F("[WIFI] reconnecting..."));
      WiFi.disconnect();
      WiFi.begin(WIFI_SSID, WIFI_PASS);
    }
    return;
  }
  if (!ntpStarted) {
    configTzTime(TZ_POSIX, NTP_SERVER1, NTP_SERVER2);
    ntpStarted = true;
    Serial.printf("[WIFI] connected, IP %s\n", WiFi.localIP().toString().c_str());
  }
  if (!mqttEnabled) return;
  if (!mqtt.connected()) {
    if (!elapsed(now, lastMqttTryMs, MQTT_RETRY_MS)) return;
    lastMqttTryMs = now;
    Serial.printf("[MQTT] connecting to %s:%d ...\n", MQTT_HOST, MQTT_PORT);
    esp_task_wdt_reset();
    const char* user = strlen(MQTT_USER) ? MQTT_USER : nullptr;
    const char* pass = strlen(MQTT_USER) ? MQTT_PASS : nullptr;
    String clientId = String(DEVICE_ID) + "-" + String((uint32_t)ESP.getEfuseMac(), HEX);
    bool ok = mqtt.connect(clientId.c_str(), user, pass,
                           tStatus.c_str(), 1, true, "{\"online\":false}");
    esp_task_wdt_reset();
    if (!ok) {
      Serial.printf("[MQTT] failed, rc=%d\n", mqtt.state());
      return;
    }
    Serial.println(F("[MQTT] connected"));
    mqtt.subscribe(tCmd.c_str(), 1);
    mqtt.subscribe(tConfig.c_str(), 1);
    publishMeta();
    publishStatus();
    lastStatusSig = statusSignature();
    lastStatusMs = now;
    return;
  }
  mqtt.loop();
}

// ============================================================================
// Serial console
// ============================================================================
static void serialStep() {
  while (Serial.available()) {
    char c = (char)Serial.read();
    if (c == '\r' || c == '\n') {
      if (serialLen > 0) {
        serialBuf[serialLen] = 0;
        processCommand(serialBuf, serialLen);
        serialLen = 0;
      }
    } else if (serialLen < sizeof(serialBuf) - 1) {
      serialBuf[serialLen++] = c;
    } else {
      serialLen = 0;
      Serial.println(F("[SER] line too long, discarded"));
    }
  }
}

// ============================================================================
// OLED
// ============================================================================
static const char* fsmShort(Fsm f) {
  switch (f) {
    case FSM_BOOT_DELAY:    return "BOOT";
    case FSM_IDLE:          return "IDLE";
    case FSM_HUMIDIFYING:   return "HUMIDIFY";
    case FSM_DEHUMIDIFYING: return "DEHUMID";
    case FSM_FAULT:         return "FAULT";
  }
  return "?";
}

// Animated comfort face, drawn in a 40x40 box on the right of the screen.
static void drawFace(uint32_t now) {
  int cx = 107, cy = 21;
  const int r = 19;
  if (comfort == CF_UNKNOWN) {
    display.drawCircle(cx, cy, r, SSD1306_WHITE);
    display.setTextSize(2);
    display.setCursor(cx - 5, cy - 7);
    display.print("?");
    display.setTextSize(1);
    return;
  }
  // body motion: happy bounces, cold shivers
  if (comfort == CF_GOOD) cy += ((now / 400) % 2) ? -1 : 0;
  if (comfortWhy & WHY_COLD) cx += ((now / 70) % 2) ? 1 : -1;

  uint16_t fg = SSD1306_WHITE;
  bool flash = (comfort == CF_BAD) && ((now / 350) % 2);
  if (flash) { display.fillCircle(cx, cy, r, SSD1306_WHITE); fg = SSD1306_BLACK; }
  else display.drawCircle(cx, cy, r, SSD1306_WHITE);

  // eyes
  int ex = 7, ey = cy - 5;
  bool blink = (now % 3200) < 160;
  if (comfort == CF_BAD) {
    for (int s = -1; s <= 1; s += 2) {
      int x = cx + s * ex;
      display.drawLine(x - 2, ey - 2, x + 2, ey + 2, fg);
      display.drawLine(x - 2, ey + 2, x + 2, ey - 2, fg);
    }
  } else if (blink) {
    display.drawFastHLine(cx - ex - 2, ey, 5, fg);
    display.drawFastHLine(cx + ex - 2, ey, 5, fg);
  } else {
    display.fillCircle(cx - ex, ey, 2, fg);
    display.fillCircle(cx + ex, ey, 2, fg);
  }

  // mouth
  switch (comfort) {
    case CF_GOOD:   // smile
      for (int x = -8; x <= 8; x++) {
        int y = cy + 5 + (64 - x * x) / 16;
        display.drawPixel(cx + x, y, fg);
        display.drawPixel(cx + x, y + 1, fg);
      }
      break;
    case CF_OK:     // flat
      display.drawFastHLine(cx - 6, cy + 8, 13, fg);
      display.drawFastHLine(cx - 6, cy + 9, 13, fg);
      break;
    case CF_POOR:   // frown
      for (int x = -8; x <= 8; x++) {
        int y = cy + 12 - (64 - x * x) / 16;
        display.drawPixel(cx + x, y, fg);
        display.drawPixel(cx + x, y + 1, fg);
      }
      break;
    default: {      // bad: mouth opening and closing
      int h = ((now / 250) % 2) ? 7 : 4;
      display.drawRoundRect(cx - 5, cy + 5, 11, h, 3, fg);
      break;
    }
  }

  // sad: tear rolling down from the left eye
  if (comfort == CF_POOR) {
    int ty = ey + 3 + (int)((now / 110) % 12);
    display.fillCircle(cx - ex, ty, 1, fg);
  }
  // hot / humid: sweat drop sliding down beside the head
  if (comfortWhy & (WHY_HOT | WHY_HUMID)) {
    int sx = cx + r - 2, sy = cy - 14 + (int)((now / 130) % 14);
    display.fillTriangle(sx - 2, sy, sx + 2, sy, sx, sy - 4, SSD1306_WHITE);
    display.fillCircle(sx, sy + 1, 2, SSD1306_WHITE);
  }
}

static void oledStep(uint32_t now) {
  if (!oledOk) return;
  char line[32];
  display.clearDisplay();
  display.setTextColor(SSD1306_WHITE);

  // Left column (x 0..85): readings
  display.setTextSize(1);
  display.setCursor(0, 0);
  snprintf(line, sizeof(line), "%s %s", mode == MODE_AUTO ? "AUTO" : mode == MODE_DEMO ? "DEMO" : "MAN", fsmShort(fsm));
  display.print(line);

  display.setTextSize(2);
  display.setCursor(0, 10);
  if (everReading) snprintf(line, sizeof(line), "%.0f%%", rh);
  else snprintf(line, sizeof(line), "--%%");
  display.print(line);

  display.setTextSize(1);
  display.setCursor(0, 28);
  if (everReading) snprintf(line, sizeof(line), "T%.1f DP%.1f", tempC, dewC);
  else snprintf(line, sizeof(line), "T-- DP--");
  display.print(line);

  display.setCursor(0, 38);
  if (!isnan(heatIdxC)) snprintf(line, sizeof(line), "Feels %.1fC", heatIdxC);
  else snprintf(line, sizeof(line), "Feels --");
  display.print(line);

  display.setCursor(0, 47);
  {
    Actuator* a = mist.on ? &mist : dehum.on ? &dehum : nullptr;
    if (a) {
      uint32_t onFor = now - a->lastChangeMs;
      if (onFor < a->minOnMs) snprintf(line, sizeof(line), "MinOn %lus", (unsigned long)((a->minOnMs - onFor) / 1000));
      else snprintf(line, sizeof(line), "Run %lum", (unsigned long)(onFor / 60000));
    } else if (dehum.everChanged && !elapsed(now, dehum.lastChangeMs, dehum.minOffMs)) {
      snprintf(line, sizeof(line), "Rest %lus",
               (unsigned long)((dehum.minOffMs - (now - dehum.lastChangeMs)) / 1000));
    } else {
      snprintf(line, sizeof(line), "L%.0f T%.0f H%.0f", cfg.low, cfg.target, cfg.high);
    }
  }
  display.print(line);

  // Right: animated comfort face
  drawFace(now);

  // Bottom line (full width): alerts first, otherwise the comfort verdict
  display.setCursor(0, 56);
  if (fsm == FSM_FAULT) display.print("FAULT: sensor");
  else if (alertMold) display.print("! MOLD RISK");
  else if (alertWifi) display.print("! WIFI LOST");
  else if (fsm == FSM_BOOT_DELAY) {
    uint32_t left = (BOOT_DELAY_MS - min(BOOT_DELAY_MS, now - bootStartMs)) / 1000;
    snprintf(line, sizeof(line), "Starting %lus", (unsigned long)left);
    display.print(line);
  } else {
    comfortText(line, sizeof(line));
    display.print(line);
  }

  display.display();
}

// ============================================================================
// setup / loop
// ============================================================================
static void setupWatchdog() {
#if defined(ESP_ARDUINO_VERSION_MAJOR) && ESP_ARDUINO_VERSION_MAJOR >= 3
  esp_task_wdt_config_t c = {};
  c.timeout_ms = WDT_TIMEOUT_S * 1000;
  c.idle_core_mask = 0;
  c.trigger_panic = true;
  if (esp_task_wdt_reconfigure(&c) != ESP_OK) esp_task_wdt_init(&c);
#else
  esp_task_wdt_init(WDT_TIMEOUT_S, true);
#endif
  esp_task_wdt_add(NULL);
}

void setup() {
  // Outputs OFF before anything else.
  writeOutput(PIN_MIST, false);
  writeOutput(PIN_DEHUM, false);
  pinMode(PIN_MIST, OUTPUT);
  pinMode(PIN_DEHUM, OUTPUT);
  writeOutput(PIN_MIST, false);
  writeOutput(PIN_DEHUM, false);

  Serial.begin(115200);
  delay(200);
  Serial.println();
  Serial.printf("=== Humidity balancer fw %s | SIM_TIMERS=%d OUTPUT_ACTIVE_LOW=%d ===\n",
                FW_VERSION, SIM_TIMERS, OUTPUT_ACTIVE_LOW);
  Serial.println(F("Send JSON commands, e.g. {\"cmd_id\":\"a1\",\"cmd\":\"set_mode\",\"mode\":\"manual\"}"));

  setupWatchdog();
  loadConfig();

  dht.begin();

  Wire.begin(PIN_SDA, PIN_SCL);
  Wire.setClock(400000);   // fast I2C so the face animation stays smooth
  oledOk = display.begin(SSD1306_SWITCHCAPVCC, OLED_ADDR);
  if (oledOk) {
    display.clearDisplay();
    display.setTextSize(1);
    display.setTextColor(SSD1306_WHITE);
    display.setCursor(0, 0);
    display.println("Humidity balancer");
    display.println("Group 12");
    display.println("Starting...");
    display.display();
  } else {
    Serial.println(F("[OLED] not found, continuing without display"));
  }

  String base = String("home/humidity/") + DEVICE_ID;
  tMeta = base + "/meta";
  tTelemetry = base + "/telemetry";
  tStatus = base + "/status";
  tCmd = base + "/cmd";
  tAck = base + "/cmd/ack";
  tConfig = base + "/config";

  if (wifiEnabled) {
    WiFi.mode(WIFI_STA);
    WiFi.setAutoReconnect(true);
    WiFi.begin(WIFI_SSID, WIFI_PASS);
    lastWifiTryMs = millis();
    Serial.printf("[WIFI] connecting to %s ...\n", WIFI_SSID);
    mqtt.setServer(MQTT_HOST, MQTT_PORT);
    mqtt.setCallback(mqttCallback);
    mqtt.setBufferSize(1024);
    mqtt.setSocketTimeout(5);
    mqtt.setKeepAlive(30);
    if (!mqttEnabled) Serial.println(F("[MQTT] no broker set (include/secrets.h missing?); MQTT disabled"));
  } else {
    Serial.println(F("[WIFI] not configured (edit include/config.h); running offline"));
  }

  uint32_t now = millis();
  enterBootDelay(now);
  lastSampleMs = now - SAMPLE_MS;  // sample immediately
}

void loop() {
  esp_task_wdt_reset();
  uint32_t now = millis();

  if (elapsed(now, lastSampleMs, SAMPLE_MS)) {
    lastSampleMs = now;
    sampleSensor(now);
  }

  serialStep();
  networkStep(now);
  processPending();
  // Commands above stamp timers with a fresh millis(); a stale `now` would
  // make (now - since) underflow and end manual mode in the same loop.
  now = millis();
  controlStep(now);

  now = millis();
  String sig = statusSignature();
  if (sig != lastStatusSig || elapsed(now, lastStatusMs, STATUS_MS)) {
    lastStatusSig = sig;
    lastStatusMs = now;
    publishStatus();
  }
  if (elapsed(now, lastTelemetryMs, TELEMETRY_MS)) {
    lastTelemetryMs = now;
    publishTelemetry();
  }
  if (elapsed(now, lastOledMs, OLED_MS)) {
    lastOledMs = now;
    oledStep(now);
  }
  delay(10);
}
