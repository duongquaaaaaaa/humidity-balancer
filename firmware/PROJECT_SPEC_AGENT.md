# Project Spec: Automatic Humidity Balancing System (final design)

**Team:** Group 12 "Tam dai con ga" | **Field:** Smart Home | **Assignment:** IoT Device Design (Assignment 5)
**Spec version:** v1.5, 2026-12-27: Manual returns to Auto when the broker is lost (6.7). v1.4, 2026-12-27: automatic humidity band from room temperature, `set_threshold` removed, dehumidifier min ON removed (6.2, 6.3), Manual commands skip all timers (6.7). v1.2, 2026-11-29: adds the comfort index and animated OLED face (6.10, 6.11). v1.1, 2026-11-26: the exhaust fan is replaced by a dedicated dehumidifier and the sensor in hand is a DHT11 (supersedes the fan design, proposal v2.0 and the `wokwi` / `wokwi_fan` iterations)
**Audience:** an AI agent (or engineer) that must understand, build, extend or debug this project without any other context.

---

## 0. How to read this document

- Section 1 is the one-paragraph truth of what the device is.
- Section 4 (devices) and Section 5 (circuit and netlist) are authoritative for hardware.
- Section 6 (firmware behavior) is authoritative for control logic and must match `src/main.cpp`.
- Where something is an estimate or unverified, it is marked **[ESTIMATE]** or **[UNVERIFIED]**.
- **Status:** the firmware (PlatformIO project) compiles and the `bench` build runs on the real ESP32 with sensor, OLED and relay module wired. The dehumidifier is too expensive for the project, so the demo build puts a **mini DC fan on relay 2 as a stand-in**. The fan shows when the firmware switches the dehumidifier, but it does not lower RH. The firmware still treats relay 2 as a dehumidifier (compressor protection timers unchanged). Nothing has been run long-term with loads.

---

## 1. Summary

An ESP32 reads one **DHT11** (indoor temperature and humidity; a DHT22 is supported and recommended for accuracy) and keeps the relative humidity (RH) of a room inside a comfort band using:

- a **12 V ultrasonic mist maker** to raise humidity, and
- a **dedicated dehumidifier** to lower humidity,

both switched by a **2-channel relay module** on the positive wire. Control is a **local closed loop with hysteresis, safety interlocks and hard limits**, so it works with no network. The device also shows values on an **OLED**, publishes telemetry and state over **MQTT**, and accepts validated JSON commands (from MQTT or the serial console).

Comfort band **40 % to 50-60 % RH**, computed from room temperature (6.2); the control target is its middle. Accuracy target: **+/-3 % RH** (see risk R3). The DHT11 (+/-5 % RH, 1 % resolution) cannot meet it; swap to a DHT22 for the final prototype.

### Key design decisions (and why)

| Decision | Reason |
| --- | --- |
| Single indoor DHT sensor, no outdoor sensor | User choice; simpler and cheaper. |
| **Dedicated dehumidifier** instead of an exhaust fan | User choice (v1.1). It dries the room regardless of outdoor air, so the fan effectiveness test and fan lockout were removed. |
| Compressor protection timer (min OFF 3 min) | A compressor must not be restarted right after stopping. |
| No float / water-level sensor | User choice. Mist maker can be damaged by running dry (risk R1). |
| 2-channel relay module on the positive wire | User choice. Loads are 12 V DC. Relay isolates control side from load side. |
| Mist maker on 12 V DC | Safety: low-voltage load. The dehumidifier is normally a 220 V appliance (see 5.7 and risk R6). |

---

## 2. Problem and objectives

In closed rooms humidity changes slowly and unevenly. Damp conditions cause condensation and mold; dry air causes discomfort. Manual control is inconvenient.

Objectives:

1. Measure RH and temperature continuously; compute dew point.
2. Automatically hold RH in the band **without oscillation** between the two appliances.
3. Never run both appliances together; protect against rapid cycling.
4. Keep controlling locally and fail safe if Wi-Fi, cloud or the sensor is unavailable.
5. Report state remotely and accept only authenticated-style, validated commands.
6. Show readings locally on a display.

