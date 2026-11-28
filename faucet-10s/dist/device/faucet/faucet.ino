/*
  School faucet tabletop model - Arduino Uno R3, SG90 servo and HC-SR04.
  D2 push button to GND. D4 TRIG, D5 ECHO, D6 blue LED, D7 red LED.
  Each LED needs a 220-330 ohm series resistor. D9 is the servo signal.
  Power the servo from an appropriate 5 V supply; join the supply and board grounds.
  Aim the sensor toward the user's hands, with fixed surfaces outside its 50 cm range.
  A nearby object opens the faucet. The shutoff delay starts when it leaves.
  Adjust the servo angles for the linkage before assembling the model.
  Web Serial: 115200 baud. Close Serial Monitor before connecting the web app.
*/
#include <Arduino.h>
#include <Servo.h>
#include <EEPROM.h>

const byte BUTTON_PIN = 2, TRIG_PIN = 4, ECHO_PIN = 5;
const byte BLUE_PIN = 6, RED_PIN = 7, SERVO_PIN = 9;
const byte CLOSED_ANGLE = 0, OPEN_ANGLE = 90;
const byte MAX_DISTANCE_CM = 50;
const unsigned long SAMPLE_MS = 65;
const unsigned long REPORT_MS = 250;
Servo handleServo;

byte delaySeconds = 10, activeSeconds = 10;
bool isOpen = false, detected = false;
unsigned long openedAt = 0, absentSince = 0, lastSample = 0, lastReport = 0;
unsigned long cycleNumber = 0;
bool previousButton = HIGH, stableButton = HIGH;
unsigned long buttonChange = 0;
char commandBuffer[48];
byte commandLength = 0;
bool discardCommand = false;

unsigned long remaining(unsigned long now) {
  const unsigned long target = (isOpen ? activeSeconds : delaySeconds) * 1000UL;
  if (!isOpen || detected) return target;
  const unsigned long elapsed = now - absentSince;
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
  Serial.print(' '); Serial.println(isOpen ? now - openedAt : 0);
  lastReport = now;
}

void openFaucet() {
  if (isOpen) return;
  openedAt = millis();
  activeSeconds = delaySeconds;
  // A manual opening without a nearby object starts its grace period now.
  absentSince = openedAt;
  isOpen = true;
  ++cycleNumber;
  handleServo.write(OPEN_ANGLE);
  digitalWrite(RED_PIN, LOW);
  digitalWrite(BLUE_PIN, HIGH);
}

void closeFaucet(bool automatic) {
  if (!isOpen) return;
  const unsigned long elapsed = millis() - openedAt;
  handleServo.write(CLOSED_ANGLE);
  digitalWrite(BLUE_PIN, LOW);
  digitalWrite(RED_PIN, HIGH);
  isOpen = false;
  // Keep the sensor reading. After manual close, the next entry reopens it.
  Serial.print(F("F10/2 C "));
  Serial.print(cycleNumber);
  Serial.print(' '); Serial.print(elapsed);
  Serial.print(' '); Serial.print(activeSeconds);
  Serial.println(automatic ? F(" auto") : F(" manual"));
}

void readButton() {
  const bool reading = digitalRead(BUTTON_PIN);
  const unsigned long now = millis();
  if (reading != previousButton) {
    previousButton = reading;
    buttonChange = now;
  }
  if (reading != stableButton && now - buttonChange >= 35) {
    stableButton = reading;
    if (stableButton == LOW && !isOpen) {
      openFaucet();
      reportState();
    }
  }
}

void sampleSensor() {
  if (millis() - lastSample < SAMPLE_MS) return;
  lastSample = millis();
  digitalWrite(TRIG_PIN, LOW);
  delayMicroseconds(2);
  digitalWrite(TRIG_PIN, HIGH);
  delayMicroseconds(10);
  digitalWrite(TRIG_PIN, LOW);
  const unsigned long echoUs = pulseIn(ECHO_PIN, HIGH, 12000UL);
  const bool found = echoUs > 0 && echoUs <= MAX_DISTANCE_CM * 58UL;
  if (found == detected) return;
  detected = found;
  if (found) openFaucet();
  else absentSince = millis();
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
  } else {
    if (parameter) return;
    if (strcmp(command, "OPEN") == 0) openFaucet();
    else if (strcmp(command, "CLOSE") == 0) closeFaucet(false);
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
  pinMode(BUTTON_PIN, INPUT_PULLUP);
  pinMode(TRIG_PIN, OUTPUT);
  digitalWrite(TRIG_PIN, LOW);
  pinMode(ECHO_PIN, INPUT);
  pinMode(BLUE_PIN, OUTPUT);
  pinMode(RED_PIN, OUTPUT);
  digitalWrite(BLUE_PIN, LOW);
  digitalWrite(RED_PIN, HIGH);
  const byte savedSeconds = EEPROM.read(2);
  if (EEPROM.read(0) == 'F' && EEPROM.read(1) == '1' && savedSeconds >= 1 && savedSeconds <= 60) {
    delaySeconds = savedSeconds;
  }
  handleServo.write(CLOSED_ANGLE);
  handleServo.attach(SERVO_PIN);
  Serial.begin(115200);
}

void loop() {
  readButton();
  readCommands();
  sampleSensor();
  if (isOpen && !detected && remaining(millis()) == 0) {
    closeFaucet(true);
    reportState();
  }
  if (millis() - lastReport >= REPORT_MS) reportState();
}
