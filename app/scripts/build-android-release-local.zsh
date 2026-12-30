#!/bin/zsh
set -euo pipefail

VERSION=${1:-}
BUILD_NUMBER=${2:-}
OUTPUT_DIRECTORY=${3:-}
if [[ ! "$VERSION" =~ '^[0-9]+\.[0-9]+\.[0-9]+$' ]] || \
	[[ ! "$BUILD_NUMBER" =~ '^[1-9][0-9]*$' ]] || \
	[[ -z "$OUTPUT_DIRECTORY" ]]; then
	print -u2 'usage: build-android-release-local.zsh <version> <buildNumber> <outputDir>'
	exit 2
fi

SCRIPT_DIRECTORY=${0:A:h}
APP_DIRECTORY=${SCRIPT_DIRECTORY:h}
ANDROID_DIRECTORY="$APP_DIRECTORY/android"
REPOSITORY_DIRECTORY=${APP_DIRECTORY:h}
OUTPUT_DIRECTORY=${OUTPUT_DIRECTORY:A}
LOCAL_ANDROID_KEYSTORE=${LOCAL_ANDROID_KEYSTORE:-$HOME/.keys/android/bahnsparer-release.jks}
LOCAL_ANDROID_KEYSTORE_PROPERTIES=${LOCAL_ANDROID_KEYSTORE_PROPERTIES:-$HOME/.keys/android/keystore.properties}
ANDROID_HOME=${ANDROID_HOME:-$HOME/Library/Android/sdk}
JAVA_HOME=${JAVA_HOME:-/opt/homebrew/opt/openjdk@21/libexec/openjdk.jdk/Contents/Home}
LOCAL_RELEASE_TEMP_DIRECTORY=$(mktemp -d "${TMPDIR:-/tmp}/bahnsparer-android-release.XXXXXX")
TARGET_PROPERTIES="$ANDROID_DIRECTORY/keystore.properties"

cleanup() {
	rm -f "$TARGET_PROPERTIES"
	rm -rf "$LOCAL_RELEASE_TEMP_DIRECTORY"
}
trap cleanup EXIT INT TERM

for required in "$LOCAL_ANDROID_KEYSTORE" "$LOCAL_ANDROID_KEYSTORE_PROPERTIES"; do
	[[ -s "$required" ]] || { print -u2 "missing local Android signing input: $required"; exit 1; }
done
mkdir -p "$OUTPUT_DIRECTORY"

node --input-type=module - "$LOCAL_ANDROID_KEYSTORE_PROPERTIES" "$TARGET_PROPERTIES" "$LOCAL_ANDROID_KEYSTORE" <<'NODE'
import { readFileSync, writeFileSync } from 'node:fs'
const [source, target, keystore] = process.argv.slice(2)
const lines = readFileSync(source, 'utf8').replaceAll('\r\n', '\n').split('\n')
const keys = new Set(lines.filter(Boolean).map(line => line.slice(0, line.indexOf('='))))
for (const key of ['storeFile', 'storePassword', 'keyAlias', 'keyPassword']) {
	if (!keys.has(key)) throw new Error(`Android signing properties are missing ${key}`)
}
writeFileSync(target, lines
	.map(line => line.startsWith('storeFile=') ? `storeFile=${keystore}` : line)
	.join('\n'), { mode: 0o600 })
NODE

(
	cd "$APP_DIRECTORY"
	npm run sync
)
# Build the direct APK without Google Play Services (the default FOSS build),
# then build the Play Store AAB with -PplayStore=true for native In-App Review.
(
	cd "$ANDROID_DIRECTORY"
	./gradlew :app:assembleRelease --no-daemon \
		-PversionName="$VERSION" \
		-PversionCode="$BUILD_NUMBER"
)

RAW_APK="$ANDROID_DIRECTORY/app/build/outputs/apk/release/app-release.apk"
[[ -s "$RAW_APK" ]] || { print -u2 'Android direct APK output is missing'; exit 1; }
APK="$LOCAL_RELEASE_TEMP_DIRECTORY/app-release.apk"
cp "$RAW_APK" "$APK"

