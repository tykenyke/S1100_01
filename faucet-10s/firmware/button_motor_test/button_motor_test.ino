// A.I MakeWare: button block on A2, servo on A5, battery block on P1.
#include <Arduino.h>
#include <Servo.h>

const byte BUTTON_PIN = A2;
const byte BUTTON_PRESSED = LOW;
const byte SERVO_PIN = A5;
// The MakeWare servo example uses 17 and 93 for nominal 0 and 90 degrees.
const byte CLOSED_ANGLE = 17;
const byte OPEN_ANGLE = 93;
const unsigned long OPEN_MS = 650;
const unsigned long DEBOUNCE_MS = 30;

Servo faucetServo;
byte lastReading;
byte stableReading;
unsigned long readingChangedAt;
unsigned long openedAt;
bool servoOpen = false;

void setup() {
  pinMode(BUTTON_PIN, INPUT_PULLUP);
  lastReading = stableReading = digitalRead(BUTTON_PIN);
  faucetServo.write(CLOSED_ANGLE);
  faucetServo.attach(SERVO_PIN);
  Serial.begin(9600);
  Serial.println(F("BUTTON TEST READY"));
}

void loop() {
  const unsigned long now = millis();
  if (servoOpen && now - openedAt >= OPEN_MS) {
    faucetServo.write(CLOSED_ANGLE);
    servoOpen = false;
    Serial.println(F("SERVO CLOSED"));
  }

  const byte reading = digitalRead(BUTTON_PIN);
  if (reading != lastReading) {
    lastReading = reading;
    readingChangedAt = now;
  }
  if (reading == stableReading || now - readingChangedAt < DEBOUNCE_MS) return;

  stableReading = reading;
  if (stableReading == BUTTON_PRESSED && !servoOpen) {
    faucetServo.write(OPEN_ANGLE);
    openedAt = now;
    servoOpen = true;
    Serial.println(F("SERVO OPEN"));
  }
}
