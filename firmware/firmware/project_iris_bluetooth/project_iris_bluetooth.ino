/*
  PROJECT IRIS - smart-glasses main controller
  Target: ESP32 DevKitC V4 (WROOM-32) / ESP32 Arduino core 3.x
  Build:  compiles with ESP32 Arduino core 3.0.7 (Boards Manager: esp32 by Espressif
          Systems, version 3.0.7), board "ESP32 Dev Module", default partition scheme
          Classic Bluetooth makes the sketch bigger: set Tools > Partition Scheme to "Huge APP".
          The single-button / single-motor revision (20 Dec 2026) was checked on a PC with stub
          libraries, not with the ESP32 core, and has not been run on hardware.
          The spoken-messages revision (20 Dec 2026) has NOT been compiled or run at all: build it
          once and watch the Serial Monitor for errors before you rely on it.

  FILES: this sketch needs voice_clips.h in the SAME folder as project_iris.ino
         (folder name = sketch name). Make it with:  python3 make_voice_clips.py

  This board does:   obstacle sensing + haptics, fall / shout / SOS detection,
                     GPS, SPOKEN MESSAGES + alarm tones (bone-conduction speaker),
                     and a Bluetooth Classic serial (SPP) link to the Iris phone app.
  This board does NOT: stream video or talk to the internet.
    - Video : runs on the separate ESP32-CAM (its own firmware). GPIO4 below
              is only a "start streaming" signal for it.
    - Internet (Telegram / SMS / contacts): done by the phone app, which
              receives alerts + GPS over Bluetooth.

  GPIO mapping:
    GPIO18  Haptic motor    -> 1 k -> NPN base (coin motor on 3V3, flyback diode)
                               mounted on the wearer's left, away from the MPU6050
    GPIO4   Camera enable   -> ESP32-CAM GPIO13 (3.3 V logic, common GND)
    GPIO27  Push button     (to GND, internal pull-up)
                               one press = cancel, two quick presses = SOS
    GPIO25  HC-SR04 TRIG
    GPIO26  HC-SR04 ECHO    (through a 1 k / 2 k divider, 3.3 V max)
    GPIO34  Sharp GP2Y0A21 analog out
    GPIO35  Microphone (MAX4466) analog out, at the bottom of the left side, near the mouth
    GPIO21  MPU6050 SDA
    GPIO22  MPU6050 SCL
    GPIO16  GPS RX  (connect GPS module TX here)
    GPIO17  GPS TX  (optional, not needed for NMEA reading)
    GPIO14  MAX98357A BCLK
    GPIO32  MAX98357A LRC (word select)
    GPIO13  MAX98357A DIN
    GPIO19 and GPIO33 are free (they were motor 2 and the separate SOS button).
    USB Serial: 115200 baud

  Push button:
    While an alert is running      one press cancels / ends it, at once.
    Otherwise                      two presses within DOUBLE_PRESS_MS start an SOS alert;
                                   a single press does nothing (there is nothing to cancel).
    After an SOS or a cancel       presses are ignored for PRESS_GUARD_MS, so a panicky extra
                                   press cannot undo the SOS or start a new one.

  SPOKEN MESSAGES (voice_clips.h, made by make_voice_clips.py - offline, no internet needed)
    Obstacle ahead, 80..150 cm     "Object detected. Slow down"            (repeats every 8 s)
    Obstacle closer than 80 cm     "Warning! You are about to collide. Stop now"  (every 5 s)
    Fall detected                  "Fall detected. Press the button to cancel"
    Shout detected                 "Loud shouting detected. Press the button to cancel"
    SOS (button or app)            "S O S activated. Press the button to cancel"
    Alert still running at 10 s    "Press the button to cancel"
    Alert not cancelled            "Alert sent to your contacts"
    Alert cancelled / ended        "Alert cancelled" / "Alert ended"
    Phone link                     "Phone connected" / "Phone disconnected"
    GPS                            "G P S signal found" / "G P S signal lost" (idle only)
    Motion sensor failure          "Warning. Motion sensor lost"
    Startup                        "Iris ready"
    Priorities: alert (4) > about to collide (3) > object detected (2) > information (1).
    A higher priority message cuts off a lower one; an equal or lower one waits for its turn
    (it is dropped, and said again on the next repeat if the situation is still the same).
    While an alert countdown runs, the spoken message comes first, then the alarm beeps.
    Type VOICE in the Serial Monitor to hear every phrase once.

  Bluetooth link (Classic Bluetooth serial / SPP, name "Iris-Glasses", text lines ending in '\n'):
    App -> glasses : CANCEL | SOS | STATUS | LOC | BEEP | TEST | VOICE
    Glasses -> app :
      STATUS,<us_cm>,<ir_cm>,<accel_mg>,<tilt_deg>,<gyro_dps>,<sound_pct>,<gps 0/1>,<audio 0/1>,<state>
      GPS,<lat>,<lon>                          every 10 s while there is a fix
      LOC,<lat>,<lon>,<age_s>                  reply to LOC (NA,NA,NA = never had a fix)
      ALERT,<code>,<lat>,<lon>,<age_s>,<cancel_window_s>   alert started, countdown running
      ALERT_CONFIRMED,<code>,<lat>,<lon>,<age_s>           not cancelled -> app should notify contacts
      ALERT_CANCELLED,<code>                   user cancelled during the countdown
      ALERT_END                                confirmed alert finished / cleared
      WARN,IMU_LOST
    <code> is FALL, SHOUT, APP_SOS or SOS_BTN (button pressed twice).

  Bring-up: type TEST in the Serial Monitor while idle.
  It pulses the motor, plays two beeps on the speaker, listens to the mic for 3 s,
  then prints the sensor readings.  Then type VOICE to hear all spoken messages.

  SERIAL MONITOR DASHBOARD (read-only, added for hardware bring-up)
    Open the Serial Monitor at 115200 baud. Every MON_PERIOD_MS (1 s) one table shows every
    input and output, whether or not the part is connected yet. Each part has its own row:
      PART | VALUE | DETAIL (raw numbers) | STATUS
    STATUS is a clear tag plus a short reason:
      [ OK ] working        [WARN] check it        [FAIL] not working, see the hint
      [ -- ] nothing to report (for example no object in range)
      [LOUD] [MUTE] [DOWN] [LINK] [WAIT] [ ON ] [ OFF] [PLAY] [IDLE] [ALERT] [SENT]  state of that part
    The last line lists every part that is [FAIL] or [WARN]:  Problems: IMU, GPS ...
    Between the tables, EVT lines appear the moment something happens: button press / release,
    state change, motor duty change, every speaker tone and spoken phrase, camera pin,
    BT connect, every command received, GPS fix gained / lost, IMU online / offline.
    APP> lines (what goes to the phone) are unchanged.
    Commands (Serial Monitor, or Bluetooth):  MON 0 = dashboard off (the original telemetry line
    returns), MON 1 = dashboard only, MON 2 = dashboard + EVT lines (default), PINS = pin table
    with live levels, HELP = command list.
    The dashboard changes nothing: it adds no ADC / I2C / pin reads of its own, only copies values
    the firmware already computes, and it never waits for the serial port (if the serial buffer is
    full a line is skipped and counted as "mon_dropped" instead of delaying the loop).
*/

#include <Arduino.h>
#include <Wire.h>
#include <math.h>
#include <stdarg.h>

#include "driver/i2s_std.h"

#include <BluetoothSerial.h>      // Bluetooth Classic serial (SPP), part of the ESP32 core
#if !defined(CONFIG_BT_ENABLED)
#error "Bluetooth is not enabled for this board. Select the board ESP32 Dev Module."
#endif

#include "voice_clips.h"          // spoken phrases (generated by make_voice_clips.py)

// ---------------- GPIO mapping ----------------
static constexpr int PIN_HAPTIC = 18;
static constexpr int PIN_CAMERA  = 4;
static constexpr int PIN_BUTTON = 27;             // one press = cancel, two presses = SOS

static constexpr int PIN_TRIG = 25;
static constexpr int PIN_ECHO = 26;
static constexpr int PIN_IR   = 34;
static constexpr int PIN_MIC  = 35;

static constexpr int PIN_SDA = 21;
static constexpr int PIN_SCL = 22;
static constexpr int PIN_GPS_RX = 16;
static constexpr int PIN_GPS_TX = 17;

static constexpr int PIN_I2S_BCLK = 14;
static constexpr int PIN_I2S_LRC  = 32;
static constexpr int PIN_I2S_DIN  = 13;

static constexpr uint8_t MPU_ADDR = 0x68;

// ---------------- Parameters ----------------
static constexpr int FREEFALL_MG = 300;
static constexpr int IMPACT_MG = 2500;
static constexpr uint32_t FREEFALL_MS = 100;
static constexpr uint32_t IMPACT_WINDOW_MS = 500;
static constexpr uint32_t SETTLE_MS = 300;
static constexpr int ANGLE_DEG = 60;
static constexpr int GYRO_CDEG = 6000;            // 60 deg, in centi-degrees
static constexpr uint32_t INACTIVITY_MS = 3000;
static constexpr int STILL_BAND_MG = 150;
static constexpr uint32_t CANCEL_WINDOW_MS = 20000;
static constexpr uint32_t ALERT_HOLD_MS = 60000;  // camera stays on after a confirmed alert
static constexpr int DIST_MAX_CM = 200;
static constexpr int DIST_MIN_CM = 30;

