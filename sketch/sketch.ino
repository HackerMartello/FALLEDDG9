/*
  EDD 2026 - 2027
  Team #9 — KOSHAN Automated Guitar Strummer
  Members: Ethan Wellner, Kiersten Cygal, Joshua Reyes

  Description:
  Controls a dual-servo guitar strumming mechanism over Bluetooth Low Energy (BLE).
  Includes non-blocking BLE polling, relaxed connection intervals to reduce timer
  contention with Servo.h, and uninterrupted autonomous playback if BLE disconnects.
*/

#include <ArduinoBLE.h>
#include <Servo.h>

// ============================================================================
// BLE GATT SERVICE & CHARACTERISTIC CONFIGURATION
// ============================================================================

const char* BLE_DEVICE_NAME   = "KOSHAN";
const char* SERVICE_UUID      = "19B10000-E8F2-537E-4F6C-D104768A1214";
const char* COMMAND_CHAR_UUID = "19B10001-E8F2-537E-4F6C-D104768A1214";

BLEService guitarService(SERVICE_UUID);
BLEStringCharacteristic commandChar(COMMAND_CHAR_UUID, BLERead | BLEWrite, 256);

// Connection interval units are 1.25 ms (0x0018 = 30 ms, 0x0030 = 60 ms)
const uint16_t BLE_MIN_CONN_INTERVAL = 0x0018;
const uint16_t BLE_MAX_CONN_INTERVAL = 0x0030;

// BLE Connection State Flag
bool wasConnected = false;

// ============================================================================
// HARDWARE PINS, LIMITS & SERVO CALIBRATION
// ============================================================================

const int MICRO_PIN = 10; // Pick angle servo pin
const int MAIN_PIN  = 9;  // Main strumming arm servo pin

const int MIN_BPM = 20;
const int MAX_BPM = 200;  // Safety limit: disallow strumming above 200 BPM

// Servo Pulse Calibration Range (Microseconds)
const int SERVO_MIN_US = 540;
const int SERVO_MAX_US = 2560;

// Servo Target Positions (Microseconds)
const int MAIN_TOP         = map(10,  0, 180, SERVO_MIN_US, SERVO_MAX_US); // 10 deg: top of stroke
const int MAIN_BOTTOM      = map(130, 0, 180, SERVO_MIN_US, SERVO_MAX_US); // 130 deg: bottom of stroke
const int MAIN_TOP_AVOID   = map(40,  0, 180, SERVO_MIN_US, SERVO_MAX_US); // 40 deg: elevated up-stroke
const int PICK_DOWN_STRUM  = map(140, 0, 180, SERVO_MIN_US, SERVO_MAX_US); // 140 deg: engage strings downward
const int PICK_UP_STRUM    = map(100, 0, 180, SERVO_MIN_US, SERVO_MAX_US); // 100 deg: engage strings upward
const int PICK_AVOID_SOUND = map(160, 0, 180, SERVO_MIN_US, SERVO_MAX_US); // 160 deg: clear strings silently

// Mechanical Movement Estimates (Milliseconds)
const unsigned long PICK_TIME  = 200;
const unsigned long STRUM_TIME = 400;

// ============================================================================
// OPERATING MODES & SHEET DATA STRUCTURES
// ============================================================================

enum OperatingMode {
  MODE_IDLE,
  MODE_STANDARD,
  MODE_SHEET,
  MODE_DEBUG
};

OperatingMode currentMode = MODE_IDLE;

const int MAX_SECTIONS = 10;

struct SongSection {
  int           bpm;
  bool          enableUpstrum;
  int           beatsCount;      // Number of full beats in this section
  unsigned long pauseDurationMs; // Optional rest before transitioning to next section
};

// ============================================================================
// CLASS: GuitarServo
// Low-level wrapper around Arduino Servo with safe attach guarding and mapping.
// ============================================================================

class GuitarServo {
private:
  Servo motor;
  int   pin;

public:
  explicit GuitarServo(int servoPin) : pin(servoPin) {}