(
	cd "$ANDROID_DIRECTORY"
	./gradlew :app:bundleRelease --no-daemon \
		-PplayStore=true \
		-PversionName="$VERSION" \
		-PversionCode="$BUILD_NUMBER"
)

AAB="$ANDROID_DIRECTORY/app/build/outputs/bundle/release/app-release.aab"
[[ -s "$APK" && -s "$AAB" ]] || { print -u2 'Android release outputs are incomplete'; exit 1; }

EXPECTED_CERT_LOWER=a3d1cd3c8246348312000fdfea73a5d530f3bdf45326385e57ba4302cf7405b0
EXPECTED_CERT_COLON=A3:D1:CD:3C:82:46:34:83:12:00:0F:DF:EA:73:A5:D5:30:F3:BD:F4:53:26:38:5E:57:BA:43:02:CF:74:05:B0
keytool -printcert -jarfile "$APK" | grep -m1 'Owner:' | grep -q 'CN=Bahnsparer'
keytool -printcert -jarfile "$AAB" | grep -m1 'Owner:' | grep -q 'CN=Bahnsparer'
keytool -printcert -jarfile "$AAB" | grep -q "SHA256: $EXPECTED_CERT_COLON"
APKSIGNER=$(find "$ANDROID_HOME/build-tools" -name apksigner -type f | sort -V | tail -1)
"$APKSIGNER" verify --verbose --print-certs "$APK" > "$LOCAL_RELEASE_TEMP_DIRECTORY/apksigner.txt"
grep -q 'v2 scheme (APK Signature Scheme v2): true' "$LOCAL_RELEASE_TEMP_DIRECTORY/apksigner.txt"
grep -q 'v3 scheme (APK Signature Scheme v3): true' "$LOCAL_RELEASE_TEMP_DIRECTORY/apksigner.txt"
grep -qi "certificate SHA-256 digest: $EXPECTED_CERT_LOWER" "$LOCAL_RELEASE_TEMP_DIRECTORY/apksigner.txt"

APKANALYZER=$(find "$ANDROID_HOME" -path '*/bin/apkanalyzer' -type f | head -1)
DEXDUMP=$(find "$ANDROID_HOME/build-tools" -name dexdump -type f | sort -V | tail -1)
ZIPALIGN=$(find "$ANDROID_HOME/build-tools" -name zipalign -type f | sort -V | tail -1)
OBJDUMP=$(command -v objdump)
[[ -n "$APKANALYZER" && -n "$DEXDUMP" && -n "$ZIPALIGN" && -n "$OBJDUMP" ]]
[[ "$("$APKANALYZER" manifest debuggable "$APK")" == 'false' ]]
"$ZIPALIGN" -c -P 16 4 "$APK"
node "$APP_DIRECTORY/scripts/verify-android-release.mjs" classes \
	--apkanalyzer "$APKANALYZER" \
	--dexdump "$DEXDUMP" \
	--objdump "$OBJDUMP" \
	--runtime-aar "$APP_DIRECTORY/node_modules/@capacitor/background-runner/android/src/main/libs/android-js-engine-release.aar" \
	--release-apk "$APK" \
	--release-aab "$AAB" \
	--expect-play-review true

if unzip -Z1 "$APK" | grep -Eq '\.(map|ts|tsx|java|kt|jks|keystore)$|(^|/)\.env($|\.)|keystore\.properties|google-services\.json'; then
	print -u2 'Android package contains source or credential material'
	exit 1
fi
mkdir "$LOCAL_RELEASE_TEMP_DIRECTORY/apk-scan"
unzip -oq "$APK" -d "$LOCAL_RELEASE_TEMP_DIRECTORY/apk-scan"
trivy fs --scanners secret --exit-code 1 --quiet "$LOCAL_RELEASE_TEMP_DIRECTORY/apk-scan"

cp "$APK" "$OUTPUT_DIRECTORY/Bahnsparer-$VERSION-android.apk"
cp "$AAB" "$OUTPUT_DIRECTORY/Bahnsparer-$VERSION-android.aab"
print "Android $VERSION ($BUILD_NUMBER) built and verified locally."