// ======== EASY SETTINGS ========
static constexpr bool SHOUT_ON = true;            // false = shout detection off (SOS button and fall still work)
static constexpr bool USE_SHARP_IR = true;        // false = ignore the Sharp IR (only while it is faulty / being replaced)
// ===============================
static constexpr int SHOUT_LEVEL = 70;            // % of MIC_PP_FULL
static constexpr uint32_t SHOUT_MS = 1500;        // must stay loud this long
static constexpr int SHOUT_OVER_NOISE = 2;        // and be this many times louder than the background noise
static constexpr uint32_t SHOUT_WARMUP_MS = 10000; // no shout detection this long after power-up (mic / radio settle)
static constexpr uint32_t MPU_RETRY_MS = 5000;
static constexpr int MPU_FAIL_LIMIT = 25;         // consecutive failed reads before re-init
static constexpr uint32_t GPS_STALE_MS = 10000;
static constexpr uint32_t MIC_WINDOW_MS = 20;
static constexpr uint32_t BTN_DEBOUNCE_MS = 30;   // level must be stable this long
static constexpr uint32_t DOUBLE_PRESS_MS = 600;  // longest gap between the two SOS presses
static constexpr uint32_t PRESS_GUARD_MS = 1000;  // presses ignored after an SOS / cancel

// Coin vibration motor (1027): needs ~60 ms to spin up, and a minimum PWM duty to start.
static constexpr uint32_t PULSE_ON_MS = 70;
static constexpr uint32_t HAPTIC_PWM_HZ = 1000;
static constexpr int HAPTIC_MIN_DUTY = 130;       // 0..255, far obstacle (gentle)
static constexpr int HAPTIC_MAX_DUTY = 255;       // near obstacle (strong)

// Bone-conduction speaker through the MAX98357A (I2S, 16-bit stereo, mono mix)
static constexpr uint32_t AUDIO_RATE = 16000;
static_assert(VOICE_RATE == AUDIO_RATE, "voice_clips.h was made for a different sample rate");
static constexpr int AUDIO_CHUNK = 256;           // samples per write
// Speaker: 13 mm 8 ohm bone-conduction transducer (power rating not stated, probably ~0.5 W).
// Start low; raise in steps of 5 only while the sound stays clean (no buzz / distortion).
static constexpr int AUDIO_VOLUME_PCT = 25;       // normal cues
static constexpr int AUDIO_ALERT_VOLUME_PCT = 35; // alarm tones

// Spoken messages
static constexpr int VOICE_VOLUME_PCT = 30;       // information / obstacle caution
static constexpr int VOICE_ALERT_VOLUME_PCT = 40; // about-to-collide and alerts
static constexpr int VOICE_DANGER_CM = 80;        // closer than this: "about to collide, stop now"
static constexpr int VOICE_CAUTION_CM = 150;      // closer than this: "object detected, slow down"
static constexpr int VOICE_CONFIRM_READS = 3;     // readings (60 ms apart) that must agree before speaking
static constexpr uint32_t VOICE_DANGER_REPEAT_MS = 5000;
static constexpr uint32_t VOICE_CAUTION_REPEAT_MS = 8000;
static constexpr uint32_t ALERT_REMIND_MS = 10000;// "press the button to cancel" reminder during the countdown

// Speech priorities: a higher number cuts off a lower one.
static constexpr uint8_t PRIO_INFO = 1;
static constexpr uint8_t PRIO_CAUTION = 2;
static constexpr uint8_t PRIO_DANGER = 3;
static constexpr uint8_t PRIO_ALERT = 4;

// Microphone (MAX4466): ignore it while our own motor / speaker is making noise
static constexpr uint32_t MIC_MUTE_AFTER_MS = 250;
static constexpr int MIC_PP_FULL = 2000;          // ADC counts of peak-to-peak that read as 100 %

// MPU6050 scaling: accel +/-8 g (register 0x1C = 0x10), gyro +/-500 dps (0x1B = 0x08)
static constexpr float ACCEL_MG_PER_LSB = 1000.0f / 4096.0f;
static constexpr float GYRO_DPS_PER_LSB = 1.0f / 65.5f;
static constexpr float BASELINE_ALPHA = 1.0f / 128.0f;

static constexpr int ADC_MAX = 4095;
static constexpr float ADC_REF_MV = 3300.0f;

// Serial Monitor dashboard (read-only, see the notes at the top)
static constexpr int MON_DEFAULT_LEVEL = 2;       // 0 off, 1 dashboard, 2 dashboard + events
static constexpr uint32_t MON_PERIOD_MS = 1000;   // time between dashboard blocks
static constexpr size_t MON_LINE_MAX = 232;       // longest dashboard / event line
static constexpr size_t SERIAL_TX_BUF = 4096;     // lets Serial.write return at once (holds one whole table)

// ---------------- Bluetooth link ----------------
static BluetoothSerial SerialBT;
static bool btConnected = false;

// ---------------- State ----------------
HardwareSerial GPSSerial(2);

static bool imuOk = false;
static int mpuFails = 0;

static bool gpsEverFixed = false;
static uint32_t gpsLastFixMs = 0;
static double gpsLat = 0.0, gpsLon = 0.0;

static int distanceUS = -1;
static int distanceIR = -1;
static int accelMagnitude = 1000;
static int tiltDeg = 0;
static int gyroMagnitude = 0;
static int soundLevel = 0;

static float baseX = 0.0f, baseY = 0.0f, baseZ = 1000.0f;
static float gyroOffX = 0.0f, gyroOffY = 0.0f, gyroOffZ = 0.0f;

static int16_t rawAx = 0, rawAy = 0, rawAz = 16384;
static int16_t rawGx = 0, rawGy = 0, rawGz = 0;

enum AppState {
  S_IDLE,
  S_FREEFALL,
  S_IMPACT_WAIT,
  S_SETTLE,
  S_INACTIVE,
  S_ALERT,
  S_SENT
};

static AppState state = S_IDLE;
static uint32_t stateSince = 0;
static uint32_t freefallSince = 0;
static uint32_t gyroCdeg = 0;
static const char *alertCode = "SOS";
static uint32_t alertBeepSec = 0xFFFFFFFFUL;
static bool alertReminded = false;                // the 10 s "press the button" reminder was spoken

// Set from the serial commands, consumed in loop()
static volatile bool appCancel = false;
static volatile bool appSos = false;
static volatile bool appStatus = false;
static volatile bool appLoc = false;
static volatile bool appBeep = false;
static volatile bool appTest = false;
static volatile bool appVoiceTest = false;

static uint32_t lastSensorRead = 0;
static uint32_t lastMainTick = 0;
static uint32_t lastDebug = 0;
static uint32_t lastGpsSend = 0;
static uint32_t lastMpuRetry = 0;
static uint32_t loudMs = 0, quietMs = 0;
static volatile bool shoutOn = SHOUT_ON;          // SHOUT 0 / SHOUT 1 in the Serial Monitor
static float noisePP = 0.0f;                      // slow average of the surrounding noise (peak-to-peak counts)

// Set by buttonUpdate(), consumed in the alert handling in loop()
static bool btnCancel = false;
static bool btnDown = false;                      // debounced level

static bool pulseActive = false;
static uint32_t pulseNext = 0, pulseOffAt = 0;

// Audio. A queue item is either a tone (clip == nullptr) or a spoken phrase (clip != nullptr).
struct ToneCmd {
  uint16_t freq;            // tone: Hz, 0 = silence
  uint16_t ms;              // tone: length
  uint8_t vol;              // 0 = default volume
  const int16_t *clip;      // speech: 16-bit mono samples in flash
  uint32_t clipSamples;
  const char *clipText;
};
static i2s_chan_handle_t i2sTx = nullptr;
static QueueHandle_t audioQ = nullptr;
static bool audioOk = false;
static volatile uint32_t audioBusyUntil = 0;
static volatile uint32_t micMuteUntil = 0;
static volatile uint32_t audioGen = 0;            // bumped to cut off whatever is playing right now
static uint8_t voicePrio = 0;                     // priority of the phrase that was queued last

// ---------------- Monitor-only variables (copies of values the code already has) ----------------
static volatile int monLevel = MON_DEFAULT_LEVEL;
static volatile uint32_t monDropped = 0;
static volatile bool monPinsReq = false;
static volatile bool monHelpReq = false;
static volatile uint32_t cmdCount = 0;
static volatile uint16_t audioNowFreq = 0;        // tone / phrase being played right now (0 = none)
static volatile uint8_t audioNowVol = 0;
static const char *volatile audioNowText = nullptr; // spoken phrase being played right now
static uint8_t hapDuty = 0;
static bool camLevel = false;
static uint32_t echoUs = 0, usHits = 0, usMisses = 0;
static int irRaw = 0, irMv = 0;
static int micPP = 0, micMin = 0, micMax = 0;
static uint32_t gpsBytes = 0, gpsLines = 0, gpsRmcA = 0, gpsRmcV = 0;

static const char *stateName(AppState s);

// One line per call, formatted in a local buffer and written with a single Serial.write().
// If the serial buffer cannot take the whole line, the line is skipped: the monitor never waits.
static void monWrite(const char *tag, const char *fmt, va_list ap) {
  char body[MON_LINE_MAX];
  char out[MON_LINE_MAX + 24];

  vsnprintf(body, sizeof(body), fmt, ap);

  uint32_t t = millis();
  int n = snprintf(out, sizeof(out), "[%4lu.%01lu] %-5s %s\n",
                   (unsigned long)(t / 1000UL), (unsigned long)((t % 1000UL) / 100UL), tag, body);
  if (n <= 0) return;
  if (n >= (int)sizeof(out)) {
    n = (int)sizeof(out) - 1;
    out[n - 1] = '\n';
  }

  if (Serial.availableForWrite() < n) {
    monDropped = monDropped + 1;
    return;
  }
  Serial.write((const uint8_t *)out, (size_t)n);
}

