# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project

ESP32 automatic humidity controller (university IoT assignment, Group 12): DHT sensor + SSD1306 OLED + 2-channel relay switching a 12 V mist maker (relay 1, GPIO 26) and a dedicated dehumidifier (relay 2, GPIO 27; replaced the exhaust fan in spec v1.1; too expensive, so the demo uses a mini DC fan on relay 2 as a stand-in, and the firmware still treats it as a dehumidifier). `PROJECT_SPEC_AGENT.md` is the source of truth. Section 5 covers hardware and pins, Section 6 firmware behavior, Section 7 commands, Section 8 MQTT and Section 10 the test plan. If you change behavior, update the spec in the same change. `README_vi.md` is the Vietnamese user guide.

This is a PlatformIO project (Arduino framework, `espressif32@6.9.0`, so Arduino core 2.0.x). The spec's paths `wokwi_single/sketch.ino` etc. were replaced by this layout: `src/main.cpp` (all firmware), `include/config.h` (WiFi/MQTT/pins/defaults), and `diagram.json` + `wokwi.toml` at the root for the Wokwi VS Code simulator.

## Commands

PlatformIO CLI is at `~/.platformio/penv/bin/pio` (not on PATH).

- Build everything: `pio run -e esp32dev -e bench -e wokwi`
- Flash real board: `pio run -e esp32dev -t upload`, then `pio device monitor` (115200; commands are JSON lines sent on Enter)
- The physical sensor is a **DHT11** (the spec says DHT22). It is selected by `DHT_TYPE` in `config.h`; Wokwi keeps DHT22.
- `diag` env flashes `src/diag.cpp` instead of `main.cpp` (I2C scan, DHT11/DHT22 probe, raw pulse check). Other envs exclude it via `build_src_filter`.
- `upload_speed` is 115200 because 921600 fails with this board's CP2102.
- Environments differ only by build flags: `esp32dev` (real timers, relay active-LOW), `bench` (short timers, active-LOW), `wokwi` (`WOKWI_SIM`, short timers, active-HIGH, Wokwi-GUEST WiFi)

There are no unit tests. Verification is the manual test plan in spec Section 10, run in Wokwi or on the `bench` env. The `bench` build has been flashed and boots on the real board (sensor + OLED + relays wired, no loads yet).

## Firmware architecture (`src/main.cpp`)

`loop()` runs in this order: sample the sensor (every `SAMPLE_MS`), `serialStep`, `networkStep` (WiFi/MQTT reconnect without blocking, then `mqtt.loop`), `processPending`, `controlStep`, then status, telemetry and OLED publishing on their own periods.

- **MQTT messages are queued, not handled in the callback.** `mqttCallback` copies payloads into `pending[]` because PubSubClient reuses its buffer when we publish acks. Serial and MQTT `cmd` share one `processCommand`. The retained `config` topic goes through `processConfigMessage` (no `cmd_id`, only `rh_offset`).
- **Sensor pipeline:** reject invalid readings and jumps over 10 % RH (`prevRawH` is always updated, so a real step change passes on the next sample). Then median-of-3, then `rh_offset`. `haveReading` means the filter is full and gates control. `everReading` gates display and hard limits.
- **Auto band** (`updateBand`): low/target/high come from the room temperature (`BAND_*` in `config.h`, spec 6.2), recomputed only on a 1 C change. Users cannot set them: `set_threshold` is refused and only `rh_offset` is stored.
- **FSM:** `BOOT_DELAY` → `IDLE`/`HUMIDIFYING`/`DEHUMIDIFYING` (derived from the actuators each step) and `FAULT` (stale sensor for 60 s; leave via `reset_fault` → `enterBootDelay`).
- **Status publishing** is driven by change detection on `statusSignature()` plus a 30 s heartbeat. A new field that should trigger a publish must be added to the signature.
- **Comfort index** (`updateComfort`, `drawFace`): heat index + dew point + RH band produce GOOD/OK/POOR/BAD and an animated OLED face. It is display/telemetry only and must never drive the relays. The OLED redraws every 120 ms with I2C at 400 kHz, so keep `oledStep` cheap.
- **Watchdog:** `setupWatchdog` has branches for Arduino core 2.x and 3.x APIs.

### Safety invariants (never break these)

- All relay switching goes through `switchOn`/`switchOff`. The interlock, hard limits, min ON/OFF times and the lockout between appliances are checked in `onBlocker`. Never `digitalWrite` the relay pins anywhere else.
- Hard limits apply in every mode: mist is OFF at RH ≥ 70 %, dehumidifier OFF at RH ≤ 30 %. Forced OFF (`force=true`: hard limit, fault, Manual OFF) bypasses min ON. A Manual ON skips min OFF and the lockout, including the dehumidifier min OFF.
- Outputs are written OFF before `pinMode` in `setup()`. The relay level is set by `OUTPUT_ACTIVE_LOW` in `writeOutput`.
- Dehumidifier min OFF (3 min real) is compressor protection and applies in Auto only (there is no min ON, by user choice). Don't shorten it for the `esp32dev` build. The old fan effectiveness test and fan lockout were removed on purpose (spec 6.6).
- Hardware: the load side is not tied to ESP32 GND, and loads are switched through NO contacts (mist on the 12 V positive wire, a 220 V dehumidifier on live only, spec 5.7).