  // Attach servo only if not already attached to prevent timer glitches
  void begin() {
    if (!motor.attached()) {
      motor.attach(pin, SERVO_MIN_US, SERVO_MAX_US);
    }
  }

  // Move directly to a calibrated pulse width in microseconds
  void moveTo(int positionUs) {
    motor.writeMicroseconds(positionUs);
  }

  // Move to a clamped angle (0 to 180 degrees)
  void moveToAngle(int angle) {
    angle = constrain(angle, 0, 180);
    int pulse = map(angle, 0, 180, SERVO_MIN_US, SERVO_MAX_US);
    motor.writeMicroseconds(pulse);
  }
};

// ============================================================================
// CLASS: GuitarStrummer
// Non-blocking state machine coordinating the main arm and pick angle servos.
// ============================================================================

class GuitarStrummer {
private:
  GuitarServo   mainServo;
  GuitarServo   microServo;
  unsigned long lastTime = 0;

  // Active strumming parameters
  int           bpm         = 60;
  bool          playUpstrum = false;
  bool          avoidNextUp = false;
  unsigned long halfBeat    = 60000UL / 60 / 2;

  // Sheet Mode playlist state
  SongSection playlist[MAX_SECTIONS];
  int         totalSections       = 0;
  int         currentSectionIndex = 0;
  int         beatsCompleted      = 0;

  enum State {
    IDLE,
    STARTUP,
    HOMING,
    LOWER_PICK,
    MOVE_DOWN,
    WAIT_DOWN,
    PREPARE_UP,
    MOVE_UP,
    WAIT_UP,
    SECTION_PAUSE
  };

  State state = IDLE;

  // Helper to safely calculate (halfBeat - PICK_TIME) without unsigned underflow
  unsigned long getPickPrepThreshold() const {
    return (halfBeat > PICK_TIME) ? (halfBeat - PICK_TIME) : 0;
  }

public:
  GuitarStrummer(int mainPin, int microPin)
      : mainServo(mainPin), microServo(microPin) {}

  // Initialize hardware safely on boot (keep pick clear of strings)
  void initHardware() {
    microServo.begin();
    microServo.moveTo(PICK_AVOID_SOUND);
    delay(300);
    mainServo.moveTo(MAIN_TOP);
    state = IDLE;
  }

  // Begin continuous strumming at a fixed BPM
  void startStandard(int newBpm, bool enableUpstrum) {
    if (newBpm >= MIN_BPM && newBpm <= MAX_BPM) {
      bpm = newBpm;
      halfBeat = 60000UL / static_cast<unsigned long>(bpm) / 2;
    }
    playUpstrum = enableUpstrum;
    avoidNextUp = false;
    microServo.moveTo(PICK_AVOID_SOUND);
    lastTime = millis();
    state = STARTUP;
  }

  // Load and start a multi-section song sequence
  void startSheet(const SongSection sections[], int count) {
    if (count <= 0) {
      return;
    }

    totalSections = min(count, MAX_SECTIONS);
    for (int i = 0; i < totalSections; i++) {
      playlist[i] = sections[i];
    }

    currentSectionIndex = 0;
    beatsCompleted = 0;

    bpm = playlist[0].bpm;
    playUpstrum = playlist[0].enableUpstrum;
    avoidNextUp = false;
    halfBeat = 60000UL / static_cast<unsigned long>(bpm) / 2;

    microServo.moveTo(PICK_AVOID_SOUND);
    lastTime = millis();
    state = STARTUP;
  }

  // Attach both servos for manual angle testing
  void enterDebug() {
    state = IDLE;
    microServo.begin();
    mainServo.begin();
  }

  void setMainAngle(int angle) { mainServo.moveToAngle(angle); }
  void setPickAngle(int angle) { microServo.moveToAngle(angle); }

  // Immediately clear the pick and halt strumming
  void stop() {
    avoidNextUp = false;
    microServo.moveTo(PICK_AVOID_SOUND);
    state = IDLE;
  }

