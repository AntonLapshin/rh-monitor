#pragma once

// Compile-time defaults for RH Monitor. Production builds use the generated
// firmware/src/secrets.h (created by scripts/gen-secrets.py), which overrides
// every deployment value below. Keeping #ifndef defaults means `pio run` still
// compiles on a fresh checkout, but a board built without secrets.h cannot
// join WiFi or authenticate.
#if defined(__has_include)
#if __has_include("secrets.h")
#include "secrets.h"
#endif
#endif

#ifndef RH_WIFI_SSID
#define RH_WIFI_SSID ""
#endif
#ifndef RH_WIFI_PASS
#define RH_WIFI_PASS ""
#endif
#ifndef RH_API_URL
#define RH_API_URL "http://localhost:8787"
#endif
#ifndef RH_DEVICE_ID
#define RH_DEVICE_ID "unconfigured"
#endif
#ifndef RH_DEVICE_NAME
#define RH_DEVICE_NAME "Unconfigured"
#endif
#ifndef RH_DEVICE_TOKEN
#define RH_DEVICE_TOKEN ""
#endif
#ifndef RH_INTERVAL_SECONDS
#define RH_INTERVAL_SECONDS 60
#endif
#ifndef RH_SENSOR_PIN
#define RH_SENSOR_PIN 4
#endif
#ifndef RH_SENSOR_MODEL
#define RH_SENSOR_MODEL DHT11
#endif
#ifndef RH_POWER_MODE
#define RH_POWER_MODE 0
#endif
#ifndef RH_HTTP_TIMEOUT_MS
#define RH_HTTP_TIMEOUT_MS 10000
#endif
#ifndef RH_DEBUG
#define RH_DEBUG 1
#endif
#ifndef RH_FW_VERSION
#define RH_FW_VERSION "1.0.0"
#endif

#define RH_INTERVAL_MS        ((uint32_t)RH_INTERVAL_SECONDS * 1000UL)
#define RH_FIRST_READING_MS   5000UL   // let DHT + WiFi settle after boot
#define RH_SENSOR_RETRIES     3
#define RH_SENSOR_RETRY_MS    2000UL
#define RH_WIFI_TIMEOUT_MS    15000UL
#define RH_MAX_ATTEMPTS       3
#define RH_BACKOFF_START_MS   5000UL
#define RH_BACKOFF_MAX_MS     30000UL
#define RH_AUTH_BACKOFF_MS    60000UL
#define RH_DEEP_SLEEP_RETRY_S 30UL

#if RH_INTERVAL_SECONDS < 10 || RH_INTERVAL_SECONDS > 3600
#error "RH_INTERVAL_SECONDS must be between 10 and 3600"
#endif

#define RH_STRINGIFY_INNER(x) #x
#define RH_STRINGIFY(x) RH_STRINGIFY_INNER(x)
#define RH_SENSOR_MODEL_NAME RH_STRINGIFY(RH_SENSOR_MODEL)