---

## 3. System architecture

```
                         220 V AC mains (only the two adapters touch it)
                          |                                  |
                     [fuse on live]                    [fuse on live]
                          |                                  |
                  5 V USB charger                    12 V DC adapter (2 A or more)
                     (1 A or more)                      (+)            (-)
                          |                              |              |
                    USB   v                              |              |
              +--------------------+                     |              |
 DHT11 -----> |      ESP32         | ---IN1/IN2---> [2-CH RELAY MODULE] |
 OLED  <----> |  (control + MQTT)  |                COM1 <--------------+ (+)
              +--------------------+                NO1 --> Mist maker (+)
                   |  Wi-Fi                         (-) of adapter --> Mist (-)
                   v                                COM2/NO2 --> dehumidifier power (see 5.7)
            MQTT broker --> dashboard (optional)
```

- **Local loop (always on):** ESP32 reads the sensor and switches the relays from thresholds, independent of the network.
- **Remote (optional):** telemetry/state published; commands received on `cmd`/`config` topics.

---

## 4. Devices (bill of materials)

Only the DHT22 price comes from the original proposal; **all other prices are rough estimates for Vietnam [ESTIMATE]** and must be checked against real listings.

### 4.1 Electronics

| # | Item | Qty | Role | Est. price (VND) | Notes |
| --- | --- | --- | --- | --- | --- |
| 1 | ESP32 DevKit (classic ESP32, 30 or 38 pin) | 1 | Controller, Wi-Fi, MQTT | owned by user | Pin numbers below assume classic ESP32. ESP32-S3/C3 need remapping. |
| 2 | DHT11 module (in hand) or DHT22 (recommended) | 1 | Indoor temperature + humidity | 50-80k (DHT22) | Bare sensor needs 10k pull-up DATA to VCC; most 3-pin modules have it built in. Set `DHT_TYPE` in `include/config.h`. |
| 3 | 0.96" OLED SSD1306, I2C, address 0x3C | 1 | Local display | 50-70k | I2C version (4 pins), not SPI. |
| 4 | 2-channel relay module, 5 V coil | 1 | Switches the two DC loads | 25-40k | Prefer opto-isolated. Check DC rating (typ. 10 A at 30 V DC). |

### 4.2 Loads and power

| # | Item | Qty | Est. price (VND) | Notes |
| --- | --- | --- | --- | --- |
| 5 | Ultrasonic mist maker module with driver, 12 V DC | 1 | 80-200k | Check voltage (some are 24 V or 5 V) and current. No water sensor in this design. |
| 6 | Dedicated dehumidifier (demo: mini 5-12 V DC fan as a stand-in, too expensive) | 1 | [ESTIMATE] | Must **auto-restart when power returns** (mechanical switch or "auto restart" feature), otherwise relay switching cannot turn it on. Check current vs relay rating. |
| 7 | 12 V DC adapter, 2 A or more | 1 | 60-120k | Powers the mist maker. Current at least 2x load current. Certified. |
| 8 | 5 V USB charger, 1 A or more | 1 | 30-50k | Powers the ESP32 (and relay coils via VIN). Reuse a phone charger if available. |
| 10 | Fuse and holder | 1 | 15-30k | On the live wire at the mains input of the adapters. |
| 11 | Mains plug, socket, wire | 1 set | 50-100k | Only the two adapter inputs touch mains. |

### 4.3 Wiring, mechanical, test

| # | Item | Qty | Est. price (VND) |
| --- | --- | --- | --- |
| 12 | Project enclosure (insulated) | 1 | 30-60k |
| 13 | Perfboard or breadboard | 1 | 10-20k |
| 14 | Jumper / hookup wire | 1 set | 20-30k |
| 15 | Screw terminal blocks | few | 10-20k |
| 16 | Resistor 10k (DHT22 pull-up, bare sensor only) | 1-2 | ~5k |
| 17 | Reference hygrometer (calibration) | 1 | 60-120k |
| 18 | Table salt + small sealed container (salt test, about 75 % RH) | 1 | ~5k |
| 19 | Distilled water for the mist maker | 1 bottle | 10-20k |
| 20 | USB data cable for programming | 1 | 0-30k |