  // Convenience motion primitives
  void lowerPick()    { microServo.moveTo(PICK_DOWN_STRUM); }
  void avoidPick()    { microServo.moveTo(PICK_AVOID_SOUND); }
  void upPick()       { microServo.moveTo(PICK_UP_STRUM); }
  void downStrum()    { mainServo.moveTo(MAIN_BOTTOM); }
  void upStrum()      { mainServo.moveTo(MAIN_TOP); }
  void avoidUpStrum() { mainServo.moveTo(MAIN_TOP_AVOID); }

  // Advance the non-blocking strumming state machine
  void update() {
    if (state == IDLE) {
      return;
    }

    unsigned long currentTime = millis();
    unsigned long elapsed = currentTime - lastTime;

    switch (state) {
      case STARTUP:
        if (elapsed >= 500) {
          mainServo.begin();
          mainServo.moveTo(MAIN_BOTTOM);
          lastTime = currentTime;
          state = HOMING;
        }
        break;

      case HOMING:
        if (elapsed >= 1000) {
          lowerPick();
          lastTime = currentTime;
          state = LOWER_PICK;
        }
        break;

      case LOWER_PICK:
        if (elapsed >= PICK_TIME) {
          downStrum();
          lastTime = currentTime;
          state = MOVE_DOWN;
        }
        break;

      case MOVE_DOWN:
        if (elapsed >= STRUM_TIME) {
          state = WAIT_DOWN;
        }
        break;

      case WAIT_DOWN:
        if (elapsed >= getPickPrepThreshold()) {
          if (playUpstrum) {
            avoidNextUp = false;
            upPick();
          } else {
            avoidNextUp = true;
            avoidPick();
          }
          state = PREPARE_UP;
        }
        break;

      case PREPARE_UP:
        if (elapsed >= halfBeat) {
          if (avoidNextUp) {
            avoidUpStrum();
            avoidNextUp = false;
          } else {
            upStrum();
          }
          lastTime = currentTime;
          state = MOVE_UP;
        }
        break;

      case MOVE_UP:
        if (elapsed >= STRUM_TIME) {
          state = WAIT_UP;
        }
        break;

      case WAIT_UP:
        if (elapsed >= getPickPrepThreshold()) {
          // Completed a full beat cycle (Down + Up)
          beatsCompleted++;

          if (currentMode == MODE_SHEET) {
            if (beatsCompleted >= playlist[currentSectionIndex].beatsCount) {
              beatsCompleted = 0;

              if (currentSectionIndex + 1 >= totalSections) {
                // Song finished
                stop();
                currentMode = MODE_IDLE;
                break;
              } else if (playlist[currentSectionIndex].pauseDurationMs > 0) {
                avoidNextUp = false;
                avoidPick();
                lastTime = currentTime;
                state = SECTION_PAUSE;
                break;
              } else {
                // Transition directly to the next section
                currentSectionIndex++;
                bpm = playlist[currentSectionIndex].bpm;
                playUpstrum = playlist[currentSectionIndex].enableUpstrum;
                halfBeat = 60000UL / static_cast<unsigned long>(bpm) / 2;
              }
            }
          }

          lowerPick();
          lastTime = currentTime;
          state = LOWER_PICK;
        }
        break;

      case SECTION_PAUSE:
        if (elapsed >= playlist[currentSectionIndex].pauseDurationMs) {
          currentSectionIndex++;
          bpm = playlist[currentSectionIndex].bpm;
          playUpstrum = playlist[currentSectionIndex].enableUpstrum;
          halfBeat = 60000UL / static_cast<unsigned long>(bpm) / 2;
          lowerPick();
          lastTime = currentTime;
          state = LOWER_PICK;
        }
        break;

      default:
        break;
    }
  }
};

// Instantiate the global strummer controller
GuitarStrummer guitar(MAIN_PIN, MICRO_PIN);

