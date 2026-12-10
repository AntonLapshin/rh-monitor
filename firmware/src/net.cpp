#include "net.h"

#include <ArduinoJson.h>
#include <ESP8266HTTPClient.h>
#include <ESP8266WiFi.h>
#include <WiFiClientSecure.h>

#include <string.h>
#include <math.h>

#include "config.h"
#include "log.h"

// TLS v1 decision: setInsecure() deliberately does not validate the
// Cloudflare certificate chain. ESP8266 RAM is tight and Cloudflare rotates
// certificates, so pinning a leaf is fragile. This is the same trust level as
// the old LAN HTTP prototype, but a network attacker could impersonate the API
// and read the bearer token. Future work: bundle the ISRG/Cloudflare root and
// use setTrustAnchors()/setCACert(), or move to an ESP32. Do not remove this
// note without doing that work.
void netBegin() {
  WiFi.mode(WIFI_STA);
  WiFi.persistent(false);
  WiFi.setAutoReconnect(true);
  WiFi.setSleep(false);
  String hostname = String("rh-") + RH_DEVICE_ID;
  WiFi.setHostname(hostname.c_str());

  if (strlen(RH_WIFI_SSID) == 0 || strlen(RH_DEVICE_TOKEN) == 0) {
    LOG_E("missing secrets.h values; run make secrets DEVICE=<id> and reflash");
  }
}

static String serverHost() {
  String url(RH_API_URL);
  int scheme = url.indexOf("://");
  if (scheme >= 0) url = url.substring(scheme + 3);
  int slash = url.indexOf('/');
  if (slash >= 0) url = url.substring(0, slash);
  int colon = url.indexOf(':');
  if (colon >= 0) url = url.substring(0, colon);
  return url;
}

bool netEnsureWifi(uint32_t timeoutMs) {
  if (WiFi.status() == WL_CONNECTED) return true;

  LOG_I("wifi: connecting to \"%s\"", RH_WIFI_SSID);
  WiFi.begin(RH_WIFI_SSID, RH_WIFI_PASS);
  uint32_t started = millis();
  while (WiFi.status() != WL_CONNECTED && (millis() - started) < timeoutMs) {
    delay(250);
    yield();
  }
  if (WiFi.status() != WL_CONNECTED) {
    LOG_W("wifi: timeout after %lums", (unsigned long)timeoutMs);
    return false;
  }
  LOG_I("wifi: ok ip=%s rssi=%d host=%s", WiFi.localIP().toString().c_str(), WiFi.RSSI(),
        serverHost().c_str());
  return true;
}

int netRssi() { return WiFi.RSSI(); }

template <typename Client>
static int postJson(Client &client, const String &url, const String &payload, String &response) {
  HTTPClient http;
  http.setConnectTimeout(5000);
  http.setTimeout(RH_HTTP_TIMEOUT_MS);
  http.setReuse(false);

  if (!http.begin(client, url)) {
    LOG_E("http: begin failed for %s", serverHost().c_str());
    return -1;
  }
  http.addHeader("Content-Type", "application/json");
  http.addHeader("Authorization", String("Bearer ") + RH_DEVICE_TOKEN);

  int code = http.POST(payload);
  if (code > 0) {
    response = http.getString();
    if (response.length() > 512) response.remove(512);
  }
  http.end();
  return code;
}

int netPostReading(const Reading &reading, int rssi, String &response) {
  response = "";

  JsonDocument doc;
  doc["reading_id"] = reading.reading_id;
  doc["temperature_c"] = roundf(reading.temperature_c * 100.0f) / 100.0f;
  doc["humidity"] = roundf(reading.humidity * 100.0f) / 100.0f;
  doc["sensor"] = RH_SENSOR_MODEL_NAME;
  doc["interval_s"] = RH_INTERVAL_SECONDS;
  doc["rssi"] = rssi;
  doc["fw"] = RH_FW_VERSION;

  String payload;
  payload.reserve(256);
  serializeJson(doc, payload);

  const String url = String(RH_API_URL) + "/api/v1/readings";
  int code;

  if (url.startsWith("https://")) {
    WiFiClientSecure client;
    client.setInsecure(); // see the TLS note above
    (void)client.setBufferSizes(1024, 1024);
    code = postJson(client, url, payload, response);
    if (code <= 0) {
      char err[96] = {0};
      client.lastError(err, sizeof(err));
      LOG_W("http: POST failed code=%d tls=\"%s\" heap=%u", code, err,
            (unsigned)ESP.getFreeHeap());
    }
  } else {
    // Local development only (RH_API_URL=http://...). No TLS, no secrets in
    // transit; never use a plain-http URL for a production device.
    WiFiClient client;
    code = postJson(client, url, payload, response);
    if (code <= 0) {
      LOG_W("http: POST failed code=%d heap=%u", code, (unsigned)ESP.getFreeHeap());
    }
  }
  return code;
}
