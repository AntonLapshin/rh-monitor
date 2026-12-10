#pragma once

#include <stddef.h>
#include <stdint.h>
#include <stdio.h>

// One sensor sample. Temperatures are stored in Celsius; Fahrenheit is
// derived by the API/UI. reading_id is opaque to the server and is reused on
// every retry so the Durable Object can deduplicate.
struct Reading {
  float temperature_c;
  float humidity;
  char reading_id[80];
};

inline void readingSetId(Reading &reading, const char *deviceId, uint32_t bootTag,
                         uint32_t counter) {
  snprintf(reading.reading_id, sizeof(reading.reading_id), "%s-%08lx-%lu", deviceId,
           (unsigned long)bootTag, (unsigned long)counter);
}