// Something just happened (shown at monitor level 2).
static void monEvent(const char *fmt, ...) {
  if (monLevel < 2) return;

  va_list ap;
  va_start(ap, fmt);
  monWrite("EVT", fmt, ap);
  va_end(ap);
}

// ---------------- Helpers ----------------
static void setState(AppState s, uint32_t now) {
  if (s != state) monEvent("STATE %s -> %s", stateName(state), stateName(s));
  state = s;
  stateSince = now;
}

static const char *stateName(AppState s) {
  switch (s) {
    case S_IDLE:        return "IDLE";
    case S_FREEFALL:    return "FREEFALL";
    case S_IMPACT_WAIT: return "IMPACT_WAIT";
    case S_SETTLE:      return "SETTLE";
    case S_INACTIVE:    return "INACTIVE";
    case S_ALERT:       return "ALERT";
    case S_SENT:        return "SENT";
  }
  return "?";
}

static bool isFallState(AppState s) {
  return s == S_FREEFALL || s == S_IMPACT_WAIT || s == S_SETTLE || s == S_INACTIVE;
}

// The motor pin is a PWM (LEDC) output: 0 = off, 255 = full.
static void hapticSet(uint8_t duty) {
  if (duty != hapDuty) {
    monEvent("MOTOR (GPIO%d) duty %u -> %u", PIN_HAPTIC, (unsigned)hapDuty, (unsigned)duty);
  }
  hapDuty = duty;
  ledcWrite(PIN_HAPTIC, duty);
}

static void cameraSet(bool on) {
  if (on != camLevel) {
    monEvent("CAM enable (GPIO%d) -> %s", PIN_CAMERA, on ? "HIGH" : "LOW");
  }
  camLevel = on;
  digitalWrite(PIN_CAMERA, on ? HIGH : LOW);
}

static void outputsOff() {
  hapticSet(0);
  pulseActive = false;
}

static void muteMicUntil(uint32_t t) {
  if ((int32_t)(t - micMuteUntil) > 0) micMuteUntil = t;
}

static bool micMuted(uint32_t now) {
  return (int32_t)(now - micMuteUntil) < 0;
}

// ---------------- Audio (I2S -> MAX98357A -> bone-conduction speaker) ----------------
static void audioTask(void *) {
  static int16_t buf[AUDIO_CHUNK * 2];
  ToneCmd t;
  float phase = 0.0f;
  const uint32_t ramp = AUDIO_RATE / 200;           // 5 ms fade in/out avoids clicks

  for (;;) {
    if (xQueueReceive(audioQ, &t, pdMS_TO_TICKS(10)) != pdTRUE) {
      memset(buf, 0, sizeof(buf));                  // keep the bus fed with silence
      size_t w = 0;
      i2s_channel_write(i2sTx, buf, sizeof(buf), &w, 100);
      continue;
    }

    const uint32_t gen = audioGen;                  // if this changes, we were told to stop
    const bool isClip = (t.clip != nullptr);
    const int volPct = t.vol ? t.vol : AUDIO_VOLUME_PCT;

    audioNowVol = (uint8_t)volPct;
    audioNowText = isClip ? t.clipText : nullptr;
    audioNowFreq = isClip ? 1 : t.freq;

    const float amp = 32767.0f * volPct / 100.0f;   // tones
    const float gain = volPct / 100.0f;             // speech (clips are already normalised)
    uint32_t total = isClip ? t.clipSamples : (uint32_t)AUDIO_RATE * t.ms / 1000UL;
    uint32_t pos = 0;
    float inc = 2.0f * PI * (float)t.freq / (float)AUDIO_RATE;

    while (pos < total) {
      if (audioGen != gen) break;                   // cut off by a higher-priority message / alert

      uint32_t left = total - pos;
      uint32_t n = left < (uint32_t)AUDIO_CHUNK ? left : (uint32_t)AUDIO_CHUNK;

      for (uint32_t i = 0; i < n; ++i) {
        uint32_t p = pos + i;
        float env = 1.0f;
        if (p < ramp) env = (float)p / (float)ramp;
        else if (total - p < ramp) env = (float)(total - p) / (float)ramp;

        int16_t s;
        if (isClip) {
          s = (int16_t)((float)t.clip[p] * gain * env);
        }
        else {
          s = t.freq ? (int16_t)(sinf(phase) * amp * env) : 0;
          phase += inc;
          if (phase > 2.0f * PI) phase -= 2.0f * PI;
        }

        buf[2 * i] = s;
        buf[2 * i + 1] = s;
      }

      size_t w = 0;
      i2s_channel_write(i2sTx, buf, n * 4, &w, 200);
      pos += n;
    }

    audioNowFreq = 0;
    audioNowText = nullptr;
  }
}

static void audioInit() {
  i2s_chan_config_t chan_cfg = I2S_CHANNEL_DEFAULT_CONFIG(I2S_NUM_AUTO, I2S_ROLE_MASTER);
  if (i2s_new_channel(&chan_cfg, &i2sTx, NULL) != ESP_OK) {
    Serial.println("WARN: I2S channel could not be created - audio disabled");
    return;
  }

  i2s_std_config_t std_cfg = {
    .clk_cfg = I2S_STD_CLK_DEFAULT_CONFIG(AUDIO_RATE),
    .slot_cfg = I2S_STD_PHILIPS_SLOT_DEFAULT_CONFIG(I2S_DATA_BIT_WIDTH_16BIT, I2S_SLOT_MODE_STEREO),
    .gpio_cfg = {
      .mclk = I2S_GPIO_UNUSED,
      .bclk = (gpio_num_t)PIN_I2S_BCLK,
      .ws   = (gpio_num_t)PIN_I2S_LRC,
      .dout = (gpio_num_t)PIN_I2S_DIN,
      .din  = I2S_GPIO_UNUSED,
      .invert_flags = { .mclk_inv = false, .bclk_inv = false, .ws_inv = false },
    },
  };

  if (i2s_channel_init_std_mode(i2sTx, &std_cfg) != ESP_OK ||
      i2s_channel_enable(i2sTx) != ESP_OK) {
    Serial.println("WARN: I2S init failed - audio disabled");
    return;
  }

  audioQ = xQueueCreate(24, sizeof(ToneCmd));
  xTaskCreatePinnedToCore(audioTask, "audio", 4096, nullptr, 2, nullptr, 0);
  audioOk = true;
}

// Is something being played (or queued) right now?
static bool audioIsBusy(uint32_t now) {
  return (int32_t)(audioBusyUntil - now) > 0;
}

// Queue a tone (freq 0 = pause). Also mutes the microphone while it plays,
// because the speaker is rigidly attached to the same arch as the mic.
static void audioPlay(uint16_t freq, uint16_t ms, uint8_t vol = 0) {
  if (!audioOk) {
    if (freq) monEvent("SPK %uHz skipped - audio not initialised", (unsigned)freq);
    return;
  }

  ToneCmd t = { freq, ms, vol, nullptr, 0, nullptr };
  if (xQueueSend(audioQ, &t, 0) != pdTRUE) {
    monEvent("SPK tone dropped - queue full");
    return;
  }

  if (freq) monEvent("SPK tone %uHz %ums vol %d%%", (unsigned)freq, (unsigned)ms,
                     vol ? (int)vol : AUDIO_VOLUME_PCT);

  uint32_t now = millis();
  uint32_t start = ((int32_t)(audioBusyUntil - now) > 0) ? audioBusyUntil : now;
  audioBusyUntil = start + ms;
  muteMicUntil(audioBusyUntil + MIC_MUTE_AFTER_MS);
}

// Stops what is playing right now and empties the queue.
static void audioClear() {
  if (!audioOk) return;
  xQueueReset(audioQ);
  audioGen = audioGen + 1;                          // the audio task drops the clip / tone it is playing
  audioBusyUntil = millis();
  voicePrio = 0;
}

// ---------------- Spoken messages ----------------
// Puts one phrase into the audio queue (no priority check).
static void voiceEnqueue(VoiceId id, uint8_t vol) {
  if (!audioOk || id >= V_COUNT) return;

  const VoiceClip &c = VOICE_CLIPS[id];
  uint32_t ms = (uint32_t)(((uint64_t)c.samples * 1000ULL) / AUDIO_RATE);

  ToneCmd t = { 0, (uint16_t)ms, vol, c.data, c.samples, c.text };
  if (xQueueSend(audioQ, &t, 0) != pdTRUE) {
    monEvent("VOICE \"%s\" dropped - queue full", c.text);
    return;
  }

  monEvent("VOICE \"%s\" %lums vol %d%%", c.text, (unsigned long)ms,
           vol ? (int)vol : AUDIO_VOLUME_PCT);

  uint32_t now = millis();
  uint32_t start = audioIsBusy(now) ? audioBusyUntil : now;
  audioBusyUntil = start + ms;
  muteMicUntil(audioBusyUntil + MIC_MUTE_AFTER_MS);   // our own voice must not trigger shout detection
}

// Say a phrase if nothing is playing, or if it is more important than what is playing.
// Returns true if the phrase was queued, false if it was dropped (something equal / more
// important is still speaking).
static bool voiceSay(VoiceId id, uint8_t prio) {
  if (!audioOk) return false;

  uint32_t now = millis();
  if (audioIsBusy(now)) {
    if (prio <= voicePrio) return false;
    audioClear();                                   // cut off the less important message
  }

  voicePrio = prio;
  voiceEnqueue(id, prio >= PRIO_DANGER ? VOICE_ALERT_VOLUME_PCT : VOICE_VOLUME_PCT);
  return true;
}

