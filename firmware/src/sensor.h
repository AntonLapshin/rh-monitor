#pragma once

// DHT11/DHT22 read with retries and range validation.
bool sensorBegin();
bool sensorRead(float *temperatureC, float *humidity);
