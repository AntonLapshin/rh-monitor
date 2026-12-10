#pragma once

#include <Arduino.h>

#include "config.h"

#if RH_DEBUG
#define LOG_I(fmt, ...) \
  do { Serial.printf("[%8lu] " fmt "\n", (unsigned long)millis(), ##__VA_ARGS__); } while (0)
#else
#define LOG_I(fmt, ...) \
  do { (void)0; } while (0)
#endif

#define LOG_W(fmt, ...) \
  do { Serial.printf("[%8lu] WARN " fmt "\n", (unsigned long)millis(), ##__VA_ARGS__); } while (0)

#define LOG_E(fmt, ...) \
  do { Serial.printf("[%8lu] ERROR " fmt "\n", (unsigned long)millis(), ##__VA_ARGS__); } while (0)