// ---------------- Link to the phone app (Bluetooth Classic SPP) ----------------
// Sends one text line to the phone (if connected) and mirrors it to USB serial.
static void appSend(const char *fmt, ...) {
  char line[120];
  va_list ap;
  va_start(ap, fmt);
  vsnprintf(line, sizeof(line), fmt, ap);
  va_end(ap);

  Serial.print("APP> ");
  Serial.println(line);

  if (btConnected) {
    SerialBT.print(line);
    SerialBT.print('\n');
  }
}

// Call every loop pass: tracks the phone connecting / disconnecting.
static void btUpdate() {
  static bool prev = false;
  bool c = SerialBT.hasClient();

  btConnected = c;
  if (c == prev) return;
  prev = c;

  monEvent("BT phone %s", c ? "connected" : "disconnected");
  voiceSay(c ? V_PHONE_ON : V_PHONE_OFF, PRIO_INFO);
}

static void dispatchCommand(String cmd) {
  cmd.trim();
  cmd.toUpperCase();

  if (cmd.length()) {
    cmdCount = cmdCount + 1;
    monEvent("CMD %s", cmd.c_str());
  }

  if (cmd == "CANCEL") appCancel = true;
  else if (cmd == "SOS") appSos = true;
  else if (cmd == "STATUS") appStatus = true;
  else if (cmd == "LOC") appLoc = true;
  else if (cmd == "BEEP") appBeep = true;
  else if (cmd == "TEST") appTest = true;
  else if (cmd == "VOICE") appVoiceTest = true;
  else if (cmd == "PINS") monPinsReq = true;
  else if (cmd == "SHOUT 0" || cmd == "SHOUT OFF") { shoutOn = false; Serial.println("Shout detection OFF until restart"); }
  else if (cmd == "SHOUT 1" || cmd == "SHOUT ON") { shoutOn = true; Serial.println("Shout detection ON"); }
  else if (cmd == "HELP") monHelpReq = true;
  else if (cmd == "MON 0" || cmd == "MON OFF") { monLevel = 0; Serial.println("MON 0: dashboard off"); }
  else if (cmd == "MON 1") { monLevel = 1; Serial.println("MON 1: dashboard only"); }
  else if (cmd == "MON 2" || cmd == "MON ON" || cmd == "MON") { monLevel = 2; Serial.println("MON 2: dashboard + events"); }
}

// ---------------- Location helpers ----------------
static bool hasFix() {
  return gpsEverFixed && (millis() - gpsLastFixMs) <= GPS_STALE_MS;
}

// "lat,lon,age_s" or "NA,NA,NA". Last known position is still reported if the fix is stale.
static void fillLoc(char *out, size_t n) {
  if (!gpsEverFixed) {
    snprintf(out, n, "NA,NA,NA");
    return;
  }
  snprintf(out, n, "%.5f,%.5f,%lu", gpsLat, gpsLon,
           (unsigned long)((millis() - gpsLastFixMs) / 1000UL));
}

static void printLocation() {
  if (!gpsEverFixed) {
    Serial.print("Location: no GPS fix yet");
    return;
  }

  Serial.print("Location: https://maps.google.com/?q=");
  Serial.print(gpsLat, 5);
  Serial.print(',');
  Serial.print(gpsLon, 5);
  if (!hasFix()) Serial.print(" (last known)");
}

static void printTelemetry() {
  Serial.print("D=");
  if (distanceUS < 0) Serial.print("--");
  else Serial.print(distanceUS);

  Serial.print("cm IR=");
  if (distanceIR < 0) Serial.print("--");
  else Serial.print(distanceIR);

  Serial.print("cm A=");
  Serial.print(accelMagnitude);
  Serial.print("mg T=");
  Serial.print(tiltDeg);
  Serial.print("deg G=");
  Serial.print(gyroMagnitude);
  Serial.print("dps SND=");
  Serial.print(soundLevel);
  Serial.print("% GPS=");
  Serial.println(hasFix() ? "FIX" : "--");
}

// ---------------- Alerts ----------------
static void startAlert(const char *code, const char *msg, uint32_t now) {
  alertCode = code;
  Serial.println(msg);

  printLocation();
  Serial.println();

  outputsOff();
  audioClear();                                     // also cuts off any obstacle warning still speaking
  alertBeepSec = 0xFFFFFFFFUL;
  alertReminded = false;

  // Say what happened and how to cancel. The alarm beeps start when the message is finished.
  VoiceId v = V_SOS;
  if (strcmp(code, "FALL") == 0) v = V_FALL;
  else if (strcmp(code, "SHOUT") == 0) v = V_SHOUT;
  voiceSay(v, PRIO_ALERT);

  // Raised now (not after the countdown) so the ESP32-CAM has time to boot / join Wi-Fi.
  cameraSet(true);
  Serial.println("CAM: camera enable signal asserted");

  char loc[48];
  fillLoc(loc, sizeof(loc));
  appSend("ALERT,%s,%s,%lu", code, loc, (unsigned long)(CANCEL_WINDOW_MS / 1000UL));

  appCancel = false;
  btnCancel = false;
  setState(S_ALERT, now);
}

static void finishAlert(const char *event, uint32_t now) {
  outputsOff();
  cameraSet(false);
  appCancel = false;
  btnCancel = false;
  appSend("%s", event);
  setState(S_IDLE, now);
  Serial.println("READY");
}

// ---------------- Serial commands ----------------
static void feedCommands(Stream &in, String &line) {
  while (in.available()) {
    char c = (char)in.read();

    if (c == '\r' || c == '\n') {
      if (line.length()) dispatchCommand(line);
      line = "";
    }
    else if (line.length() < 40) {
      line += c;
    }
  }
}

static void readSerialCommands() {
  static String usbLine, btLine;

  feedCommands(Serial, usbLine);
  if (btConnected) feedCommands(SerialBT, btLine);
}

// ---------------- GPS NMEA ----------------
static bool nmeaChecksumOk(const char *s) {
  if (*s != '$') return false;

  uint8_t cs = 0;
  const char *p = s + 1;
  while (*p && *p != '*') cs ^= (uint8_t)*p++;

  if (*p != '*') return false;
  return cs == (uint8_t)strtoul(p + 1, nullptr, 16);
}

// Splits on ',' KEEPING empty fields (strtok would silently skip them and shift the indexes).
static int splitFields(char *s, char **f, int maxFields) {
  int n = 0;
  f[n++] = s;
  for (char *p = s; *p && n < maxFields; ++p) {
    if (*p == ',') {
      *p = '\0';
      f[n++] = p + 1;
    }
  }
  return n;
}

static void parseNmeaLine(char *line) {
  if (line[0] != '$' || strlen(line) < 7) return;
  if (strncmp(line + 3, "RMC", 3) != 0) return;  // any talker: GPRMC, GNRMC, ...
  if (!nmeaChecksumOk(line)) return;

  char *star = strchr(line, '*');
  if (star) *star = '\0';

  char *fields[16] = {};
  int n = splitFields(line, fields, 16);

  if (n < 7) return;
  if (fields[2][0] == 'A') ++gpsRmcA; else ++gpsRmcV;
  if (fields[2][0] != 'A') return;                       // 'V' = no valid fix
  if (!fields[3][0] || !fields[5][0]) return;

  double latRaw = atof(fields[3]);
  double lonRaw = atof(fields[5]);

  int latDeg = (int)(latRaw / 100.0);
  int lonDeg = (int)(lonRaw / 100.0);

  double lat = latDeg + (latRaw - latDeg * 100.0) / 60.0;
  double lon = lonDeg + (lonRaw - lonDeg * 100.0) / 60.0;

  if (fields[4][0] == 'S') lat = -lat;
  if (fields[6][0] == 'W') lon = -lon;

  bool hadFix = hasFix();

  gpsLat = lat;
  gpsLon = lon;
  gpsEverFixed = true;
  gpsLastFixMs = millis();

  if (!hadFix) {
    Serial.print("GPS FIX ");
    printLocation();
    Serial.println();
  }
}

static void readGps() {
  static char buf[120];
  static size_t len = 0;

  while (GPSSerial.available()) {
    char c = (char)GPSSerial.read();
    ++gpsBytes;

    if (c == '\n') {
      buf[len] = '\0';
      if (len) {
        ++gpsLines;
        parseNmeaLine(buf);
      }
      len = 0;
    }
    else if (c != '\r') {
      if (len < sizeof(buf) - 1) buf[len++] = c;
      else len = 0;
    }
  }
}

// ---------------- MPU6050 I2C ----------------
static bool mpuWrite(uint8_t reg, uint8_t value) {
  Wire.beginTransmission(MPU_ADDR);
  Wire.write(reg);
  Wire.write(value);
  return Wire.endTransmission() == 0;
}

static bool mpuReadBytes(uint8_t reg, uint8_t *data, size_t count) {
  Wire.beginTransmission(MPU_ADDR);
  Wire.write(reg);

  if (Wire.endTransmission(false) != 0) return false;

  size_t got = Wire.requestFrom((int)MPU_ADDR, (int)count, (int)true);
  if (got != count) return false;

  for (size_t i = 0; i < count; ++i) {
    data[i] = Wire.read();
  }
  return true;
}

static bool mpuInit() {
  if (!mpuWrite(0x6B, 0x00)) return false;  // wake up

  mpuWrite(0x1C, 0x10);  // accel +/-8 g
  mpuWrite(0x1B, 0x08);  // gyro  +/-500 dps
  mpuWrite(0x1A, 0x03);  // DLPF ~44 Hz

  return true;
}

static bool mpuRead() {
  uint8_t b[14];

  if (!mpuReadBytes(0x3B, b, sizeof(b))) return false;

  rawAx = (int16_t)((b[0] << 8) | b[1]);
  rawAy = (int16_t)((b[2] << 8) | b[3]);
  rawAz = (int16_t)((b[4] << 8) | b[5]);

  rawGx = (int16_t)((b[8] << 8) | b[9]);
  rawGy = (int16_t)((b[10] << 8) | b[11]);
  rawGz = (int16_t)((b[12] << 8) | b[13]);

  return true;
}

