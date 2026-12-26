# Project Iris: Smart Glasses for Blind and Visually Impaired People

Smart glasses built around two ESP32 boards, with an Android app called **Nour**. The glasses warn the wearer about obstacles, falls and shouting. The wearer uses the app by voice, in English or Arabic, and a guide can see their location and receive alerts.

<p>
  <img src="docs/images/mode-question.png" width="240" alt="First screen asking who is using Nour">
  <img src="docs/images/guide-dashboard.png" width="240" alt="Guide dashboard">
</p>

> **Prototype.** This is a university project, not a certified safety device. Don't rely on it to walk, cross roads or call for help. In demo mode alerts reach the guide's screen, but no real SMS is sent.

## Features

| Glasses wearer (voice) | Guide (screen) |
|---|---|
| Obstacle warnings by speech and vibration | Wearer's location and routes |
| Describe a scene, identify objects, read text | Live emergency alerts |
| "Where am I" and spoken questions | Emergency contacts |
| SOS button, fall and shout detection | Linking by pairing code, approved by the wearer |

## How it works

```mermaid
flowchart LR
  S[Sensors] --> M[Main ESP32]
  M -->|speech and vibration| W[Wearer]
  M <-->|Bluetooth| P[Nour app]
  C[ESP32-CAM] -->|Wi-Fi photo on request| P
  P <--> B[Node.js server]
  B <--> G[Gemini AI]
  B --> D[Guide screen]
```

Obstacle, fall and shout detection run on the main ESP32, so they work without the phone or internet.

## Hardware and wiring

Main board: ESP32 DevKitC V4 (WROOM-32). Camera board: AI Thinker ESP32-CAM (OV2640).

| Part | Main ESP32 pin |
|---|---|
| HC-SR04 ultrasonic | TRIG 25, ECHO 26 (through a 1k/2k divider) |
| Sharp GP2Y0A21 IR | 34 |
| MAX4466 microphone | 35 |
| MPU6050 motion sensor | SDA 21, SCL 22 |
| GPS module TX | 16 |
| MAX98357A amplifier | BCLK 14, LRC 32, DIN 13 |
| Vibration motor (through a transistor) | 18 |
| Push button | 27 to GND |
| Camera enable (optional) | 4 to ESP32-CAM GPIO13 |

Power the camera from its own 5V supply. Join the grounds if you wire the camera enable pin.

## Run it

You need Windows, [Node.js](https://nodejs.org) 22.13 or newer, [Android platform-tools](https://developer.android.com/tools/releases/platform-tools), Arduino IDE with **esp32 by Espressif 3.0.7**, and an Android 8+ phone.

### 1. Main ESP32

Open `firmware/project_iris_bluetooth/project_iris_bluetooth.ino`. Choose **ESP32 Dev Module** and the **Huge APP** partition scheme, then upload. The settings at the top can turn off shout detection or a faulty IR sensor.

### 2. ESP32-CAM

Open `firmware/IrisCamera/IrisCamera.ino` and enter your 2.4 GHz Wi-Fi name and password. Choose **AI Thinker ESP32-CAM**, then upload. Note the `Nour camera IP` shown in Serial Monitor at 115200. Don't commit your password.

### 3. Server

Double-click `Start-Nour.cmd` and paste your own Google AI Studio key when Notepad opens. The key is saved in `backend/.env`, which Git ignores. On other systems, run `node backend/demo.js`.

### 4. Phone

Turn on USB debugging, connect the phone, and run:

```
adb install -r Nour-Iris.apk
adb reverse tcp:8080 tcp:8080
```

Pair **Iris-Glasses** in the phone's Bluetooth settings. Open Nour, tap **Glasses and server settings**, enter the camera IP, tick **Iris-Glasses** and save. Then say **"Glasses"** and **"Start demo"**.

### 5. Guide

Open `http://127.0.0.1:8080` on the computer and register as **Guide**. The wearer says **"Pairing code"**, the guide enters it under **Links**, and the wearer says **"Check requests"**.

## Project structure

| Folder | Contents |
|---|---|
| `firmware/project_iris_bluetooth` | Main controller, Bluetooth version (used in our demo) |
| `firmware/project_iris_wifi` | Main controller with an optional Wi-Fi link |
| `firmware/IrisCamera` | ESP32-CAM sketch |
| `android` | Nour app source |
| `backend` | Node.js server and tests |
| `qa` | Browser tests with simulated speech, camera and AI |
| `docs` | [Architecture](docs/ARCHITECTURE.md), [API](docs/API.md), [deployment](docs/DEPLOYMENT.md), [hardware protocol](docs/HARDWARE_INTEGRATION.md) |

More detail: [setup guide](IRIS-SETUP.md) and [voice commands](VOICE.md).

## Tests

```
cd backend
npm test
```

## Known limits

- AI features need internet and the server running on the computer.
- The demo server keeps accounts in memory, so a restart deletes them.
- The app's automated tests use simulated speech, camera and AI, not the real hardware.

## Team
- Sally Aboud
- Ahmed Amgad
- Abdallah Mahmoud
- Abdelrahman Elnahrawy