**Total [ESTIMATE]:** roughly **565k-1,155k VND**, excluding the ESP32.

### 4.4 Removed from earlier versions (do NOT buy or wire)

SHT31 sensors, second (outdoor) sensor, float switches, MOSFET modules, exhaust fan and its flyback diode (v1.1), separate humidifier appliance, 5 V relay power from a separate supply.

---

## 5. Circuit

### 5.1 Pin assignment (authoritative)

| ESP32 pin | Connected to | Direction | Notes |
| --- | --- | --- | --- |
| GPIO 4 | DHT22 DATA | in | 10k pull-up to 3V3 if bare sensor |
| GPIO 21 | OLED SDA | I2C | default I2C SDA |
| GPIO 22 | OLED SCL | I2C | default I2C SCL |
| GPIO 26 | Relay module IN1 (mist maker) | out | not a strapping pin |
| GPIO 27 | Relay module IN2 (dehumidifier) | out | not a strapping pin |
| 3V3 | DHT22 VCC, OLED VCC | power | |
| VIN (5 V) | Relay module VCC | power | 5 V comes from the USB charger |
| GND | DHT22 GND, OLED GND, relay module GND | ground | |

Strapping pins GPIO 0, 2, 12, 15 are deliberately unused.

### 5.2 Netlist (one row per wire)

| # | From | To | Wire |
| --- | --- | --- | --- |
| 1 | ESP32 3V3 | DHT22 VCC | 3.3 V |
| 2 | ESP32 3V3 | OLED VCC | 3.3 V |
| 3 | ESP32 GND | DHT22 GND | ground |
| 4 | ESP32 GND | OLED GND | ground |
| 5 | ESP32 GPIO 4 | DHT22 DATA | signal |
| 6 | 10k resistor (bare sensor only) | between DHT22 DATA and 3V3 | pull-up |
| 7 | ESP32 GPIO 21 | OLED SDA | I2C |
| 8 | ESP32 GPIO 22 | OLED SCL | I2C |
| 9 | ESP32 VIN | Relay VCC | 5 V |
| 10 | ESP32 GND | Relay GND | ground |
| 11 | ESP32 GPIO 26 | Relay IN1 | control |
| 12 | ESP32 GPIO 27 | Relay IN2 | control |
| 13 | 5 V charger | ESP32 USB | power |
| 14 | 12 V adapter (+) | Relay 1 COM | 12 V + |
| 15 | Relay 1 NO | Mist maker (+) | 12 V + switched |
| 16 | 12 V adapter (-) | Mist maker (-) | 12 V - |
| 17 | Relay 2 COM / NO | in series with the dehumidifier supply (see 5.7) | switched |

### 5.3 Wiring rules

- **Switch the positive wire** of each load through relay COM and NO. Use **normally open (NO)** so a dead or resetting controller leaves both loads OFF.
- **Keep grounds separate:** do **not** connect the 12 V adapter negative (or anything on the dehumidifier side) to the ESP32 GND. The relay module isolates the control side from the load side. (This is the opposite of a MOSFET design, where grounds must be common.)
- Only the two certified adapters touch 220 V. Fuse the live wire. Use insulated terminals. **Have someone experienced review the mains side before first power-on.**
- Mount the DHT22 away from heat sources (ESP32, relay module, adapters) and away from the mist outlet and windows, at breathing height.
- Relay module logic level: most 2-channel modules are **active-LOW** (input LOW = relay ON). Some have an H/L jumper. If a relay stays on when it should be off with 3.3 V signals, use an opto-isolated module with its VCC/JD-VCC jumper in place, or add a transistor buffer.

### 5.4 Optional hardware interlock (not implemented in the sketch wiring)

Only possible if both loads share one supply. With a 12 V mist maker and a 220 V dehumidifier the supplies differ, so the interlock is software only. With the mini DC fan stand-in both loads are low-voltage DC, so the fan can be fed through relay 1's NC contact to add a wired interlock. The firmware also enforces this interlock in software.