// ============================================================================
// BLE COMMAND PARSER
// Protocol commands written to commandChar:
//   - "STD,<BPM>,<UPSTRUM>"                    (e.g., "STD,90,1")
//   - "SHEET,<BPM>:<UP>:<BEATS>[:<PAUSE>]|..." (e.g., "SHEET,120:1:4:500|90:0:4:0")
//   - "DBG"                                    (Enter debug angle control mode)
//   - "MAIN,<ANGLE>"                           (0..130 deg in debug mode)
//   - "PICK,<ANGLE>"                           (0..180 deg in debug mode)
//   - "STOP"                                   (Halt playback and return to idle)
// ============================================================================

void parseBleCommand(String cmd) {
  cmd.trim();
  cmd.toUpperCase();

  Serial.print("BLE CMD: ");
  Serial.println(cmd);

  if (cmd.startsWith("STD,")) {
    int firstComma  = cmd.indexOf(',');
    int secondComma = cmd.indexOf(',', firstComma + 1);

    if (secondComma != -1) {
      int parsedBpm   = cmd.substring(firstComma + 1, secondComma).toInt();
      int upstrumFlag = cmd.substring(secondComma + 1).toInt();

      if (parsedBpm >= MIN_BPM && parsedBpm <= MAX_BPM) {
        currentMode = MODE_STANDARD;
        guitar.startStandard(parsedBpm, upstrumFlag == 1);
        commandChar.writeValue("OK:STD");
      } else {
        commandChar.writeValue("ERR:BPM_RANGE");
      }
    } else {
      commandChar.writeValue("ERR:STD_FORMAT");
    }
  } else if (cmd.startsWith("SHEET,")) {
    String      payload = cmd.substring(6);
    SongSection tempSections[MAX_SECTIONS];
    int         sectionCount = 0;
    int         parseIndex   = 0;

    while (parseIndex < static_cast<int>(payload.length()) && sectionCount < MAX_SECTIONS) {
      int    pipeIndex = payload.indexOf('|', parseIndex);
      String sectionStr;

      if (pipeIndex == -1) {
        sectionStr = payload.substring(parseIndex);
        parseIndex = payload.length();
      } else {
        sectionStr = payload.substring(parseIndex, pipeIndex);
        parseIndex = pipeIndex + 1;
      }

      int c1 = sectionStr.indexOf(':');
      int c2 = sectionStr.indexOf(':', c1 + 1);
      int c3 = sectionStr.indexOf(':', c2 + 1);

      if (c1 != -1 && c2 != -1) {
        int  b        = sectionStr.substring(0, c1).toInt();
        int  u        = sectionStr.substring(c1 + 1, c2).toInt();
        int  beatsEnd = (c3 == -1) ? sectionStr.length() : c3;
        int  beats    = sectionStr.substring(c2 + 1, beatsEnd).toInt();
        long pauseMs  = (c3 == -1) ? 0 : sectionStr.substring(c3 + 1).toInt();

        if (b >= MIN_BPM && b <= MAX_BPM && beats > 0 && pauseMs >= 0) {
          tempSections[sectionCount].bpm             = b;
          tempSections[sectionCount].enableUpstrum   = (u == 1);
          tempSections[sectionCount].beatsCount      = beats;
          tempSections[sectionCount].pauseDurationMs = static_cast<unsigned long>(pauseMs);
          sectionCount++;
        }
      }
    }

    if (sectionCount > 0) {
      currentMode = MODE_SHEET;
      guitar.startSheet(tempSections, sectionCount);
      commandChar.writeValue("OK:SHEET");
    } else {
      commandChar.writeValue("ERR:SHEET_PARSE");
    }
  } else if (cmd == "DBG") {
    guitar.enterDebug();
    currentMode = MODE_DEBUG;
    commandChar.writeValue("OK:DBG_MODE");
  } else if (cmd.startsWith("MAIN,")) {
    if (currentMode == MODE_DEBUG) {
      int angle = cmd.substring(5).toInt();
      if (angle >= 0 && angle <= 130) {
        guitar.setMainAngle(angle);
        commandChar.writeValue("OK:MAIN_" + String(angle));
      } else {
        commandChar.writeValue("ERR:ANGLE_RANGE");
      }
    } else {
      commandChar.writeValue("ERR:NOT_IN_DBG");
    }
  } else if (cmd.startsWith("PICK,")) {
    if (currentMode == MODE_DEBUG) {
      int angle = cmd.substring(5).toInt();
      if (angle >= 0 && angle <= 180) {
        guitar.setPickAngle(angle);
        commandChar.writeValue("OK:PICK_" + String(angle));
      } else {
        commandChar.writeValue("ERR:ANGLE_RANGE");
      }
    } else {
      commandChar.writeValue("ERR:NOT_IN_DBG");
    }
  } else if (cmd == "STOP") {
    guitar.stop();
    currentMode = MODE_IDLE;
    commandChar.writeValue("OK:STOPPED");
  } else {
    commandChar.writeValue("ERR:UNKNOWN_CMD");
  }
}

