# Nour 1.3 + Project Iris • start here

There is one **Nour** icon. It first asks, aloud and on screen, whether you are the **glasses wearer** or the **guide**. Guide opens the visual interface. Glasses wearer runs by speech until sign-out, then Nour asks again. Keep the wearer app in the foreground. Run the existing Gemini server and ADB reverse as before. No API keys or passwords go in the Android app. Pictures come only from the ESP32-CAM on the glasses, on request. The app never uses the phone camera and does not ask for that permission. The microphone used for speech recognition is on the phone.

## Quickest route with a working original main controller

1. Leave the original main board in place if it is already running and advertising Iris-Glasses. Pair **Iris-Glasses** once under Samsung Settings → Connections → Bluetooth. This is a separate pairing from ADB. Disconnect any Serial Bluetooth Terminal app. Only one bonded board named Iris-Glasses should be present.
2. Use the bundled standalone Wi-Fi camera sketch described below. Keep your phone, computer and ESP32-CAM on a trusted private network that allows devices to communicate. Use 2.4 GHz for the ESP32-CAM. If the laptop needs ADB over USB instead, run adb reverse tcp:8080 tcp:8080 again after connecting.
3. Install Nour-Iris.apk. Version 1.3 has a new signing key, so uninstall any earlier Nour first. This clears its saved settings. Later builds signed with the same key install as updates. If using the whole project on Windows, Install-Voice.cmd uses the ADB location previously configured for this project. The backend must be running separately. Keep the old Gemini backend if already configured. For a fresh backend use Start-Nour.cmd in the extracted project and save the key privately. Only one server should use port 8080.
4. Launch **Nour** and tap **Glasses and server settings**. Keep the server at http://127.0.0.1:8080 with ADB reverse. Leave the sg1 label blank. Check **Iris-Glasses • Bluetooth Classic controller**. Put the camera’s IPv4 address in **Iris ESP32-CAM IP**. Press **Test Iris camera**. Verify the picture comes from the glasses by pointing them at a known object. Tap **Save**.
5. When Nour asks who is using it, say “Glasses” or tap **Glasses wearer**. Say “Start demo” if asked to sign in. Grant the Nearby devices and microphone permissions. Wait for the listening vibration. Say “Device status”, “Test speaker”, “Check camera”, then “Describe scene”. The main board should beep for the speaker test. The camera test only checks image reception. Description, identification and OCR require a working AI provider.
6. To change the camera IP or server later, say “Settings” in wearer mode, or use the button on the first screen. A wearer who has not signed out goes straight back to speech when Nour reopens. Say “Sign out” to get the question again.

## Camera firmware • AI Thinker ESP32-CAM with OV2640

- Open firmware/IrisCamera/IrisCamera.ino in Arduino IDE. Install **esp32 by Espressif Systems 3.0.7**. Choose **AI Thinker ESP32-CAM** and the correct serial port. Edit HOTSPOT_SSID and HOTSPOT_PASS for your private Wi-Fi. Upload to the camera board only. Follow the board manufacturer's flashing and power instructions. Back up your previous firmware first.
- Leave USE_ENABLE_PIN=false for normal on-demand use. In this mode the camera Wi-Fi remains on while powered, independent of GPIO13. Open Serial Monitor at 115200 after reboot and look for **Nour camera IP**. Copy only the numbers, for example 192.168.1.42. A missing IP usually means Wi-Fi association failed. There is no automatic fallback AP in the supplied revision. Reserve a DHCP address or update Nour after IP changes.
- The separate grayscale sketch in the conversation only produces USB text. Flashing it overwrites the Wi-Fi sketch. The bundled sketch combines MJPEG with an optional text preview. Send lowercase p through Serial Monitor to toggle it. Leave the preview off for normal operation.
- The original streaming sketch is also compatible at http://CAMERA_IP/ while GPIO13 is HIGH. The original main controller raises it only during an emergency. Do not trigger SOS for a camera test. Use the bundled always-on camera setting, or the updated controller's wake feature below.
- Optional gated operation requires the board team to verify the enable line, common reference and power. Set USE_ENABLE_PIN=true. With the updated main board, say “Wake camera”, wait for the IP, then “Check camera”. A camera request also asks the board to wake the camera for 40 seconds. The app retries briefly during Wi-Fi association. If the IP is unknown, first send CAMERA in the updated main board's Serial Monitor. Do not type commands into the camera board except p. Prefer a DHCP reservation.
- Close any browser stream before testing in Nour. The ESP HTTP server processes one long-running stream handler. The application opens GET / on port 80, skips the first potentially old JPEG, reads the next one and closes the socket. Only configured private IPv4 addresses are accepted. This camera endpoint lacks authentication and encryption. Never expose it to public networks or forward its port.

## Wi-Fi option for both boards

Use this option to operate without Bluetooth, or if the controller has not yet been programmed. The controller source is based on the supplied main sketch. The original upload lacked voice_clips.h. The replacement header contains locally synthesized English eSpeak prompts. The delivery prompt now says to check the phone. The optional generator requires espeak and ffmpeg. The generated header is already included.