### 5.5 Signal wiring diagram (text)

```
                 +----------------------+
 DHT22  VCC ---- | 3V3                  |
        DATA --- | GPIO4  (10k to 3V3)  |
        GND ---- | GND                  |
                 |                      |
 OLED   VCC ---- | 3V3                  |
        GND ---- | GND                  |
        SDA ---- | GPIO21               |
        SCL ---- | GPIO22               |
                 |                      |       2-CH RELAY MODULE
                 | VIN (5V) ----------- | ----- VCC
                 | GND --------------- | ----- GND
                 | GPIO26 ------------- | ----- IN1  (mist maker)
                 | GPIO27 ------------- | ----- IN2  (dehumidifier)
                 +----------------------+
```

### 5.6 Power and load wiring diagram (text)

```
12V adapter (+) ----> [R1 COM]
                      [R1 NO ] ---> Mist (+)
12V adapter (-) --------------------> Mist (-)

Dehumidifier supply ---> [R2 COM]
                         [R2 NO ] ---> Dehumidifier     (see 5.7)

5V USB charger --> ESP32 USB      (ESP32 GND is NOT tied to the load side)
```

### 5.7 Dehumidifier connection (decide when it is bought)

- **The dehumidifier must start by itself when power is applied.** Many units with touch buttons stay OFF after a power cut; relay switching then does nothing. Buy one with a mechanical switch or an "auto restart" feature, set its own humidistat to the lowest / continuous setting, and let the ESP32 switch its power.
- A 220 V unit puts **mains on the relay contacts**: switch the **live** wire only, check the relay rating (typ. 10 A 250 VAC; a small dehumidifier draws about 1-2 A), use an insulated enclosure and screw terminals, keep the low-voltage side physically separated, and have the wiring reviewed by someone qualified (risk R6). A safer alternative is to switch a certified relay socket / smart plug instead of wiring mains yourself.
- A small 12 V Peltier dehumidifier can be wired like the mist maker (relay 2 COM to 12 V +, NO to its +); add a 1N4007 flyback diode if it has a fan or motor.

---

## 6. Firmware behavior (authoritative; matches `src/main.cpp`)

### 6.1 Build options (top of sketch)

PlatformIO environments: `esp32dev` (real), `bench` (real board, short timers), `wokwi` (simulation), `diag` (hardware diagnostic).

| Define | Real hardware | Wokwi simulation |
| --- | --- | --- |
| `DHT_TYPE` (`config.h`) | `DHT11` (current sensor) or `DHT22` | `DHT22` |
| `SIM_TIMERS` | **0** (real timers) | 1 (short timers) |
| `OUTPUT_ACTIVE_LOW` | **1** for typical relay module (check H/L jumper) | 0 (Wokwi relay is active-HIGH) |

Libraries: `DHT sensor library`, `Adafruit Unified Sensor`, `PubSubClient`, `ArduinoJson` (v7 API), `Adafruit SSD1306`, `Adafruit GFX Library`.

### 6.2 Default configuration

| Parameter | Default | Stored in flash (Preferences namespace `humctl4`) |
| --- | --- | --- |
| `rh_offset` (calibration) | 0 | yes |

**Auto band (`updateBand`), not user configurable:**

- `low` = 40 %.
- `high` = floor(RH at which the dew point is 16.8 C at the current temperature), clamped to 50-60 %. 40-60 % is the healthy band (WHO, ASHRAE 55, Sterling); 16.8 C is the ASHRAE 55 limit of 12 g/kg.
- `target` = round((`low` + `high`) / 2).
- Recomputed only when the temperature differs by 1 C or more from the one last used, so the band stays stable.

| T | low / target / high |
| --- | --- |
| <= 25 C | 40 / 50 / 60 |
| 26 C | 40 / 48 / 56 |
| 27 C | 40 / 47 / 53 |
| >= 28 C | 40 / 45 / 50 |

### 6.3 Timers