static void imuCalibrate() {
  Serial.println("Calibrating IMU - hold still in normal wearing position...");

  int64_t sx = 0, sy = 0, sz = 0;
  int64_t gx = 0, gy = 0, gz = 0;
  int n = 0;

  for (int i = 0; i < 64; ++i) {
    delay(10);

    if (mpuRead()) {
      sx += rawAx;
      sy += rawAy;
      sz += rawAz;

      gx += rawGx;
      gy += rawGy;
      gz += rawGz;

      ++n;
    }
  }

  if (n) {
    baseX = (float)(sx / n) * ACCEL_MG_PER_LSB;
    baseY = (float)(sy / n) * ACCEL_MG_PER_LSB;
    baseZ = (float)(sz / n) * ACCEL_MG_PER_LSB;

    gyroOffX = (float)gx / n;
    gyroOffY = (float)gy / n;
    gyroOffZ = (float)gz / n;
  }

  Serial.println("IMU calibrated");
}

static void imuUpdate() {
  float ax = (float)rawAx * ACCEL_MG_PER_LSB;
  float ay = (float)rawAy * ACCEL_MG_PER_LSB;
  float az = (float)rawAz * ACCEL_MG_PER_LSB;

  float mag = sqrtf(ax * ax + ay * ay + az * az);
  accelMagnitude = (int)mag;

  float gx = ((float)rawGx - gyroOffX) * GYRO_DPS_PER_LSB;
  float gy = ((float)rawGy - gyroOffY) * GYRO_DPS_PER_LSB;
  float gz = ((float)rawGz - gyroOffZ) * GYRO_DPS_PER_LSB;

  gyroMagnitude = (int)sqrtf(gx * gx + gy * gy + gz * gz);

  float dot = ax * baseX + ay * baseY + az * baseZ;
  float nb = sqrtf(baseX * baseX + baseY * baseY + baseZ * baseZ);

  if (mag > 0.0f && nb > 0.0f) {
    float c = dot / (mag * nb);
    c = constrain(c, -1.0f, 1.0f);
    tiltDeg = (int)(acosf(c) * 180.0f / PI);
  }
}

static void imuBaselineUpdate() {
  float ax = (float)rawAx * ACCEL_MG_PER_LSB;
  float ay = (float)rawAy * ACCEL_MG_PER_LSB;
  float az = (float)rawAz * ACCEL_MG_PER_LSB;

  baseX += (ax - baseX) * BASELINE_ALPHA;
  baseY += (ay - baseY) * BASELINE_ALPHA;
  baseZ += (az - baseZ) * BASELINE_ALPHA;
}

// ---------------- Sensors ----------------
static int readUltrasonic() {
  digitalWrite(PIN_TRIG, LOW);
  delayMicroseconds(2);

  digitalWrite(PIN_TRIG, HIGH);
  delayMicroseconds(10);

  digitalWrite(PIN_TRIG, LOW);

  // Timeout just past DIST_MAX_CM so a miss blocks ~12 ms instead of 24 ms.
  uint32_t duration = pulseIn(PIN_ECHO, HIGH, DIST_MAX_CM * 58UL + 500UL);

  echoUs = duration;
  if (!duration) {
    ++usMisses;
    return -1;
  }
  ++usHits;

  return (int)(duration / 58UL);
}

static int readIR() {
  uint32_t acc = 0;

  for (int i = 0; i < 8; ++i) {
    acc += analogRead(PIN_IR);
  }

  float raw = (float)acc / 8.0f;
  float mv = raw * ADC_REF_MV / ADC_MAX;

  irRaw = (int)raw;
  irMv = (int)mv;

  static const uint16_t irMv[] = {
    2400, 1650, 1300, 1050, 900,
    700, 580, 500, 430, 400
  };

  static const uint8_t irCm[] = {
    10, 15, 20, 25, 30, 40, 50, 60, 70, 80
  };

  if (mv < 385.0f) return -1;
  if (mv >= 2400.0f) return 10;

  for (int i = 0; i < 9; ++i) {
    if (mv <= irMv[i] && mv >= irMv[i + 1]) {
      return irCm[i] +
        (int)(
          (irMv[i] - mv) *
          (irCm[i + 1] - irCm[i]) /
          (float)(irMv[i] - irMv[i + 1])
        );
    }
  }

  return -1;
}

// Non-blocking: call every loop pass. Tracks min/max over a 20 ms window
// (long enough to span voice-frequency waves) and updates soundLevel.
// The MAX4466 output idles at about VCC/2, so only the peak-to-peak swing matters.
static void micSample(uint32_t now) {
  static int mn = ADC_MAX;
  static int mx = 0;
  static uint32_t windowStart = 0;

  int v = analogRead(PIN_MIC);
  if (v < mn) mn = v;
  if (v > mx) mx = v;

  if ((uint32_t)(now - windowStart) >= MIC_WINDOW_MS) {
    int peakToPeak = mx - mn;
    soundLevel = min(peakToPeak * 100 / MIC_PP_FULL, 100);

    micPP = peakToPeak;
    micMin = mn;
    micMax = mx;

    mn = ADC_MAX;
    mx = 0;
    windowStart = now;
  }
}

// ---------------- Outputs ----------------
static uint16_t periodFor(int d) {
  if (d < 0 || d > DIST_MAX_CM) return 0;

  if (d < DIST_MIN_CM) d = DIST_MIN_CM;

  return (uint16_t)(
    100 +
    ((long)(d - DIST_MIN_CM) * 900L) /
    (DIST_MAX_CM - DIST_MIN_CM)
  );
}

// Closer obstacle = stronger pulse.
static uint8_t dutyFor(int d) {
  if (d < DIST_MIN_CM) d = DIST_MIN_CM;
  if (d > DIST_MAX_CM) d = DIST_MAX_CM;

  return (uint8_t)(
    HAPTIC_MIN_DUTY +
    ((long)(DIST_MAX_CM - d) * (HAPTIC_MAX_DUTY - HAPTIC_MIN_DUTY)) /
    (DIST_MAX_CM - DIST_MIN_CM)
  );
}

// Nearest obstacle seen by either sensor (-1 = nothing in range).
static int nearestObstacle() {
  int d = distanceUS;
  if (distanceIR >= 0 && (d < 0 || distanceIR < d)) d = distanceIR;
  return d;
}

static void hapticProximity(int d, uint32_t now) {
  uint16_t period = periodFor(d);

  if (pulseActive && (int32_t)(now - pulseOffAt) >= 0) {
    hapticSet(0);
    pulseActive = false;
  }

  if (!period) {
    hapticSet(0);
    pulseActive = false;
    return;
  }

  // If an obstacle suddenly gets closer, don't wait out the old (slow) interval.
  if ((int32_t)(pulseNext - (now + period)) > 0) {
    pulseNext = now + period;
  }

  if (!pulseActive && (int32_t)(now - pulseNext) >= 0) {
    hapticSet(dutyFor(d));

    pulseActive = true;
    pulseOffAt = now + PULSE_ON_MS;
    pulseNext = now + period;

    // The motor shakes the whole arch, including the microphone.
    muteMicUntil(now + PULSE_ON_MS + MIC_MUTE_AFTER_MS);
  }
}

// Spoken obstacle warnings. Call once per new distance reading.
//   zone 2 (closer than VOICE_DANGER_CM)  -> "Warning! You are about to collide. Stop now"
//   zone 1 (closer than VOICE_CAUTION_CM) -> "Object detected. Slow down"
// A new zone must be seen on VOICE_CONFIRM_READS readings in a row (ignores one-off sensor
// glitches), has a little hysteresis so it does not flip at the border, and is repeated
// at a calm interval while the obstacle stays there. Getting closer speaks at once.
static void obstacleVoice(int d, uint32_t now) {
  static int zone = 0;                              // confirmed zone: 0 clear, 1 caution, 2 danger
  static int cand = 0;
  static int candCount = 0;
  static bool needSpeak = false;
  static uint32_t lastSpoken = 0;

  int z = 0;
  if (d >= 0) {
    int dangerLimit = (zone == 2) ? VOICE_DANGER_CM + 10 : VOICE_DANGER_CM;
    int cautionLimit = (zone >= 1) ? VOICE_CAUTION_CM + 15 : VOICE_CAUTION_CM;
    if (d <= dangerLimit) z = 2;
    else if (d <= cautionLimit) z = 1;
  }

  if (z == cand) {
    if (candCount < 100) ++candCount;
  }
  else {
    cand = z;
    candCount = 1;
  }
  if (candCount < VOICE_CONFIRM_READS) return;

  if (z > zone) needSpeak = true;                   // got closer: speak as soon as the speaker is free
  zone = z;

  if (z == 0) {
    needSpeak = false;
    return;
  }

  uint32_t repeat = (z == 2) ? VOICE_DANGER_REPEAT_MS : VOICE_CAUTION_REPEAT_MS;
  if (needSpeak || (uint32_t)(now - lastSpoken) >= repeat) {
    bool ok = (z == 2) ? voiceSay(V_OBJ_DANGER, PRIO_DANGER)
                       : voiceSay(V_OBJ_CAUTION, PRIO_CAUTION);
    if (ok) {
      lastSpoken = now;
      needSpeak = false;
    }
  }
}

// Spoken GPS status. Only while idle, so it never gets between alarm beeps.
static void gpsVoice() {
  static bool announcedFix = false;

  bool fix = hasFix();
  if (fix && !announcedFix) {
    if (voiceSay(V_GPS_ON, PRIO_INFO)) announcedFix = true;
  }
  else if (!fix && announcedFix) {
    if (voiceSay(V_GPS_OFF, PRIO_INFO)) announcedFix = false;
  }
}

