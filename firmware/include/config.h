#pragma once
// ===== User configuration: edit this file before flashing =====

// ---- Secrets (real board only) ----
// Copy include/secrets.h.example to include/secrets.h (gitignored) and fill in
// your WiFi and private broker account. Anything it defines overrides the
// defaults below. The Wokwi build ignores it and always uses the public broker.
// Without secrets.h the real board runs with MQTT OFF: it never falls back to a
// public broker, where anyone could read the data or send commands.
#if !defined(WOKWI_SIM) && __has_include("secrets.h")
  #include "secrets.h"
#endif

// ---- WiFi ----
// Leave WIFI_SSID as "YOUR_WIFI_SSID" (or empty) to run fully offline
// (local control still works, MQTT is disabled).
#ifdef WOKWI_SIM
  #define WIFI_SSID "Wokwi-GUEST"
  #define WIFI_PASS ""
#else
  #ifndef WIFI_SSID
    #define WIFI_SSID "YOUR_WIFI_SSID"
    #define WIFI_PASS "YOUR_WIFI_PASSWORD"
  #endif
#endif

// ---- MQTT ----
// The private broker (server/mosquitto) is set in secrets.h.
// Wokwi cannot reach the LAN, so the simulation uses a public test broker
// (NO TLS, NO auth). Real builds without MQTT_HOST keep MQTT disabled.
#ifndef MQTT_HOST
  #ifdef WOKWI_SIM
    #define MQTT_HOST "broker.hivemq.com"
  #else
    #define MQTT_HOST ""          // empty = MQTT disabled (local control still works)
  #endif
  #define MQTT_PORT 1883
#endif
#ifndef MQTT_USER
  #define MQTT_USER ""          // empty = no authentication
  #define MQTT_PASS ""
#endif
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

// ---- Auto humidity band (% RH), computed from room temperature, not user set ----
// 40-60 % is the healthy band (WHO, ASHRAE 55, Sterling). In a warm room the top
// is lowered so the dew point stays at or below COMFORT_DP_MAX, but never below
// BAND_HIGH_MIN. The target is the middle of the band.
#define BAND_LOW       40.0f
#define BAND_HIGH_MAX  60.0f
#define BAND_HIGH_MIN  50.0f
#define BAND_T_STEP    1.0f    // deg C: recompute only after this change, keeps the band stable
