# TATA LINK Android app — first version

The native Android client is in `android/`.

## Build
The GitHub Actions workflow `.github/workflows/android-apk.yml` builds a debug APK on pushes that change the Android project and uploads it as the `tata-link-android-debug` artifact.

To build locally with Android SDK and JDK 17:
```sh
cd android
gradle assembleDebug
```

APK output: `android/app/build/outputs/apk/debug/app-debug.apk`

## Pairing
1. Install the app on a device.
2. Enter the HTTPS server URL and a device name.
3. Enter the private pairing code and press the pairing button intentionally.
4. Install and pair the second device separately with the same private pairing code.
5. Refresh device status. Each installation can unpair itself.

The app stores only its own device token and ID in Android private app preferences. The pairing code is cleared after pairing and is not persisted. Unpair removes this app's local session.

## Current scope
This version performs user-initiated pairing, authenticated device-list requests and self-unpair. It does not implement screen/audio capture, file transfer, accessibility control, remote input, or hidden background operation. The server keeps its device registry in memory, so restarting the server clears the current paired-device list.