static void emergencyPattern(uint32_t elapsed) {
  uint32_t p = elapsed % 1000;

  bool on = (p < 150) || (p >= 300 && p < 450);

  hapticSet(on ? 255 : 0);   // the speaker plays the same double beep (see loop)
}

// One push button. Acts on the press (not the release), so a cancel is immediate:
//   alert running -> one press sets btnCancel (handled in loop)
//   otherwise     -> the second press within DOUBLE_PRESS_MS starts an SOS alert
static void buttonUpdate(uint32_t now) {
  static bool lastRaw = false;
  static uint32_t rawSince = 0;
  static bool waitingSecond = false;
  static uint32_t firstPressAt = 0;
  static bool guardActive = false;
  static uint32_t guardSince = 0;

  if (guardActive && (uint32_t)(now - guardSince) >= PRESS_GUARD_MS) guardActive = false;
  if (waitingSecond && (uint32_t)(now - firstPressAt) > DOUBLE_PRESS_MS) waitingSecond = false;

  bool raw = digitalRead(PIN_BUTTON) == LOW;
  if (raw != lastRaw) {
    lastRaw = raw;
    rawSince = now;
  }
  if (raw == btnDown || (uint32_t)(now - rawSince) < BTN_DEBOUNCE_MS) return;

  btnDown = raw;
  if (!btnDown) return;                  // released: nothing to do

  if (guardActive) {
    monEvent("BTN press ignored (just after an SOS / cancel)");
    return;
  }

  if (state == S_ALERT || state == S_SENT) {
    btnCancel = true;
    waitingSecond = false;
    guardActive = true;
    guardSince = now;
  }
  else if (waitingSecond) {
    waitingSecond = false;
    guardActive = true;
    guardSince = now;
    startAlert("SOS_BTN", "[SOS] button pressed twice", now);
  }
  else {
    waitingSecond = true;
    firstPressAt = now;
  }
}

// ---------------- Serial Monitor dashboard ----------------
static void printHelp() {
  Serial.println("---- COMMANDS (Serial Monitor, line ending: any) ----");
  Serial.println("TEST    bench test: motor, speaker, mic, sensors (idle only, ~5 s)");
  Serial.println("BEEP    two test beeps on the speaker");
  Serial.println("VOICE   speak every message once (idle only, ~30 s)");
  Serial.println("STATUS  one STATUS line");
  Serial.println("LOC     last GPS position");
  Serial.println("SOS     start an alert as if from the app");
  Serial.println("CANCEL  cancel / end an alert");
  Serial.println("PINS    pin table with live levels");
  Serial.println("SHOUT 0/1  shout detection off / on (until restart)");
  Serial.println("MON 0/1/2  dashboard off / dashboard / dashboard + events");
  Serial.println("HELP    this list");
}

static void printPins() {
  Serial.println("---- PIN MAP (live) ----");
  Serial.printf("GPIO%-2d OUT motor PWM -> 1k -> NPN        duty %u/255\n", PIN_HAPTIC, (unsigned)hapDuty);
  Serial.printf("GPIO%-2d OUT camera enable -> CAM GPIO13   %s\n", PIN_CAMERA, camLevel ? "HIGH" : "LOW");
  Serial.printf("GPIO%-2d IN  Button, 1x cancel / 2x SOS    %s\n", PIN_BUTTON, digitalRead(PIN_BUTTON) == LOW ? "PRESSED" : "open");
  Serial.printf("GPIO%-2d OUT HC-SR04 TRIG                  %s\n", PIN_TRIG, digitalRead(PIN_TRIG) ? "HIGH" : "LOW");
  Serial.printf("GPIO%-2d IN  HC-SR04 ECHO (divider)        %s, last echo %lu us\n", PIN_ECHO, digitalRead(PIN_ECHO) ? "HIGH" : "LOW", (unsigned long)echoUs);
  Serial.printf("GPIO%-2d ADC Sharp IR Vo                   adc %d = %d mV\n", PIN_IR, irRaw, irMv);
  Serial.printf("GPIO%-2d ADC MAX4466 mic                   pp %d (%d..%d), level %d%%\n", PIN_MIC, micPP, micMin, micMax, soundLevel);
  Serial.printf("GPIO%-2d I2C MPU6050 SDA                   idle %s (should be HIGH)\n", PIN_SDA, digitalRead(PIN_SDA) ? "HIGH" : "LOW");
  Serial.printf("GPIO%-2d I2C MPU6050 SCL                   idle %s (should be HIGH)\n", PIN_SCL, digitalRead(PIN_SCL) ? "HIGH" : "LOW");
  Serial.printf("GPIO%-2d UART GPS RX <- module TX          %lu bytes received\n", PIN_GPS_RX, (unsigned long)gpsBytes);
  Serial.printf("GPIO%-2d UART GPS TX -> module RX          optional\n", PIN_GPS_TX);
  Serial.printf("GPIO%-2d I2S MAX98357A BCLK                audio %s\n", PIN_I2S_BCLK, audioOk ? "ok" : "NOT initialised");
  Serial.printf("GPIO%-2d I2S MAX98357A LRC                 audio %s\n", PIN_I2S_LRC, audioOk ? "ok" : "NOT initialised");
  Serial.printf("GPIO%-2d I2S MAX98357A DIN                 audio %s\n", PIN_I2S_DIN, audioOk ? "ok" : "NOT initialised");
}

// ---------------- Dashboard table ----------------
// One block is built in a single buffer and written with one Serial.write(): either the whole
// table appears or it is skipped (counted in monDropped). The monitor never waits for the port.
static char monTbl[2200];
static const char MON_SEP[] =
  "------------+--------------------+-------------------------------------+----------------------";

static void tblAdd(size_t &len, const char *fmt, ...) {
  if (len >= sizeof(monTbl) - 1) return;

  va_list ap;
  va_start(ap, fmt);
  int n = vsnprintf(monTbl + len, sizeof(monTbl) - len, fmt, ap);
  va_end(ap);

  if (n <= 0) return;
  size_t room = sizeof(monTbl) - len - 1;
  len += ((size_t)n < room) ? (size_t)n : room;
}

// One table row. Rows flagged as a problem are also named in the "Problems:" footer.
static void tblRow(size_t &len, char *problems, size_t pcap,
                   const char *part, const char *value, const char *detail,
                   const char *tag, const char *note, bool problem) {
  tblAdd(len, " %-11s| %-19s| %-36s| %-7s %s\n", part, value, detail, tag, note);

  if (problem) {
    size_t pl = strlen(problems);
    snprintf(problems + pl, pcap - pl, "%s%s", pl ? ", " : "", part);
  }
}

