// Hardware diagnostic (env:diag). Not part of the real firmware.
// Checks the DHT sensor on PIN_DHT: tries DHT22 and DHT11, and watches the raw
// response to the start pulse. Also scans I2C.
#include <Arduino.h>
#include <Wire.h>
#include <DHT.h>
#include "config.h"

static DHT d22(PIN_DHT, DHT22);
static DHT d11(PIN_DHT, DHT11);

// Send a start pulse and count level changes for 5 ms (a live sensor answers with ~80 edges).
static int rawEdges(uint32_t lowUs) {
  pinMode(PIN_DHT, OUTPUT);
  digitalWrite(PIN_DHT, LOW);
  delayMicroseconds(lowUs);
  pinMode(PIN_DHT, INPUT_PULLUP);
  int edges = 0, last = digitalRead(PIN_DHT);
  uint32_t t0 = micros();
  while (micros() - t0 < 5000) {
    int v = digitalRead(PIN_DHT);
    if (v != last) { edges++; last = v; }
  }
  return edges;
}

void setup() {
  digitalWrite(PIN_MIST, OUTPUT_ACTIVE_LOW ? HIGH : LOW);
  digitalWrite(PIN_DEHUM, OUTPUT_ACTIVE_LOW ? HIGH : LOW);
  pinMode(PIN_MIST, OUTPUT);
  pinMode(PIN_DEHUM, OUTPUT);
  Serial.begin(115200);
  delay(500);
  Serial.println("\n=== DIAG ===");
  Wire.begin(PIN_SDA, PIN_SCL);
  Serial.print("[I2C] devices:");
  int n = 0;
  for (uint8_t a = 1; a < 127; a++) {
    Wire.beginTransmission(a);
    if (Wire.endTransmission() == 0) { Serial.printf(" 0x%02X", a); n++; }
  }
  Serial.println(n ? "" : " none");
  d22.begin();
  d11.begin();
}

void loop() {
  delay(2500);
  int e1 = rawEdges(1100);    // DHT22 start pulse
  delay(2500);
  int e2 = rawEdges(20000);   // DHT11 start pulse
  delay(2500);
  float h22 = d22.readHumidity(true), t22 = d22.readTemperature();
  delay(2500);
  float h11 = d11.readHumidity(true), t11 = d11.readTemperature();
  Serial.printf("[RAW] edges after 1ms start=%d, after 20ms start=%d (0 = sensor silent, ~80 = sensor talks)\n", e1, e2);
  Serial.printf("[DHT22] %s", isnan(h22) ? "no answer\n" : "");
  if (!isnan(h22)) Serial.printf("RH=%.1f%% T=%.1fC\n", h22, t22);
  Serial.printf("[DHT11] %s", isnan(h11) ? "no answer\n" : "");
  if (!isnan(h11)) Serial.printf("RH=%.1f%% T=%.1fC\n", h11, t11);
  Serial.println("=== round done ===");
}
