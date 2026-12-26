**Version 1.3** • See [voice setup](../VOICE.md) for the hands-free wearer mode, microphone permission, and encrypted session restoration.

# Android Studio

Open this android directory in Android Studio with SDK Platform 35, build tools 35, JDK 17 and Gradle 8.9. Use a current Android System WebView on API 26 or above. Sync and Run or run the wrapper.

```sh
./gradlew :app:assembleDebug
adb install -r app/build/outputs/apk/debug/app-debug.apk
adb reverse tcp:8080 tcp:8080
```

On Windows use gradlew.bat. The debug key is not in this repository. A build made without it uses your own Android debug key, so uninstall Nour before installing it. For release use Android Studio Generate Signed Bundle / APK and keep the signing key private.

The first screen asks for wearer or guide mode. Its settings button takes a trusted bare HTTPS origin without a path. USB reverse uses http://127.0.0.1:8080 and an emulator can use http://10.0.2.2:8080. Those are the only HTTP exceptions. Remove them from res/xml/security.xml for distribution. The origin is remembered. Passwords and account tokens are not persisted. Use the latest system WebView, English and Arabic speech packs and a speech recognition activity. GPS needs location permission. Speech uses the external recognition intent. The system picker grants access only to the selected image. Hands-free mode uses Android SpeechRecognizer and the glasses ESP32-CAM.

## Optional Firebase variant

Register org.nour.app in the Firebase project used by the backend. Put its Android google-services.json in android/app and rebuild with Gradle. This activates the push source directory, Google Services plugin, Firebase Messaging, receiver manifest and token registration. Keep service account credentials exclusively on the server. Grant notifications and enable the SOS channel. Sign in as a guide again if a token rotates. The notification opens Nour. Sign in as necessary and acknowledge on the dashboard. A receipt or notification alone never acknowledges the incident. Test on a Play Services device with the screen locked and check power restrictions. The included debug APK omits Firebase and requires a foreground dashboard.
