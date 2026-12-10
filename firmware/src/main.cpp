#include <Arduino.h>
#include <ArduinoJson.h>
#include <osapi.h>

#include "config.h"
#include "log.h"
#include "net.h"
#include "reading.h"
#include "sensor.h"

// Single-threaded scheduler: read the DHT on the interval, POST the reading,
// and retry the current reading with exponential backoff. No FreeRTOS tasks
// are needed on this board.
static uint32_t s_bootTag = 1;
static uint32_t s_counter = 0;
static uint32_t s_lastSendMs = 0;
static bool s_pending = false;
static Reading s_pendingReading;
static uint8_t s_attempts = 0;
static uint32_t s_nextAttemptMs = 0;
static uint32_t s_backoffMs = RH_BACKOFF_START_MS;
static uint32_t s_suppressUntil = 0;
static bool s_lastSendOk = false;

static bool reached(uint32_t now, uint32_t target) {
  return (int32_t)(now - target) >= 0;
}

static void deepSleepFor(uint32_t seconds) {
  LOG_I("sleep: %lus", (unsigned long)seconds);
  Serial.flush();
  ESP.deepSleep((uint32_t)(seconds * 1000000UL));
  delay(100);
  LOG_E("deep sleep returned; wire D0 (GPIO16) to RST or use RH_POWER_MODE=always_on");
}

static void scheduleRetry(uint32_t now) {
  s_attempts++;
  if (s_attempts >= RH_MAX_ATTEMPTS) {
    LOG_W("tx: giving up on %s after %u attempts", s_pendingReading.reading_id,
          (unsigned)s_attempts);
    s_pending = false;
    s_lastSendOk = false;
    return;
  }
  s_nextAttemptMs = now + s_backoffMs;
  s_backoffMs = s_backoffMs * 2 > RH_BACKOFF_MAX_MS ? RH_BACKOFF_MAX_MS : s_backoffMs * 2;
}

void setup() {
  Serial.begin(115200);
  delay(100);

  s_bootTag = (uint32_t)os_random();
  if (s_bootTag == 0) s_bootTag = 1;
  s_counter = 0;
  s_attempts = 0;
  s_backoffMs = RH_BACKOFF_START_MS;

  LOG_I("rh-monitor v%s device=%s name=%s interval=%us", RH_FW_VERSION, RH_DEVICE_ID,
        RH_DEVICE_NAME, (unsigned)RH_INTERVAL_SECONDS);
  LOG_I("api=%s power=%s", RH_API_URL, RH_POWER_MODE ? "deep_sleep" : "always_on");

  sensorBegin();
  netBegin();
  netEnsureWifi(RH_WIFI_TIMEOUT_MS);

  // First reading ~5 s after boot, then the configured cadence. If WiFi setup
  // already took longer than that, send on the first loop instead of waiting
  // for a full interval (unsigned subtraction would wrap otherwise).
  uint32_t now = millis();
  if (now < RH_FIRST_READING_MS) {
    s_lastSendMs = now - (RH_INTERVAL_MS - RH_FIRST_READING_MS);
  } else {
    s_lastSendMs = now - RH_INTERVAL_MS;
  }
}

void loop() {
  uint32_t now = millis();

  if (s_suppressUntil != 0) {
    if (!reached(now, s_suppressUntil)) {
      delay(50);
      return;
    }
    s_suppressUntil = 0;
  }

  // Fixed cadence: advance by whole intervals so a long WiFi/auth stall does
  // not cause a burst of catch-up posts.
  uint32_t elapsed = now - s_lastSendMs;
  if (elapsed >= RH_INTERVAL_MS) {
    s_lastSendMs += (elapsed / RH_INTERVAL_MS) * RH_INTERVAL_MS;

    float temperatureC = 0.0f;
    float humidity = 0.0f;
    if (!sensorRead(&temperatureC, &humidity)) {
      LOG_W("dht: skipping this interval");
      s_pending = false;
      s_attempts = 0;
      s_lastSendOk = false;
    } else {
      s_counter++;
      s_pending = true;
      s_attempts = 0;
      s_backoffMs = RH_BACKOFF_START_MS;
      s_nextAttemptMs = millis();
      s_pendingReading.temperature_c = temperatureC;
      s_pendingReading.humidity = humidity;
      readingSetId(s_pendingReading, RH_DEVICE_ID, s_bootTag, s_counter);
      LOG_I("dht: t=%.1fC h=%.1f%% reading=%s", temperatureC, humidity,
            s_pendingReading.reading_id);
    }
  }

  now = millis();
  if (s_pending && reached(now, s_nextAttemptMs)) {
    if (!netEnsureWifi(RH_WIFI_TIMEOUT_MS)) {
      scheduleRetry(millis());
    } else {
      String response;
      int code = netPostReading(s_pendingReading, netRssi(), response);

      if (code == 200 || code == 201) {
        long ts = 0;
        bool duplicate = false;
        JsonDocument doc;
        if (!deserializeJson(doc, response)) {
          ts = doc["ts"] | 0L;
          duplicate = doc["duplicate"] | false;
        }
        LOG_I("tx: reading=%s status=%d ts=%ld%s", s_pendingReading.reading_id, code, ts,
              duplicate ? " duplicate" : "");
        s_pending = false;
        s_attempts = 0;
        s_backoffMs = RH_BACKOFF_START_MS;
        s_lastSendOk = true;
      } else if (code == 400) {
        LOG_W("tx: 400 validation: %s", response.c_str());
        s_pending = false;
        s_lastSendOk = false;
      } else if (code == 401 || code == 403) {
        LOG_E("tx: %d auth rejected; check RH_DEVICE_TOKEN and role", code);
        s_pending = false;
        s_suppressUntil = millis() + RH_AUTH_BACKOFF_MS;
        s_lastSendOk = false;
      } else if (code == 429) {
        LOG_W("tx: 429 rate limited; backing off");
        s_pending = false;
        s_suppressUntil = millis() + RH_AUTH_BACKOFF_MS;
        s_lastSendOk = false;
      } else {
        // 5xx, timeout, TLS, DNS: retry with 5/10/20/30 s backoff.
        LOG_W("tx: status=%d attempt %u/%u", code, (unsigned)(s_attempts + 1),
              (unsigned)RH_MAX_ATTEMPTS);
        scheduleRetry(millis());
      }
    }
  }

#if RH_POWER_MODE
  if (!s_pending) {
    uint32_t sleepSeconds;
    if (s_suppressUntil != 0) {
      sleepSeconds = RH_AUTH_BACKOFF_MS / 1000UL;
    } else if (s_lastSendOk) {
      sleepSeconds = RH_INTERVAL_SECONDS;
    } else {
      sleepSeconds = RH_DEEP_SLEEP_RETRY_S;
      if (sleepSeconds > RH_INTERVAL_SECONDS) sleepSeconds = RH_INTERVAL_SECONDS;
    }
    deepSleepFor(sleepSeconds);
  }
#endif

  delay(50);
}
