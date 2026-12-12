/*
  D.LAB Physical AI kit / A.I MakeWare, select Arduino Uno in the IDE.
  A5: kit positional servo. A0: blue LED. P1: kit battery block.
  A4: PROBO analog ultrasonic block via its keyed 3-pin cable.
  Calibrate at about 15 cm before automatic operation. SENSOR reads the ADC,
  CAL HIGH|LOW <ADC> stores the distance boundary and direction in EEPROM.
  USB-C COM: web protocol F10/2 at 115200 baud.
*/
#include <Arduino.h>
#include <EEPROM.h>
#include <Servo.h>

const byte ULTRASONIC_PIN = A4;
const byte BLUE_PIN = A0;
const byte SERVO_PIN = A5;
// The MakeWare servo example uses 17 and 93 for nominal 0 and 90 degrees.
const byte CLOSED_ANGLE = 17, OPEN_ANGLE = 93;
const unsigned long SAMPLE_MS = 65;
const unsigned long REPORT_MS = 250;
const unsigned long DETECTION_CONFIRM_MS = 130;
const unsigned long COUNTDOWN_PREVIEW_MS = 260;
const unsigned long ABSENCE_CONFIRM_MS = 1500;
const unsigned long SATURATION_GRACE_MS = 6000;
const int ADC_MAX = 1023;
const int EXIT_MARGIN_ADC = 12;
const int SATURATED_ADC = 997;
const int CALIBRATION_TAG = 3;
const int CALIBRATION_ADC = 4;
const int CALIBRATION_DIRECTION = 6;
Servo faucetServo;
int sensorReading = 0, detectionThreshold = 0;
bool sensorCalibrated = false, nearIsHigher = false;

byte delaySeconds = 10, activeSeconds = 10;
bool isOpen = false, detected = false;
bool sensorTransitionPending = false;
unsigned long sensorTransitionSince = 0, lastNearSample = 0;
unsigned long openedAt = 0, absentSince = 0, lastSample = 0, lastReport = 0;
unsigned long cycleNumber = 0;
char commandBuffer[48];
byte commandLength = 0;
bool discardCommand = false;

bool countdownPending(unsigned long now) {
  return isOpen && detected && sensorTransitionPending &&
      now - sensorTransitionSince >= COUNTDOWN_PREVIEW_MS;
}

unsigned long remaining(unsigned long now) {
  const unsigned long target = (isOpen ? activeSeconds : delaySeconds) * 1000UL;
  if (!isOpen || (detected && !countdownPending(now))) return target;
  const unsigned long elapsed = now - (detected ? sensorTransitionSince : absentSince);
  return elapsed >= target ? 0 : target - elapsed;
}

void reportState(unsigned int requestId = 0) {
  const unsigned long now = millis();
  Serial.print(F("F10/2 S "));
  Serial.print(requestId);
  Serial.print(' '); Serial.print(isOpen ? 1 : 0);
  Serial.print(' '); Serial.print(detected ? 1 : 0);
  Serial.print(' '); Serial.print(delaySeconds);
  Serial.print(' '); Serial.print(isOpen ? activeSeconds : delaySeconds);
  Serial.print(' '); Serial.print(remaining(now));
  Serial.print(' '); Serial.print(isOpen ? now - openedAt : 0);
  Serial.print(' '); Serial.println(countdownPending(now) ? 1 : 0);
  lastReport = now;
}

void openFaucet() {
  if (isOpen) return;
  const unsigned long now = millis();
  activeSeconds = delaySeconds;
  openedAt = absentSince = now;
  isOpen = true;
  ++cycleNumber;
  faucetServo.write(OPEN_ANGLE);
  digitalWrite(BLUE_PIN, HIGH);
}

void closeFaucet(bool automatic) {
  if (!isOpen) return;
  const unsigned long elapsed = millis() - openedAt;
  isOpen = false;
  faucetServo.write(CLOSED_ANGLE);
  digitalWrite(BLUE_PIN, LOW);
  Serial.print(F("F10/2 C "));
  Serial.print(cycleNumber);
  Serial.print(' '); Serial.print(elapsed);
  Serial.print(' '); Serial.print(activeSeconds);
  Serial.println(automatic ? F(" auto") : F(" manual"));
}

int readSensorMedian() {
  int readings[5];
  for (byte i = 0; i < 5; ++i) {
    const int value = analogRead(ULTRASONIC_PIN);
    byte position = i;
    while (position && readings[position - 1] > value) {
      readings[position] = readings[position - 1];
      --position;
    }
    readings[position] = value;
  }
  return readings[2];
}