// Runs every loop pass; prints only. Reads nothing from the hardware (the button level is the
// debounced one from buttonUpdate).
static void monitorUpdate(uint32_t now) {
  static bool primed = false;
  static bool pBtn = false, pFix = false, pImu = false;
  static uint32_t lastReport = 0;

  bool fix = hasFix();

  if (primed && monLevel >= 2) {
    if (btnDown != pBtn) monEvent("BTN (GPIO%d) %s", PIN_BUTTON, btnDown ? "PRESSED" : "released");
    if (fix != pFix) monEvent("GPS fix %s", fix ? "ACQUIRED" : "lost / none");
    if (imuOk != pImu) monEvent("IMU %s", imuOk ? "online" : "OFFLINE");
  }

  if (!primed) lastReport = now;
  primed = true;
  pBtn = btnDown;
  pFix = fix;
  pImu = imuOk;

  if ((uint32_t)(now - lastReport) < MON_PERIOD_MS) return;
  lastReport = now;

  char value[40], detail[72], problems[96] = "";
  size_t len = 0;
  const size_t pc = sizeof(problems);

  tblAdd(len, "\n==== %lu.%lu s ==== state %s ==== phone %s ====\n",
         (unsigned long)(now / 1000UL), (unsigned long)((now % 1000UL) / 100UL),
         stateName(state), btConnected ? "linked" : "not linked");
  tblAdd(len, " %-11s| %-19s| %-36s| %s\n", "PART", "VALUE", "DETAIL", "STATUS");
  tblAdd(len, "%s\n", MON_SEP);

  // ---- State machine ----
  {
    const char *tag, *note;
    if (state == S_IDLE)          { tag = "[ OK ]";  note = "watching"; }
    else if (isFallState(state))  { tag = "[WARN]";  note = "possible fall, checking"; }
    else if (state == S_ALERT)    { tag = "[ALERT]"; note = "press the button or send CANCEL"; }
    else                          { tag = "[SENT]";  note = "alert sent, camera on"; }

    if (state == S_ALERT) {
      snprintf(detail, sizeof(detail), "%s  %lus of %lus", alertCode,
               (unsigned long)((now - stateSince) / 1000UL), (unsigned long)(CANCEL_WINDOW_MS / 1000UL));
    }
    else if (state == S_SENT) {
      snprintf(detail, sizeof(detail), "%s  sent %lus ago", alertCode,
               (unsigned long)((now - stateSince) / 1000UL));
    }
    else {
      snprintf(detail, sizeof(detail), "shout timer %lu/%lu ms", (unsigned long)loudMs, (unsigned long)SHOUT_MS);
    }
    tblRow(len, problems, pc, "State", stateName(state), detail, tag, note, false);
  }

  // ---- Ultrasonic ----
  {
    const char *tag, *note;
    bool bad = false;
    if (usHits == 0 && usMisses >= 10) { tag = "[FAIL]"; note = "no echo ever: check 5V, TRIG, ECHO divider"; bad = true; }
    else if (distanceUS < 0)           { tag = "[ -- ]"; note = "nothing in range"; }
    else if (distanceUS < DIST_MIN_CM) { tag = "[WARN]"; note = "obstacle very close"; }
    else                               { tag = "[ OK ]"; note = ""; }

    if (distanceUS < 0) snprintf(value, sizeof(value), "--");
    else snprintf(value, sizeof(value), "%d cm", distanceUS);
    snprintf(detail, sizeof(detail), "echo %luus  ok %lu  miss %lu",
             (unsigned long)echoUs, (unsigned long)usHits, (unsigned long)usMisses);
    tblRow(len, problems, pc, "Ultrasonic", value, detail, tag, note, bad);
  }

  // ---- Sharp IR ----
  {
    const char *tag, *note;
    bool bad = false;
    if (!USE_SHARP_IR)       { tag = "[ OFF]"; note = "ignored: USE_SHARP_IR is false"; }
    else if (irRaw < 15)     { tag = "[FAIL]"; note = "0 mV: check Vo wire and 5V"; bad = true; }
    else if (distanceIR < 0) { tag = "[ -- ]"; note = "nothing in range (10-80 cm)"; }
    else                     { tag = "[ OK ]"; note = ""; }

    if (distanceIR < 0) snprintf(value, sizeof(value), "--");
    else snprintf(value, sizeof(value), "%d cm", distanceIR);
    snprintf(detail, sizeof(detail), "%d mV  adc %d", irMv, irRaw);
    tblRow(len, problems, pc, "Sharp IR", value, detail, tag, note, bad);
  }

  // ---- Microphone ----
  {
    const char *tag, *note;
    bool bad = false;
    if (micMuted(now))                { tag = "[MUTE]"; note = "ignored while motor/speaker run"; }
    else if (soundLevel >= SHOUT_LEVEL) { tag = "[LOUD]"; note = "above the shout level"; }
    else if (micPP == 0)              { tag = "[WARN]"; note = "flat signal: check OUT and 3V3"; bad = true; }
    else                              { tag = "[ OK ]"; note = ""; }

    snprintf(value, sizeof(value), "%d %%", soundLevel);
    snprintf(detail, sizeof(detail), "pp %d  noise %d  shout %s", micPP, (int)noisePP, shoutOn ? "on" : "OFF");
    tblRow(len, problems, pc, "Microphone", value, detail, tag, note, bad);
  }

  // ---- IMU ----
  {
    const char *tag = imuOk ? "[ OK ]" : "[FAIL]";
    const char *note = imuOk ? "" : "offline: check SDA, SCL, 3V3";

    snprintf(value, sizeof(value), "%d mg", accelMagnitude);
    snprintf(detail, sizeof(detail), "T=%ddeg G=%ddps xyz=%d,%d,%d", tiltDeg, gyroMagnitude,
             (int)(rawAx * ACCEL_MG_PER_LSB), (int)(rawAy * ACCEL_MG_PER_LSB), (int)(rawAz * ACCEL_MG_PER_LSB));
    tblRow(len, problems, pc, "MPU6050", value, detail, tag, note, !imuOk);
  }

  // ---- GPS ----
  {
    const char *tag, *note;
    bool bad = false;
    if (gpsBytes == 0) { tag = "[FAIL]"; note = "no data: check GPS TX to GPIO16, 3V3"; bad = true; }
    else if (fix)      { tag = "[ OK ]"; note = "fix acquired"; }
    else               { tag = "[WAIT]"; note = "searching: go outdoors"; }

    if (!gpsEverFixed) snprintf(value, sizeof(value), "no fix yet");
    else snprintf(value, sizeof(value), "%.5f,%.5f", gpsLat, gpsLon);
    snprintf(detail, sizeof(detail), "bytes %lu  lines %lu  RMC A/V %lu/%lu",
             (unsigned long)gpsBytes, (unsigned long)gpsLines,
             (unsigned long)gpsRmcA, (unsigned long)gpsRmcV);
    tblRow(len, problems, pc, "GPS", value, detail, tag, note, bad);
  }

  // ---- Button ----
  snprintf(detail, sizeof(detail), "GPIO%d  1x cancel, 2x SOS", PIN_BUTTON);
  tblRow(len, problems, pc, "Button", btnDown ? "PRESSED" : "open", detail,
         btnDown ? "[DOWN]" : "[ OK ]", "", false);

  // ---- Bluetooth ----
  snprintf(detail, sizeof(detail), "commands received %lu", (unsigned long)cmdCount);
  tblRow(len, problems, pc, "Bluetooth", btConnected ? "connected" : "no phone", detail,
         btConnected ? "[LINK]" : "[WAIT]", btConnected ? "" : "pair and connect the phone", false);

  // ---- Motor ----
  snprintf(value, sizeof(value), "%u / 255", (unsigned)hapDuty);
  snprintf(detail, sizeof(detail), "GPIO%d PWM", PIN_HAPTIC);
  tblRow(len, problems, pc, "Motor", value, detail, hapDuty ? "[ ON ]" : "[ OFF]", "", false);

  // ---- Speaker ----
  {
    const char *tag, *note;
    bool bad = false;
    const char *speech = audioNowText;
    if (!audioOk)          { tag = "[FAIL]"; note = "I2S not initialised: check BCLK, LRC, DIN, 5V"; bad = true; }
    else if (audioNowFreq) { tag = "[PLAY]"; note = ""; }
    else                   { tag = "[IDLE]"; note = ""; }

    if (audioOk && audioNowFreq && speech) snprintf(value, sizeof(value), "voice @ %u%%", (unsigned)audioNowVol);
    else if (audioOk && audioNowFreq) snprintf(value, sizeof(value), "%uHz @ %u%%", (unsigned)audioNowFreq, (unsigned)audioNowVol);
    else snprintf(value, sizeof(value), "%s", audioOk ? "silent" : "off");

    if (audioOk && audioNowFreq && speech) {
      snprintf(detail, sizeof(detail), "\"%.26s\" q%u", speech,
               audioQ ? (unsigned)uxQueueMessagesWaiting(audioQ) : 0u);
    }
    else {
      snprintf(detail, sizeof(detail), "queue %u", audioQ ? (unsigned)uxQueueMessagesWaiting(audioQ) : 0u);
    }
    tblRow(len, problems, pc, "Speaker", value, detail, tag, note, bad);
  }

  // ---- Camera enable pin ----
  snprintf(detail, sizeof(detail), "GPIO%d to CAM GPIO13", PIN_CAMERA);
  tblRow(len, problems, pc, "Camera pin", camLevel ? "HIGH" : "LOW", detail,
         camLevel ? "[ ON ]" : "[ OFF]", camLevel ? "streaming requested" : "", false);

  tblAdd(len, "%s\n", MON_SEP);
  tblAdd(len, " Problems: %s%s\n", problems[0] ? problems : "none",
         monDropped ? "   (some monitor output skipped: serial busy)" : "");

  if (Serial.availableForWrite() < (int)len) {
    monDropped = monDropped + 1;
    return;
  }
  Serial.write((const uint8_t *)monTbl, len);
}

// Bench test of every output and the microphone. Blocks for about 5 seconds.
static void selfTest() {
  outputsOff();

  Serial.println("TEST: haptic motor");
  hapticSet(255); delay(400); hapticSet(0); delay(300);

  Serial.println(audioOk ? "TEST: speaker (two beeps)" : "TEST: speaker SKIPPED - audio not initialised");
  audioPlay(880, 200); audioPlay(0, 80); audioPlay(1320, 200);
  delay(900);

  Serial.println("TEST: microphone - make some noise for 3 seconds");
  int peak = 0;
  uint32_t end = millis() + 3000;
  while ((int32_t)(millis() - end) < 0) {
    micSample(millis());
    if (soundLevel > peak) peak = soundLevel;
    delay(1);
  }
  Serial.printf("  mic peak level: %d %% (silence should be low, a shout should pass %d)\n", peak, SHOUT_LEVEL);

  Serial.print("TEST: sensors  ");
  printTelemetry();
  Serial.println("TEST done (type VOICE to hear the spoken messages)");
}

// ---------------- Setup ----------------
void setup() {
  Serial.setTxBufferSize(SERIAL_TX_BUF);   // must come before begin(); keeps printing from ever blocking
  Serial.begin(115200);

  GPSSerial.setRxBufferSize(1024);
  GPSSerial.begin(9600, SERIAL_8N1, PIN_GPS_RX, PIN_GPS_TX);

  ledcAttach(PIN_HAPTIC, HAPTIC_PWM_HZ, 8);
  pinMode(PIN_CAMERA, OUTPUT);

  pinMode(PIN_BUTTON, INPUT_PULLUP);

  pinMode(PIN_TRIG, OUTPUT);
  pinMode(PIN_ECHO, INPUT);

  pinMode(PIN_IR, INPUT);
  pinMode(PIN_MIC, INPUT);

  outputsOff();

  cameraSet(false);

  analogReadResolution(12);

  analogSetPinAttenuation(PIN_IR, ADC_11db);
  analogSetPinAttenuation(PIN_MIC, ADC_11db);

  Wire.begin(PIN_SDA, PIN_SCL);
  Wire.setClock(100000);

  Serial.println();

  imuOk = mpuInit();

  if (imuOk) {
    imuCalibrate();
  }
  else {
    Serial.println("ERROR: MPU6050 not found - check SDA/SCL/3V3/GND");
  }

  audioInit();
  SerialBT.begin("Iris-Glasses");
  voiceSay(V_READY, PRIO_INFO);

  Serial.println("PROJECT IRIS READY (ESP32 DevKitC V4)");
  Serial.println("Bluetooth device name: Iris-Glasses (pair the phone, then open a serial connection)");
  Serial.println("Serial Monitor (115200): type CANCEL / SOS / LOC / STATUS / BEEP / VOICE / TEST");
  Serial.println("Monitor: MON 0/1/2 (dashboard off / on / on + events), PINS, HELP");

  if (monLevel > 0) printPins();
}