1. Install **WebSockets by Markus Sattler (Links2004) version 2.6.1** in Arduino Library Manager. Open firmware/project_iris_wifi/project_iris_wifi.ino with its sibling IrisLink.h and voice_clips.h. Choose **ESP32 Dev Module**, core **3.0.7**, and **Huge APP** partition scheme for the DevKitC WROOM-32. Confirm actual flash capacity and back up before changing partitions.
2. In IrisLink.h keep IRIS_WIFI set to 1 and edit IRIS_SSID, IRIS_PASSWORD and PHONE_IP. PHONE_IP is the phone's current Wi-Fi IPv4 address with no port. It is distinct from the camera IP, laptop IP, 127.0.0.1 and the ADB port. Use a DHCP reservation to avoid reflashing when the phone changes address.
3. Upload to the main board only. At 115200 baud send LABEL with a newline in the main board Serial Monitor. Save the entire sg1 line privately. It contains a per-device secret generated on the board. Never send it in a screenshot. Clearing controller NVS changes the key.
4. In **Glasses and server settings**, leave the Bluetooth Classic checkbox **unchecked**. Enter that sg1 line in the optional glasses label field. Enter the camera IP separately. Test the camera and tap Save. Say “Glasses”, then sign in or say “Start demo”. Allow several seconds for the controller to connect to the phone on TCP 8765. Say “Test speaker” and “Device status”. The Bluetooth checkbox overrides the Wi-Fi main receiver.
5. For Bluetooth Classic with the updated sketch instead, change IRIS_WIFI to 0 before compiling. Pair as in the quick route. No controller Wi-Fi settings are used in that mode. The camera still uses Wi-Fi.

## What the connection does

| Voice prompt | Operation |
|---|---|
| Connect glasses / اتصال بالنظارة | Retry paired board or start Wi-Fi receiver |
| Test speaker / اختبار السماعة | Ask the main board to play BEEP |
| Device status / حالة الجهاز | Speak link, camera and GPS status. Battery may be unknown |
| Obstacle status / حالة العوائق | Speak latest local distance warning |
| Where am I / أنا فين | Request LOC. If necessary, allow phone location and ask again |
| Wake camera / شغل الكاميرا | Request CAMERA from the updated controller |
| Check camera / اختبار الكاميرا | Test a fresh image locally and select Iris |
| Settings / الإعدادات | Open the camera IP and server screen |
| Change mode / تغيير الوضع | Sign out and ask wearer or guide again |
| Describe scene, Identify objects, Read text | Capture and send a single picture to the configured AI |
| SOS / نجدة | Request the Iris countdown if linked. Otherwise use the existing phone SOS path |
| Cancel / إلغاء | Request cancellation. Listen for confirmation |

The original controller's microphone measures loudness. It does not transmit PCM. Its speaker accepts built-in clips and beeps. AI speech uses the phone audio output. Battery percentage is not present in the Iris lines. GPS accuracy in meters remains unknown. Camera status means a recent successful frame, not continuous streaming.

The app interprets STATUS, GPS, LOC, WARN, ALERT, ALERT_CANCELLED, ALERT_CONFIRMED and ALERT_END. The revised sketch adds BUTTON,SINGLE in idle and for manual cancellation of a confirmed alarm. It keeps the main board’s 600 ms double-press window and 20-second countdown. ALERT alone does not submit an emergency. ALERT_CONFIRMED maps FALL to possible fall, and SHOUT, SOS_BTN or APP_SOS to SOS. ALERT_END only ends the local alarm because it also occurs automatically. A repeated confirmation is suppressed. The original firmware does not distinguish a manual end from timeout or report a lone idle press. The phone cannot recover an alert missed while disconnected.

In Wi-Fi mode, the existing /main protocol adds a board-generated irisNonce and a welcome proof over its decoded 16-byte nonce followed by ASCII phone using HMAC-SHA256 with the device key. CSV lines use {"t":"iris","line":"STATUS,115,70,1000,0,0,5,0,1,IDLE"}. Commands use {"t":"iris_command","cmd":"BEEP"}. Use a private isolated LAN. The handshake authenticates the peers but the stream is not encrypted. Bluetooth mode uses the bonded Classic RFCOMM SPP service, not BLE.

## Verification and limits

See docs/evidence/iris. Arduino CLI compiled the camera, Wi-Fi controller and Bluetooth controller with core 3.0.7. Android SDK 35 compiled the APK and signature verification passed. Java tests covered chunked MJPEG, frame freshness, truncated input and private addresses. A desktop WebSocket client tested the receiver handshake and CSV delivery. Chromium tests injected mock native events for the two transports, including GPS age, obstacles, beeps, countdown, cancellation, duplicate confirmation, camera failure and recovery. AI replies and speech were simulated. No physical boards or Android handset were attached. These tests cannot verify actual optics, wiring, radio timing, emergency delivery, microphone accuracy or reliability.

Do not treat pin comments as electrical approval. Have the hardware team confirm voltage levels, HC-SR04 ECHO protection, camera power, GPIO4/GPIO13 availability, motor driver and common ground before wiring. Demo mode does not deliver real external alerts. Test on a bench. Do not rely on this build for mobility safety or emergency response.