// ============================================================================
// BLE INITIALIZATION
// ============================================================================

const char* getCurrentStatusString() {
  switch (currentMode) {
    case MODE_STANDARD: return "RUN:STD";
    case MODE_SHEET:    return "RUN:SHEET";
    case MODE_DEBUG:    return "RUN:DBG";
    default:            return "IDLE";
  }
}

bool initBLE() {
  if (!BLE.begin()) {
    return false;
  }

  BLE.setLocalName(BLE_DEVICE_NAME);
  BLE.setDeviceName(BLE_DEVICE_NAME);
  BLE.setAdvertisedService(guitarService);

  // Relax connection interval so BLE radio events do not contend with Servo timers
  BLE.setConnectionInterval(BLE_MIN_CONN_INTERVAL, BLE_MAX_CONN_INTERVAL);

  guitarService.addCharacteristic(commandChar);
  BLE.addService(guitarService);
  commandChar.writeValue(getCurrentStatusString());

  return BLE.advertise();
}

// ============================================================================
// ARDUINO LIFECYCLE: setup() & loop()
// ============================================================================

void setup() {
  // Non-blocking Serial init so the board boots normally without a USB host
  Serial.begin(115200);
  pinMode(LED_BUILTIN, OUTPUT);
  digitalWrite(LED_BUILTIN, LOW);

  guitar.initHardware();

  if (!initBLE()) {
    Serial.println("Initial BLE.begin() failed!");
    while (true) {
      digitalWrite(LED_BUILTIN, HIGH);
      delay(150);
      digitalWrite(LED_BUILTIN, LOW);
      delay(150);
    }
  }

  Serial.println("KOSHAN booted and advertising.");
}

void loop() {
  // 1. Always advance active strumming first, even if BLE drops
  OperatingMode modeBeforeUpdate = currentMode;
  if (currentMode == MODE_STANDARD || currentMode == MODE_SHEET) {
    guitar.update();
  }

  // Update characteristic status if a song finishes naturally while a central is connected
  BLE.poll();
  BLEDevice central = BLE.central();

  if (modeBeforeUpdate != MODE_IDLE && currentMode == MODE_IDLE &&
      central && central.connected()) {
    commandChar.writeValue("IDLE");
    Serial.println("Playback finished naturally. Returned to IDLE.");
  }

  // 2. Service incoming BLE commands when connected
  if (central && central.connected()) {
    if (!wasConnected) {
      wasConnected = true;
      digitalWrite(LED_BUILTIN, HIGH);
      Serial.print("BLE connected: ");
      Serial.println(central.address());
    }

    if (commandChar.written()) {
      parseBleCommand(commandChar.value());
    }
  } else if (wasConnected) {
    wasConnected = false;
    digitalWrite(LED_BUILTIN, LOW);

    if (currentMode == MODE_STANDARD || currentMode == MODE_SHEET) {
      Serial.println("BLE disconnected. Continuing active playback.");
    } else {
      Serial.println("BLE disconnected.");
    }
  }
}