| Constant | Real (`SIM_TIMERS=0`) | Sim (`SIM_TIMERS=1`) |
| --- | --- | --- |
| Mist min ON / min OFF | 60 s / 60 s | 10 s / 10 s |
| Dehumidifier min ON / min OFF (compressor protection) | none / 3 min | none / 10 s |
| Lockout between the two appliances | 60 s | 5 s |
| Boot delay | 30 s | 15 s |
| Sensor sample period | 5 s | 3 s |
| Mold timer (RH > 70 % continuously) | 1 h | 60 s |
| Sensor stale timeout | 60 s | 60 s |
| Telemetry period | 10 s | 10 s |
| Status heartbeat | 30 s | 30 s |

### 6.4 State machine

States: `BOOT_DELAY` -> `IDLE` <-> `HUMIDIFYING` / `DEHUMIDIFYING`, and `FAULT`.

- **Boot:** both outputs OFF. Wait for a valid filtered reading (3 samples) **and** the boot delay, then enter `IDLE` (Auto). Calibration restored from flash.
- **FAULT:** entered when no valid reading for 60 s. Both OFF. Leaves only via `reset_fault` (returns to `BOOT_DELAY`).

### 6.5 Auto control (hysteresis)

| Appliance | Turns ON | Turns OFF |
| --- | --- | --- |
| Mist maker | both OFF and RH < `low` | RH >= `target` |
| Dehumidifier | both OFF and RH > `high` | RH <= `target` |

Separate start and stop points prevent the two appliances acting on the same RH value.

### 6.6 Fan effectiveness test (removed in v1.1)

The exhaust-fan design needed a periodic check that the fan actually lowered RH, with a lockout when it did not. A dedicated dehumidifier always removes moisture, so v1.1 removed the test, the `fan_lockout` status field, the `fan_ineffective` alert and the `clear_fan_lockout` command.

### 6.7 Safety rules (all modes unless stated)

- Mist maker and dehumidifier are **never ON together** (software interlock in the actuator functions).
- Hard limits **in every mode including Manual:** mist forced OFF at RH >= 70 %; dehumidifier forced OFF at RH <= 30 %. Starting an appliance is refused if its hard limit is already violated.
- Minimum ON/OFF times and the lockout between appliances (6.3) apply in Auto. Forced OFF (hard limit, fault) bypasses minimum ON.
- **Manual commands skip the timing rules:** a Manual ON ignores min OFF and the lockout, a Manual OFF ignores min ON. This includes the dehumidifier min OFF (user choice, the load is a mini fan): with a real compressor the user must wait 3 min before a Manual ON. Interlock, hard limits and readiness still apply.
- **Manual mode timeout:** default 30 min (`duration_min` 1-240 on an ON command), then returns to Auto.
- **Broker loss:** in Manual, losing Wi-Fi or the broker for 10 s returns to Auto, because nobody can switch the appliances remotely. A running appliance then follows the Auto rules (OFF at target). The controller stays in Auto after reconnecting. Manual can still be set from the serial console while offline.
- **Sensor trust:** a reading is rejected if invalid, outside 0-100 % RH, or jumps by more than 10 % RH from the previous raw sample. A median-of-3 filter smooths single spikes. No valid reading for 60 s -> both OFF, `FAULT`.
- **Watchdog:** ESP32 task watchdog (15 s). On reset the relays go to OFF.
- **No water sensing:** the controller cannot detect an empty mist tank (risk R1).

### 6.8 Alerts

`mold_risk` (RH > 70 % for the mold timer, **or** room temperature minus dew point < 2 C), `sensor_fault`, `wifi_lost`.

### 6.9 Sensor and calculations

- DHT read every sample period (DHT22 needs at least 2 s between reads, DHT11 1 s).
- `rh_offset` is added to the raw RH, then clamped to 0-100.
- Dew point (Magnus): `a=17.62, b=243.12, g = ln(RH/100) + a*T/(b+T), dew = b*g/(a-g)`.

### 6.10 OLED screen (128x64, redrawn every 120 ms, I2C at 400 kHz)

Left column shows the readings; the right 40x40 area shows the animated comfort face (6.11).

