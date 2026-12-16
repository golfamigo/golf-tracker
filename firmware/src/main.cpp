#include <Arduino.h>
#include "hello.h"

void setup() { Serial.begin(115200); }
void loop() {
    Serial.println(greeting());
    delay(seconds_to_ms(2));
}
