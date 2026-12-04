#pragma once
// ===== User configuration: edit this file before flashing =====

// ---- WiFi ----
// Leave WIFI_SSID as "YOUR_WIFI_SSID" (or empty) to run fully offline
// (local control still works, MQTT is disabled).
#ifdef WOKWI_SIM
  #define WIFI_SSID "Wokwi-GUEST"
  #define WIFI_PASS ""
#else
  #define WIFI_SSID "YOUR_WIFI_SSID"
  #define WIFI_PASS "YOUR_WIFI_PASSWORD"
#endif

// ---- MQTT ----
// Public test broker: NO TLS, NO auth. Use a private broker for real deployment.
#define MQTT_HOST "broker.hivemq.com"
#define MQTT_PORT 1883
#define MQTT_USER ""          // empty = no authentication
#define MQTT_PASS ""
// Must be unique on a public broker.
#ifdef WOKWI_SIM
  #define DEVICE_ID "humidity-ctrl-g12-single-sim"
#else
  #define DEVICE_ID "humidity-ctrl-g12-single"
#endif

// ---- Time (NTP) ----
#define TZ_POSIX      "ICT-7"     // Vietnam, UTC+7
#define TZ_ISO_SUFFIX "+07:00"
#define NTP_SERVER1   "pool.ntp.org"
#define NTP_SERVER2   "time.google.com"

// ---- Sensor type ----
// The team's real sensor is a DHT11 (blue). Use DHT22 (white) if you swap it.
// Wokwi only has a DHT22.
#ifdef WOKWI_SIM
  #define DHT_TYPE DHT22
#else
  #define DHT_TYPE DHT11
#endif

// ---- Pins (classic ESP32 DevKit) ----
#define PIN_DHT   4
#define PIN_SDA   21
#define PIN_SCL   22
#define PIN_MIST  26   // relay IN1
#define PIN_DEHUM 27   // relay IN2 (dehumidifier)
#define OLED_ADDR 0x3C

// ---- Build options (normally set per environment in platformio.ini) ----
#ifndef SIM_TIMERS
  #define SIM_TIMERS 0
#endif
#ifndef OUTPUT_ACTIVE_LOW
  #define OUTPUT_ACTIVE_LOW 1
#endif

// ---- Comfort evaluation (OLED face + telemetry only; does NOT switch relays) ----
// ASHRAE 55 comfort zone (simplified), healthy RH band, NOAA heat index.
#define COMFORT_T_MIN   20.0f   // deg C
#define COMFORT_T_MAX   26.0f   // deg C
#define COMFORT_RH_MIN  40.0f   // %
#define COMFORT_RH_MAX  60.0f   // %
#define COMFORT_DP_MAX  16.8f   // deg C: ASHRAE 55 humidity ratio limit 0.012 kg/kg

// ---- Default thresholds (% RH); overridden by values saved in flash ----
#define DEFAULT_LOW    40.0f
#define DEFAULT_TARGET 45.0f
#define DEFAULT_HIGH   50.0f