```
AUTO DEHUMID       (face)   <- mode (AUTO / MAN) + short state: BOOT, IDLE, HUMIDIFY, DEHUMID, FAULT
59%                (face)   <- RH, large text
T25.6 DP17.0       (face)   <- temperature, dew point
Feels 25.8C        (face)   <- NOAA heat index ("feels like")
L40 T45 H50                 <- auto band; or "MinOn 45s" (mist only) / "Run 3m" / "Rest 90s"
OK: HUMID                   <- alerts first ("FAULT: sensor", "! MOLD RISK", "! WIFI LOST", "Starting 12s"), else comfort verdict
```

If the OLED is not found, the controller continues without it.

### 6.11 Comfort index and face (display/report only, never switches relays)

Inputs: T, RH, dew point and the NOAA heat index (Rothfusz regression, Steadman formula below 80 F). Limits are in `include/config.h` (`COMFORT_*`).

Reasons (any combination):

| Reason | Condition | Basis |
| --- | --- | --- |
| HOT | T > 26 C or heat index > 27 C | ASHRAE 55 summer zone (simplified) |
| COLD | T < 20 C | ASHRAE 55 winter zone (simplified) |
| HUMID | RH > 60 % or dew point > 16.8 C | healthy RH band; ASHRAE 55 humidity ratio 0.012 kg/kg |
| DRY | RH < 40 % | healthy RH band |

Level (first match wins):

| Level | Condition | Face |
| --- | --- | --- |
| BAD | heat index >= 32 C (NOAA extreme caution), dew point >= 24 C (oppressive), RH >= 80 or < 25 %, T < 16 or > 32 C | X eyes, mouth opening/closing, face flashes inverted |
| POOR | heat index >= 27 C (NOAA caution), dew point >= 20 C, RH > 70 or < 30 %, T < 18 or > 29 C | frown, tear rolling down |
| OK | any reason flag | flat mouth, blinking |
| GOOD | no reason flag | smile, blinking, bouncing |

Extra animation: HOT or HUMID adds a sweat drop sliding down beside the head; COLD makes the face shiver. No reading or FAULT shows a "?" face.

Examples: 24 C / 50 % = GOOD; 25.6 C / 59 % = OK: HUMID; 28 C / 65 % = POOR: HOT HUMID; 30 C / 75 % = BAD: HOT HUMID; 22 C / 35 % = OK: DRY.

---

## 7. Commands (Serial Monitor JSON line, or MQTT `cmd` topic)

Every command needs a unique `cmd_id`; the last 8 ids are remembered and duplicates are rejected. Every command gets an acknowledgement.

| Command | Payload example | Notes |
| --- | --- | --- |
| Set mode | `{"cmd_id":"a1","cmd":"set_mode","mode":"manual"}` | `auto` or `manual`. Manual starts a 30 min timeout. |
| Set thresholds (removed in v1.4) | `set_threshold` | Always refused: the band is automatic (6.2). |
| Mist on/off | `{"cmd_id":"a3","cmd":"mist","state":"on","duration_min":1}` | Manual mode only. |
| Dehumidifier on/off | `{"cmd_id":"a4","cmd":"dehum","state":"on","duration_min":1}` | Manual mode only. |
| Calibrate | `{"cmd_id":"a5","cmd":"calibrate","rh_offset":-1.5}` | Within +/-10. Restarts the filter. |
| Clear fault | `{"cmd_id":"a6","cmd":"reset_fault"}` | Only valid in `FAULT`. |

**Validation rules:** `rh_offset` within +/-10; `state` must be `on`/`off`; manual ON/OFF only in manual mode; reject malformed JSON, missing `cmd_id`/`cmd`, unknown commands, duplicates; reject any request that violates the interlock, hard limits or readiness. Min timers and the lockout are not checked for Manual commands.

**Acknowledgement:** `{"cmd_id":"a2","ok":true}` or `{"cmd_id":"a2","ok":false,"reason":"manual mode required"}`.

---

## 8. MQTT

