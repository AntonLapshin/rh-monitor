#pragma once

#include <Arduino.h>

#include "reading.h"

// Network layer: WiFi lifecycle + one HTTPS POST per reading.
// The caller (main.cpp) owns scheduling, retries, and backoff.

void netBegin();
bool netEnsureWifi(uint32_t timeoutMs);
int netRssi();

// POST /api/v1/readings. Returns the HTTP status code, or a negative
// HTTPClient/WiFiClient error. `response` receives up to a few hundred bytes
// of the response body for diagnostics.
int netPostReading(const Reading &reading, int rssi, String &response);
