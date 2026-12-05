#!/bin/sh

set -eu

SERIAL=$(adb devices | awk 'NR > 1 && $2 == "device" { print $1; exit }')
RELEASE_APK="$GITHUB_WORKSPACE/app/android/app/build/outputs/apk/release/app-release.apk"
STARTUP_ATTEMPTS=${STARTUP_ATTEMPTS:-10}

case "${1:-}" in
	fast)
		node "$GITHUB_WORKSPACE/app/scripts/verify-android-release.mjs" startup \
			--apk "$RELEASE_APK" \
			--serial "$SERIAL" \
			--expected-api 36 \
			--expected-abi x86_64 \
			--expected-page-size 16384 \
			--attempts 1
		;;
	legacy)
		node "$GITHUB_WORKSPACE/app/scripts/verify-android-release.mjs" startup \
			--apk "$RELEASE_APK" \
			--serial "$SERIAL" \
			--expected-api 24 \
			--expected-abi x86 \
			--expected-page-size 4096 \
			--attempts "$STARTUP_ATTEMPTS"
		;;
	current)
		PREVIOUS_APK="$RUNNER_TEMP/previous-public.apk"

		if [ "$IS_DRY_RUN" = 'true' ] && \
			[ "$RELEASE_VERSION_CODE" -le "$PREVIOUS_VERSION_CODE" ]; then
			echo 'Dry-run candidate is not an upgrade; exercising a clean install instead.'
			node "$GITHUB_WORKSPACE/app/scripts/verify-android-release.mjs" startup \
				--apk "$RELEASE_APK" \
				--serial "$SERIAL" \
				--expected-api 36 \
				--expected-abi x86_64 \
				--expected-page-size 16384 \
				--attempts "$STARTUP_ATTEMPTS"
		else
			# One launch initializes the public build's WebView and storage before
			# the in-place update. It is not a full user-data fixture.
			node "$GITHUB_WORKSPACE/app/scripts/verify-android-release.mjs" startup \
				--apk "$PREVIOUS_APK" \
				--serial "$SERIAL" \
				--expected-api 36 \
				--expected-abi x86_64 \
				--expected-page-size 16384 \
				--attempts 1
			adb -s "$SERIAL" install -r "$RELEASE_APK" | grep -qx 'Success'
			node "$GITHUB_WORKSPACE/app/scripts/verify-android-release.mjs" startup \
				--install existing \
				--serial "$SERIAL" \
				--expected-api 36 \
				--expected-abi x86_64 \
				--expected-page-size 16384 \
				--attempts "$STARTUP_ATTEMPTS"
		fi

		BUNDLETOOL="$RUNNER_TEMP/bundletool-all-1.18.3.jar"
		AAB="$GITHUB_WORKSPACE/app/android/app/build/outputs/bundle/release/app-release.aab"
		APKS="$RUNNER_TEMP/release-api36-16k.apks"
		ADB="$ANDROID_HOME/platform-tools/adb"
		TEST_KEYSTORE="$RUNNER_TEMP/bundletool-test.p12"
		TEST_PASSWORD=$(openssl rand -hex 24)

		keytool -genkeypair -noprompt \
			-storetype PKCS12 \
			-keystore "$TEST_KEYSTORE" \
			-storepass "$TEST_PASSWORD" \
			-keypass "$TEST_PASSWORD" \
			-alias bundletool-test \
			-keyalg RSA \
			-keysize 2048 \
			-validity 1 \
			-dname 'CN=Bundletool CI Test'

		java -jar "$BUNDLETOOL" build-apks \
			--bundle="$AAB" \
			--output="$APKS" \
			--mode=default \
			--connected-device \
			--device-id="$SERIAL" \
			--adb="$ADB" \
			--ks="$TEST_KEYSTORE" \
			--ks-key-alias=bundletool-test \
			--ks-pass="pass:$TEST_PASSWORD" \
			--key-pass="pass:$TEST_PASSWORD" \
			--overwrite

		unzip -Z1 "$APKS" | tee "$RUNNER_TEMP/aab-apk-set.txt"
		grep -qx 'splits/base-master.apk' "$RUNNER_TEMP/aab-apk-set.txt"
		grep -qx 'splits/base-x86_64.apk' "$RUNNER_TEMP/aab-apk-set.txt"

		# The universal APK and disposable split set intentionally use different
		# signers, so this must be a clean emulator install.
		adb -s "$SERIAL" uninstall de.bahnsparer.app | grep -qx 'Success'
		java -jar "$BUNDLETOOL" install-apks \
			--apks="$APKS" \
			--device-id="$SERIAL" \
			--adb="$ADB" \
			--timeout-millis=600000

		PACKAGE_PATHS=$(adb -s "$SERIAL" shell pm path de.bahnsparer.app | tr -d '\r')
		printf '%s\n' "$PACKAGE_PATHS"
		printf '%s\n' "$PACKAGE_PATHS" | grep -q '/base.apk$'
		printf '%s\n' "$PACKAGE_PATHS" | grep -q '/split_config.x86_64.apk$'

		node "$GITHUB_WORKSPACE/app/scripts/verify-android-release.mjs" startup \
			--install existing \
			--serial "$SERIAL" \
			--expected-api 36 \
			--expected-abi x86_64 \
			--expected-page-size 16384 \
			--attempts "$STARTUP_ATTEMPTS"
		;;
	*)
		echo 'Usage: exercise-android-release.sh fast|legacy|current' >&2
		exit 64
		;;
esac