Default `DEVICE_ID`: `humidity-ctrl-g12-single-sim` (change to a unique value on a public broker). Simulation broker (Wokwi only): `broker.hivemq.com:1883`. A real build without `include/secrets.h` (no `MQTT_HOST`) keeps MQTT disabled and never falls back to the public broker; local control still works., **no TLS, no authentication**. Real board: `include/secrets.h` (gitignored, from `secrets.h.example`) sets WiFi and the private Mosquitto broker in `server/mosquitto/` (LAN, username = `DEVICE_ID`, per-device ACL, no TLS yet). The `wokwi` build ignores `secrets.h`.

| Purpose | Topic | Retained | Notes |
| --- | --- | --- | --- |
| Metadata | `home/humidity/<device_id>/meta` | yes | sent at connect |
| Telemetry | `home/humidity/<device_id>/telemetry` | no | every 10 s |
| State + online | `home/humidity/<device_id>/status` | yes | on change and every 30 s; LWT publishes `{"online":false}` (QoS 1, retained) on unexpected disconnect |
| Commands in | `home/humidity/<device_id>/cmd` | no | subscribed at QoS 1 |
| Command results | `home/humidity/<device_id>/cmd/ack` | no | |
| Persistent settings | `home/humidity/<device_id>/config` | yes | `{rh_offset}`, same validation; other fields are ignored |

Telemetry: `{"ts":"2026-11-26T21:00:05+07:00","rh":46.2,"t":27.1,"dew_point":14.5,"heat_index":28.9,"comfort":"poor","comfort_why":["hot"],"wifi_rssi":-60}` (uses `uptime_s` instead of `ts` until NTP syncs).

Status fields: `online, mode, fsm, mist, dehum, threshold{low,target,high,ref_t}, rh_offset, alerts[], comfort, error, uptime_s`.

Limitations: PubSubClient publishes at **QoS 0 only**. For production use TLS, per-device credentials and broker ACLs (the sim does not).

---

## 9. Project files

| Path | Content |
| --- | --- |
| `platformio.ini` | PlatformIO environments `esp32dev`, `bench`, `wokwi`, `diag` |
| `include/config.h` | WiFi, MQTT, pins, sensor type, auto band limits |
| `include/secrets.h.example` | Template for WiFi and private broker credentials; copy to gitignored `secrets.h` |
| `src/main.cpp` | Firmware |
| `src/diag.cpp` | Hardware diagnostic (env `diag` only) |
| `diagram.json`, `wokwi.toml` | Wokwi circuit (relay modules + LEDs stand in for the loads) |
| `README_vi.md` | Vietnamese user guide |

### Wokwi simulation notes

- One DHT22 (GPIO 4, sliders set RH and temperature), OLED (21/22), two relay modules (GPIO 26/27) with green (mist) and red (dehumidifier) LEDs on the NO contacts.
- Relay module in Wokwi is active-HIGH; the `wokwi` env sets `OUTPUT_ACTIVE_LOW` = 0.

---

## 10. Test plan

Run in Wokwi first (short timers), then on hardware (`SIM_TIMERS` = 0).

| # | Action | Expected |
| --- | --- | --- |
| 1 | RH 35 % | Mist ON after boot delay; OFF at RH >= target |
| 2 | RH 65 % | Dehumidifier ON after boot delay; stays ON (no periodic check); OFF as soon as RH <= target |
| 3 | Dehumidifier just turned OFF, RH rises above `high` again | Stays OFF until min OFF (3 min real) has passed; OLED shows `Rest` |
| 4 | Manual, dehum on, off, on again immediately | All accepted |
| 6 | Manual, stop the broker | Back to Auto about 10 s after the loss is detected; still Auto after the broker returns |
| 7 | Manual, RH 72 %, mist on | Refused: hard limit |
| 8 | Dehum on while mist on | Refused: interlock |
| 9 | Same `cmd_id` twice | Second rejected as duplicate |
| 10 | Manual on with `duration_min` 1 | Returns to Auto after 1 minute |
| 11 | Jump RH 45 % -> 80 % in one step | One sample rejected; control stays stable |
| 12 | Disconnect DHT22 DATA | After 60 s both OFF, `FAULT`; reconnect, then `reset_fault` |
| 13 | Restart | Both outputs OFF during boot delay; calibration restored |
| 14 | `set_threshold` | `ok:false`: band is automatic |
| 16 | Temperature 24 C, then 30 C | Band goes from 40/50/60 to 40/45/50 |
| 15 | Breathe on the sensor (RH and dew point rise) | Face goes GOOD/OK -> POOR -> BAD with sweat drop; relays follow only the RH thresholds |