void sampleSensor() {
  const unsigned long now = millis();
  if (now - lastSample < SAMPLE_MS) return;
  lastSample = now;
  sensorReading = readSensorMedian();
  // Once detected, allow a small variation around the calibrated boundary.
  const int threshold = detected
      ? constrain(detectionThreshold + (nearIsHigher ? -EXIT_MARGIN_ADC : EXIT_MARGIN_ADC), 1, ADC_MAX - 1)
      : detectionThreshold;
  const bool found = sensorCalibrated && (nearIsHigher
      ? sensorReading >= threshold
      : sensorReading <= threshold);
  if (found) lastNearSample = now;
  // This low-going sensor can briefly rail high even with a hand in place.
  // Only hold an existing detection and bound the hold from the last near sample.
  if (detected && !nearIsHigher && threshold < SATURATED_ADC &&
      sensorReading >= SATURATED_ADC && now - lastNearSample < SATURATION_GRACE_MS) {
    sensorTransitionPending = false;
    return;
  }
  if (found == detected) {
    sensorTransitionPending = false;
    return;
  }
  if (!sensorTransitionPending) {
    sensorTransitionPending = true;
    sensorTransitionSince = now;
    return;
  }
  if (now - sensorTransitionSince < (found ? DETECTION_CONFIRM_MS : ABSENCE_CONFIRM_MS)) return;

  sensorTransitionPending = false;
  detected = found;
  if (found) openFaucet();
  else absentSince = sensorTransitionSince;  // Count from the first absent sample, including confirmation.
  reportState();
}

bool parseNumber(const char *text, unsigned long maximum, unsigned long &value) {
  if (!text || !*text) return false;
  value = 0;
  while (*text) {
    if (*text < '0' || *text > '9') return false;
    value = value * 10 + (*text++ - '0');
    if (value > maximum) return false;
  }
  return value > 0;
}

void processCommand() {
  char *cursor;
  char *prefix = strtok_r(commandBuffer, " ", &cursor);
  char *idText = strtok_r(NULL, " ", &cursor);
  char *command = strtok_r(NULL, " ", &cursor);
  char *parameter = strtok_r(NULL, " ", &cursor);
  unsigned long id;
  if (!prefix || strcmp(prefix, "F10/2") || !parseNumber(idText, 60000, id) || !command) return;
  if (strcmp(command, "SET") == 0) {
    unsigned long seconds;
    if (!parseNumber(parameter, 60, seconds) || strtok_r(NULL, " ", &cursor)) return;
    delaySeconds = (byte)seconds;
    EEPROM.update(2, delaySeconds);
    EEPROM.update(0, 'F');
    EEPROM.update(1, '1');
  } else if (strcmp(command, "CAL") == 0) {
    unsigned long threshold;
    if (!parameter || (strcmp(parameter, "HIGH") && strcmp(parameter, "LOW")) ||
        !parseNumber(strtok_r(NULL, " ", &cursor), ADC_MAX - 1, threshold) ||
        strtok_r(NULL, " ", &cursor)) return;
    nearIsHigher = strcmp(parameter, "HIGH") == 0;
    detectionThreshold = (int)threshold;
    sensorTransitionPending = false;
    EEPROM.update(CALIBRATION_TAG, 0);
    EEPROM.put(CALIBRATION_ADC, detectionThreshold);
    EEPROM.update(CALIBRATION_DIRECTION, nearIsHigher ? 1 : 0);
    EEPROM.update(CALIBRATION_TAG, 'U');
    sensorCalibrated = true;
  } else {
    if (parameter) return;
    if (strcmp(command, "OPEN") == 0) openFaucet();
    else if (strcmp(command, "CLOSE") == 0) closeFaucet(false);
    else if (strcmp(command, "SENSOR") == 0) {
      Serial.print(F("F10/2 R "));
      Serial.print(id);
      Serial.print(' '); Serial.print(sensorReading);
      Serial.print(' '); Serial.print(sensorCalibrated ? 1 : 0);
      Serial.print(' '); Serial.print(detectionThreshold);
      Serial.print(' '); Serial.println(nearIsHigher ? 1 : 0);
    }
    else if (strcmp(command, "HELLO") != 0) return;
  }
  reportState((unsigned int)id);
}

void readCommands() {
  while (Serial.available()) {
    const char incoming = (char)Serial.read();
    if (incoming == '\n') {
      if (!discardCommand && commandLength) {
        commandBuffer[commandLength] = '\0';
        processCommand();
      }
      commandLength = 0;
      discardCommand = false;
    } else if (incoming != '\r' && !discardCommand) {
      if (commandLength < sizeof(commandBuffer) - 1 && incoming >= ' ' && incoming <= '~') {
        commandBuffer[commandLength++] = incoming;
      } else discardCommand = true;
    }
  }
}

void setup() {
  pinMode(ULTRASONIC_PIN, INPUT);
  pinMode(BLUE_PIN, OUTPUT);
  digitalWrite(BLUE_PIN, LOW);
  faucetServo.write(CLOSED_ANGLE);
  faucetServo.attach(SERVO_PIN);
  const byte savedSeconds = EEPROM.read(2);
  if (EEPROM.read(0) == 'F' && EEPROM.read(1) == '1' && savedSeconds >= 1 && savedSeconds <= 60) {
    delaySeconds = savedSeconds;
  }
  const byte savedDirection = EEPROM.read(CALIBRATION_DIRECTION);
  if (EEPROM.read(CALIBRATION_TAG) == 'U' && savedDirection <= 1) {
    EEPROM.get(CALIBRATION_ADC, detectionThreshold);
    nearIsHigher = savedDirection == 1;
    sensorCalibrated = detectionThreshold > 0 && detectionThreshold < ADC_MAX;
  }
  Serial.begin(115200);
}

void loop() {
  readCommands();
  sampleSensor();
  if (isOpen && !detected && !sensorTransitionPending && remaining(millis()) == 0) {
    closeFaucet(true);
    reportState();
  }
  if (millis() - lastReport >= REPORT_MS) reportState();
}
