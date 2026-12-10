#include "sensor.h"

#include <DHT.h>
#include <math.h>

#include "config.h"
#include "log.h"

// RH_SENSOR_MODEL is a bare DHT token (DHT11 / DHT22 / AM2302) from
// secrets.h or the config.h default.
static DHT s_dht(RH_SENSOR_PIN, RH_SENSOR_MODEL);

bool sensorBegin() {
  s_dht.begin();
  delay(1000); // DHT needs a moment after power-up before the first read.
  LOG_I("dht: pin=GPIO%d model=%s", RH_SENSOR_PIN, RH_SENSOR_MODEL_NAME);
  return true;
}

static bool inRange(float temperatureC, float humidity) {
  if (isnan(temperatureC) || isnan(humidity)) return false;
  return temperatureC >= -50.0f && temperatureC <= 80.0f && humidity >= 0.0f &&
         humidity <= 100.0f;
}

bool sensorRead(float *temperatureC, float *humidity) {
  for (int attempt = 1; attempt <= RH_SENSOR_RETRIES; attempt++) {
    float h = s_dht.readHumidity();
    float t = s_dht.readTemperature();
    if (inRange(t, h)) {
      *temperatureC = t;
      *humidity = h;
      return true;
    }
    LOG_W("dht: invalid read attempt %d/%d (t=%d h=%d)", attempt, RH_SENSOR_RETRIES,
          (int)isnan(t), (int)isnan(h));
    if (attempt < RH_SENSOR_RETRIES) delay(RH_SENSOR_RETRY_MS);
  }
  return false;
}
