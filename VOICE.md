# Nour wearer mode • نور

**Version 1.7** • One Nour icon. It asks “glasses or guide?” first. Say **Glasses** for the speech mode described here. The camera is always the ESP32-CAM on the glasses. See [IRIS-SETUP.md](IRIS-SETUP.md) to set its address.

## Quick start on Windows

1. Keep the current Nour-Gemini server running for a quick demo. If starting from scratch, use Start-Nour.cmd in this folder. In the editor put your key after GEMINI_API_KEY=, save, close and continue. Run only one server on port 8080. Use this updated server for spoken email sign-in. Do not publish the demo server or share backend/.env.
2. With one phone already connected through ADB, double-click Install-Voice.cmd. It installs Nour-Iris.apk and restores reverse forwarding. Version 1.3 uses a new signing key, so the script offers to remove an older Nour first, which clears its saved settings. The same Wi-Fi and backend requirements apply. Reapply adb reverse tcp:8080 tcp:8080 after a disconnect. The phone should reach http://127.0.0.1:8080/health.
3. Open **Nour** and answer **Glasses** by voice or touch. The dark screen in wearer mode is intentional. Grant microphone permission, and location or Nearby devices when requested. Android handles permission dialogs. Use TalkBack, Voice Access or assisted setup if needed. The first screen also has **Glasses and server settings** for the camera IP and optional glasses label. Signing in as a wearer from guide mode also switches to speech mode.
4. Wait for the prompt and short vibration. Say **Start demo** for a temporary test account, then **Describe scene**. Point the glasses at a non-sensitive object. If the glasses camera is off or its address is missing, Nour says so. It does not fall back to the phone camera. Gemini vision, reading and assistant require working provider credentials and quota.
5. A returning wearer who did not sign out is signed back in, without the mode question, using an encrypted refresh token kept on that Android device. Say Sign out to remove it. It acts at once and return to the question. Restarting the demo server clears demo accounts. If expired, say Start demo again. Android speech packs, a recognition service and a working text-to-speech engine are required.
6. For a named email account say Sign in, dictate the email address. The demo server signs you in at once. A real server asks for six digits, which you can say in pieces, in a private place. The updated server sends a five-minute one-use code, printed in the terminal during simulation. The first successful code creates a wearer account with sharing off. Existing guide accounts cannot sign in here. Use the original sign-in form if you prefer a keyboard for credentials. To set a glasses key enter it in the optional field on the settings screen once. It is encrypted locally for this server. Do not share the phone with another account if it holds a private glasses key.

## Spoken commands

Wait for a short vibration before speaking. Recognition restarts after a reply or silence. There is no required wake word. Speak in the active language.

| English | Egyptian Arabic / Arabic |
|---|---|
| Arabic / English | عربي / إنجليزي |
| Start demo / Help | ابدأ التجربة / مساعدة |
| Describe scene / Identify objects | وصف المشهد / تحديد الأشياء |
| Read text / Pause / Continue / Repeat / Stop | اقرأ / توقف مؤقت / كمل / كرر / توقف |
| Ask followed by a question | اسأل ثم السؤال |
| Where am I / GPS off | أنا فين / أوقف الموقع |
| Guide status / Device status | حالة المرافق / حالة الجهاز |
| Pairing code / Check requests / Reject request | رمز الربط / طلبات الربط / رفض الطلب |
| Unlink | إلغاء الربط |
| Privacy / Share location / Stop sharing | الخصوصية / شارك الموقع / أوقف المشاركة |
| Share history / Hide history | شارك السجل / إخفاء السجل |
| SOS / Cancel / Alert status | نجدة / إلغاء / حالة التنبيه |
| Sign out / Change mode / Sleep | تسجيل الخروج / تغيير الوضع / نوم |
| Settings | الإعدادات |

Commands act at once, with no Confirm step. While the glasses are connected and their speaker works, only the glasses announce obstacles, so the phone keeps listening. Say Obstacle status to hear it on the phone. The demo server skips email and contact codes. A real server still asks for them. The guide redeems the pairing code, so give it only to someone you know. Say Check requests to approve the waiting guide, or Reject request to refuse. Say Unlink to remove a guide. Voice acceptance does not identify the speaker. Anyone nearby can issue commands, including SOS. Use a private controlled environment. Cancel can cancel active alerts. Simulation sends no external notifications.

## Operating limits

This implementation cycles Android SpeechRecognizer sessions while the app is in the foreground. It pauses while the phone speaks to prevent feedback. During OCR it listens between short chunks and continues on recognition timeout. It cannot guarantee interruption mid-sentence. Sleep exits the activity. Locking the screen or switching apps pauses listening. Recognition services may produce beeps, throttle repeated requests or require internet. The app prefers on-device recognition on supported Android versions and can fall back to the system service which may process audio remotely. Speech and camera inputs can contain personal data. Cloud commands send images or text to the configured AI provider. No physical navigation, medical or emergency reliability is established. Retain the physical cancel and SOS buttons on the glasses.

## Verification

44 backend tests passed with simulated external providers. Run (cd backend && npm test). In qa run npm ci, then node modes.js and node voice.js with Chromium installed. modes.js covers the mode question, guide interface, resume, sign-out and glasses-only camera. The latter checks the speech flow using synthetic transcripts, a mock phone bridge, sample JPEG, mock AI responses and a real local backend. It covers no visible controls, voice entry, reading, camera dispatch, privacy confirmation, alerts, language switching, session recovery and sleep. Android 35 tools compiled, packaged and verified the debug APK. No physical Android speech, camera, accessibility or live Gemini testing was performed. The Windows command files were prepared on Linux and require Windows verification.