Hardware-only checks: with loads unplugged, relays stay OFF at boot and click correctly (verify `OUTPUT_ACTIVE_LOW`); calibrate the sensor with the salt test (about 75 % RH) and set `rh_offset`; confirm accuracy against the reference hygrometer.

---

## 11. Assembly order

1. Power only the ESP32 and OLED; confirm the display starts.
2. Add the DHT sensor; confirm sensible readings on the OLED and Serial Monitor (flash env `diag` if it reads nothing).
3. Connect the relay module (VIN, GND, IN1, IN2) with **no loads**; confirm both relays are OFF at boot and respond to manual commands (flip `OUTPUT_ACTIVE_LOW` if inverted).
4. Wire the 12 V side with loads **unplugged**; verify with a multimeter that COM/NO switch.
5. Connect the mist maker. Connect the dehumidifier following 5.7; have any mains wiring reviewed first.
6. Calibrate, then run Auto for several hours in the real room.

---

## 12. Risks and mitigations

| ID | Risk | Mitigation |
| --- | --- | --- |
| R1 | Mist maker runs dry and the disc is damaged (no water sensor) | Refill by hand; use distilled water; or choose a mist module with built-in dry-run protection; or add a float switch later (cheap, small code change). |
| R2 | Dehumidifier does not restart after its power is switched back on (electronic controls) | Buy a model with auto-restart or a mechanical switch; test before installing (5.7). |
| R3 | Sensor accuracy: DHT11 +/-5 % RH (current), DHT22 about +/-2-5 % RH, vs +/-3 % target; drift over time | Swap to DHT22;  Salt-test calibration, `rh_offset`, re-calibrate periodically, protect from condensation. |
| R4 | Appliance or relay failure leaves a load energised | NO contacts, boot-safe GPIOs, watchdog, optional hardware interlock (5.4). |
| R5 | Relay module wrong active level or leaks at 3.3 V logic | Set `OUTPUT_ACTIVE_LOW` correctly; opto-isolated module; test with loads unplugged. |
| R6 | Mains wiring hazard, especially relay 2 switching a 220 V dehumidifier | Switch live only, fuse, insulated enclosure, relay rated for the load, expert review; or switch a certified relay socket / smart plug. |
| R7 | Unauthorized MQTT control | Use TLS, per-device credentials and ACLs on a private broker; the sim broker is open. |
| R8 | Uneven humidity in the room | Place the sensor away from the mist outlet, windows and heat; test positions. |
| R9 | Firmware untested | Compile and test in Wokwi, then bench-test before connecting loads. |

---

## 13. Deliverables

1. Working prototype: ESP32 + DHT sensor + OLED + 2-channel relay + mist maker + dehumidifier.
2. Firmware with Auto/Manual control, FSM, timers (incl. compressor protection), hard limits and fault handling.
3. MQTT integration with metadata, telemetry, state, commands, acknowledgements and LWT (secured for the real deployment).
4. Web dashboard (`dashboard/web/`) reading the MQTT topics and sending commands.
5. Calibration and test results showing the achieved RH accuracy and stable control.
6. Final documentation: this spec, wiring diagrams, bill of materials with real prices.

---

## 14. Open items for the next person or agent

- Confirm the relay module's active level and set `OUTPUT_ACTIVE_LOW` for the real board.
- Buy the dehumidifier (auto-restart, voltage, current) and decide how relay 2 switches it (5.7).
- Choose the mist maker (voltage, dry-run protection), then size the 12 V adapter.
- Replace the DHT11 with a DHT22 to approach the +/-3 % RH target.
- Decide whether to add a float switch (R1).
- Replace estimated prices with real ones and fill purchase links.
- Set up a private MQTT broker with TLS, credentials and ACLs before deployment.
