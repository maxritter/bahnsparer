# Building Bahnsparer from source

Bahnsparer shares one React + TypeScript application under [`app/`](../app/). Capacitor wraps it for Android and iOS, and Electron wraps the same renderer for macOS, Windows and Linux.

## Prerequisites

- **Node.js 22** (pinned in [`.nvmrc`](../.nvmrc)) and **npm**
- **Android APK:** JDK 21 and Android SDK (compile/target API 36, min API 24) with `ANDROID_HOME` set
- **iOS:** macOS, Xcode 16+ and CocoaPods (`brew install cocoapods` or `gem install cocoapods`)
- **Desktop:** Node.js 22 on macOS, Windows or Linux

## 1. Install dependencies

```bash
git clone https://github.com/maxritter/bahnsparer.git
cd bahnsparer/app
npm install
```

> `npm install` runs a `postinstall` script that patches `@capacitor/background-runner` and `@capacitor/android` inside `node_modules/`. Do not pass `--ignore-scripts`.

## 2. Browser development

```bash
cd app
npm run dev
```

A browser cannot call Deutsche Bahn endpoints directly because of CORS. During development, Vite starts a local allowlisted relay automatically so searches work in the browser.

## 3. Android APK

Ensure **JDK 21** (`java -version`) and the Android SDK (`ANDROID_HOME`) are active, then build the web bundle, sync Capacitor and compile the APK:

```bash
cd app
npm run sync
cd android
./gradlew assembleDebug
```

The debug APK is written to:

```text
app/android/app/build/outputs/apk/debug/app-debug.apk
```

To install directly on a connected Android device or running emulator:

```bash
cd app/android
./gradlew installDebug
```

### Signed Android release APK

1. Generate your own keystore outside Git:
   ```bash
   keytool -genkeypair -v -keystore app/android/keystore/release.jks \
     -alias bahnsparer -keyalg RSA -keysize 4096 -validity 10000
   ```
2. Create `app/android/keystore.properties` (already gitignored) with four keys: `storeFile` (`keystore/release.jks`), `keyAlias` (`bahnsparer`), `storePassword` and `keyPassword` set to the credentials you chose above.
3. Build the release APK:
   ```bash
   cd app
   npm run sync
   cd android
   ./gradlew assembleRelease -PversionName=1.28.2 -PversionCode=12802
   ```
   Output: `app/android/app/build/outputs/apk/release/app-release.apk`. Without `keystore.properties`, Gradle produces an unsigned release APK.

## 4. iOS (Simulator and Device)

Requires macOS with Xcode and CocoaPods:

```bash
cd app
npm run sync:ios
cd ios/App
pod install
open App.xcworkspace
```

In Xcode:

1. Select the **App** target and open **Signing & Capabilities**.
2. Choose your own Apple Developer **Team** (a free personal team works for sideloading on your own device).
3. Change **Bundle Identifier** from `de.bahnsparer.app` to a unique reverse-DNS identifier you control (for example `com.example.bahnsparer`). If you use a free personal team, also remove the **iCloud** capability.
4. Select a Simulator or your connected iPhone/iPad and press **Run** (`Cmd+R`).

To build for the iOS Simulator from the command line without signing:

```bash
xcodebuild -workspace app/ios/App/App.xcworkspace \
  -scheme App -configuration Debug -sdk iphonesimulator \
  CODE_SIGNING_ALLOWED=NO build
```

## 5. Desktop (macOS, Windows, Linux)

From `app/`:

```bash
# Run the desktop app in Electron during development
npm run desktop:dev

# Build an unpacked desktop app for your current OS
npm run desktop:pack

# Build an installer/package (.dmg on macOS, .exe on Windows, .AppImage on Linux)
npm run desktop:dist
```

Packaged outputs are written to `app/desktop-release/`. For macOS Developer ID signing, notarization, Electron fuse hardening and auto-update metadata, see [`docs/desktop.md`](desktop.md).

## 6. Tests and verification

```bash
# App: patches, TypeScript, translations, WCAG contrast, unit tests and browser layout suite
cd app
npm run check

# Two-pass production build (web bundle + dist/runners/background.js)
npm run build

# Electron main-process security and desktop runtime tests
npm run test:desktop

# Browser end-to-end tests (Playwright)
npx playwright install chromium
npm run test:e2e:browser

# Punctuality and reliability Python unit tests (from repo root)
python3 -m unittest scripts/test-ml-safe-run.py scripts/test-check-model-refresh.py scripts/test-clean-ml-data.py scripts/test-generate-model-facts.py scripts/test-record-arrival-audit.py
```

Full ML model tests additionally require the pinned Python environment in [`scripts/score-model-requirements.lock`](../scripts/score-model-requirements.lock).

## 7. Architecture boundaries

- `app/npm run build` runs Vite twice. The second pass emits `dist/runners/background.js`; a single-pass build ships a stale or missing Background Runner.
- Code imported by `app/src/runner/background.ts` runs inside a separate JavaScript engine without DOM APIs. Keep shared modules free of browser-only globals.
- Capacitor routes operator calls through the native HTTP stack (and Chromium's Cronet engine on Android); Electron routes them through an allowlisted main-process transport with sandboxed, context-isolated renderers.
- Mobile background price checks are opportunistic: Android WorkManager and iOS BGTaskScheduler decide when background work runs, so the UI never promises a fixed check interval.
- Partial or unknown fares never win price comparisons, and a missing recorded arrival stays marked as unknown.