// ---------------- Main Loop ----------------
void loop() {
  uint32_t now = millis();

  readSerialCommands();
  readGps();
  micSample(now);
  btUpdate();
  buttonUpdate(now);

  // ---- Commands from app / serial ----
  if (monPinsReq) { monPinsReq = false; printPins(); }
  if (monHelpReq) { monHelpReq = false; printHelp(); }

  if (appLoc) {
    appLoc = false;

    char loc[48];
    fillLoc(loc, sizeof(loc));
    appSend("LOC,%s", loc);
  }

  if (appStatus) {
    appStatus = false;

    appSend("STATUS,%d,%d,%d,%d,%d,%d,%d,%d,%s",
            distanceUS, distanceIR, accelMagnitude, tiltDeg,
            gyroMagnitude, soundLevel, hasFix() ? 1 : 0, audioOk ? 1 : 0,
            stateName(state));
  }

  if (appBeep) {
    appBeep = false;
    audioPlay(880, 150); audioPlay(0, 60); audioPlay(1320, 150);
  }

  if (appVoiceTest) {
    appVoiceTest = false;

    if (state == S_IDLE && audioOk) {
      audioClear();
      for (int i = 0; i < (int)V_COUNT; ++i) voiceEnqueue((VoiceId)i, VOICE_VOLUME_PCT);
    }
    else {
      Serial.println("VOICE ignored: device is not idle or audio is not initialised");
    }
  }

  if (appTest) {
    appTest = false;

    if (state == S_IDLE) selfTest();
    else Serial.println("TEST ignored: device is not idle");
  }

  // SOS works from any state except while an alert is already running.
  if (appSos) {
    appSos = false;

    if (state != S_ALERT && state != S_SENT) {
      startAlert("APP_SOS", "[SOS] requested from app", now);
    }
  }

  // ---- Distance sensors ----
  if ((uint32_t)(now - lastSensorRead) >= 60) {
    lastSensorRead = now;

    distanceUS = readUltrasonic();
    distanceIR = readIR();
    if (!USE_SHARP_IR) distanceIR = -1;

    // Spoken obstacle warnings (not while an alert is running: the alert owns the speaker)
    if (state != S_ALERT && state != S_SENT) {
      obstacleVoice(nearestObstacle(), now);
    }
  }

  // ---- 10 ms tick: IMU + detection state machine ----
  if ((uint32_t)(now - lastMainTick) >= 10) {
    uint32_t dt = now - lastMainTick;
    lastMainTick = now;

    if (imuOk) {
      if (mpuRead()) {
        mpuFails = 0;
        imuUpdate();
      }
      else if (++mpuFails >= MPU_FAIL_LIMIT) {
        imuOk = false;
        mpuFails = 0;
        lastMpuRetry = now;
        accelMagnitude = 1000;

        Serial.println("WARN: MPU6050 lost - will retry");
        appSend("WARN,IMU_LOST");

        if (state != S_ALERT && state != S_SENT) voiceSay(V_IMU_LOST, PRIO_CAUTION);

        if (isFallState(state)) setState(S_IDLE, now);
      }
    }
    else if ((uint32_t)(now - lastMpuRetry) >= MPU_RETRY_MS) {
      lastMpuRetry = now;

      if (mpuInit()) {
        imuOk = true;
        imuCalibrate();
      }
    }

    if (imuOk &&
        (state == S_FREEFALL ||
         state == S_IMPACT_WAIT ||
         state == S_SETTLE)) {

      gyroCdeg += (uint32_t)gyroMagnitude * dt * 100UL / 1000UL;
    }

    switch (state) {

      case S_IDLE:

        if (imuOk) {
          if (accelMagnitude > 800 && accelMagnitude < 1200) {
            imuBaselineUpdate();
          }

          if (accelMagnitude < FREEFALL_MG) {
            freefallSince = now;
            gyroCdeg = 0;
            setState(S_FREEFALL, now);
          }
        }

        // Shout detection. Skipped while our own motor / speaker is shaking the arch.
        if (!shoutOn || micMuted(now) || now < SHOUT_WARMUP_MS) {
          loudMs = 0;
          quietMs = 0;
        }
        else if (soundLevel >= SHOUT_LEVEL && micPP >= (int)(noisePP * SHOUT_OVER_NOISE)) {
          loudMs += 10;
          quietMs = 0;
        }
        else {
          quietMs += 10;

          if (quietMs > 200) {
            loudMs = 0;
          }
        }

        // Learn the surrounding noise (about 10 s), so a steadily loud place is not a shout.
        if (!micMuted(now)) noisePP += ((float)micPP - noisePP) * ((float)dt / 10000.0f);

        if (loudMs >= SHOUT_MS) {
          loudMs = 0;

          startAlert("SHOUT", "[SOS] sustained loud sound / shout detected", now);
        }

        break;

      case S_FREEFALL:

        if (accelMagnitude >= FREEFALL_MG) {
          setState(S_IDLE, now);
        }
        else if ((uint32_t)(now - freefallSince) > FREEFALL_MS) {
          Serial.println("[1] FREE-FALL confirmed");
          setState(S_IMPACT_WAIT, now);
        }

        break;

      case S_IMPACT_WAIT:

        if (accelMagnitude > IMPACT_MG) {
          Serial.println("[2] IMPACT detected");
          setState(S_SETTLE, now);
        }
        else if ((uint32_t)(now - stateSince) > IMPACT_WINDOW_MS) {
          Serial.println("no impact - reset");
          setState(S_IDLE, now);
        }

        break;

      case S_SETTLE:

        if ((uint32_t)(now - stateSince) > SETTLE_MS) {
          if (tiltDeg > ANGLE_DEG || gyroCdeg > GYRO_CDEG) {

            Serial.printf(
              "[3] ORIENTATION change: tilt=%d deg, gyro=%lu deg\n",
              tiltDeg,
              (unsigned long)(gyroCdeg / 100)
            );

            setState(S_INACTIVE, now);
          }
          else {
            Serial.println("orientation ok - reset");
            setState(S_IDLE, now);
          }
        }

        break;

      case S_INACTIVE: {

        int deviation = abs(accelMagnitude - 1000);

        if (deviation > STILL_BAND_MG) {
          Serial.println("movement - user OK, reset");
          setState(S_IDLE, now);
        }
        else if ((uint32_t)(now - stateSince) >= INACTIVITY_MS) {
          startAlert("FALL",
                     "[4] INACTIVE 3 s -> FALL ALERT (press the button or send CANCEL to stop)",
                     now);
        }

        break;
      }

      default:
        break;
    }
  }

  // ---- Alert handling / normal output ----
  switch (state) {

    case S_ALERT: {

      uint32_t elapsed = now - stateSince;

      emergencyPattern(elapsed);

      // Reminder how to cancel, once, part-way through the countdown.
      if (!alertReminded && elapsed >= ALERT_REMIND_MS) {
        alertReminded = true;
        voiceSay(V_REMIND, PRIO_ALERT);
      }

      // Alarm: a double beep at the start of every second, lined up with the motor bursts.
      // The spoken message goes first; the beeps wait until the speaker is free.
      uint32_t sec = elapsed / 1000UL;
      if (sec != alertBeepSec && !audioIsBusy(now)) {
        alertBeepSec = sec;
        audioPlay(2000, 150, AUDIO_ALERT_VOLUME_PCT);
        audioPlay(0, 150);
        audioPlay(2000, 150, AUDIO_ALERT_VOLUME_PCT);
      }

      if (btnCancel || appCancel) {
        Serial.println("CANCELLED by user - nothing sent");

        char evt[40];
        snprintf(evt, sizeof(evt), "ALERT_CANCELLED,%s", alertCode);
        finishAlert(evt, now);
        audioClear();
        voiceSay(V_CANCELLED, PRIO_ALERT);
      }
      else if (elapsed >= CANCEL_WINDOW_MS) {
        outputsOff();

        // PIN_CAMERA stays HIGH: the ESP32-CAM keeps streaming until the alert ends.

        char loc[48];
        fillLoc(loc, sizeof(loc));

        Serial.print(">>> ALERT CONFIRMED: ");
        Serial.println(alertCode);
        printLocation();
        Serial.println();

        appSend("ALERT_CONFIRMED,%s,%s", alertCode, loc);

        audioClear();
        voiceSay(V_SENT, PRIO_ALERT);

        setState(S_SENT, now);
      }

      break;
    }

    case S_SENT:

      if (btnCancel || appCancel || (uint32_t)(now - stateSince) > ALERT_HOLD_MS) {
        finishAlert("ALERT_END", now);
        audioClear();
        voiceSay(V_ALERT_END, PRIO_ALERT);
      }

      break;

    default: {

      hapticProximity(nearestObstacle(), now);

      if (state == S_IDLE) gpsVoice();

      break;
    }
  }

  // ---- Debug + periodic GPS to the app ----
  if (monLevel > 0) {
    monitorUpdate(now);          // dashboard: all inputs and outputs, in every state
  }
  else if (state == S_IDLE && (uint32_t)(now - lastDebug) >= 500) {
    lastDebug = now;             // dashboard off: the original one-line telemetry
    printTelemetry();
  }

  if (hasFix() && (uint32_t)(now - lastGpsSend) >= 10000) {
    lastGpsSend = now;
    appSend("GPS,%.5f,%.5f", gpsLat, gpsLon);
  }
}