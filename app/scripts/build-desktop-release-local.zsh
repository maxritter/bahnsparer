#!/bin/zsh
set -euo pipefail

VERSION=${1:-}
OUTPUT_DIRECTORY=${2:-}
if [[ ! "$VERSION" =~ '^[0-9]+\.[0-9]+\.[0-9]+$' ]] || [[ -z "$OUTPUT_DIRECTORY" ]]; then
	print -u2 'usage: build-desktop-release-local.zsh <version> <outputDir>'
	exit 2
fi

SCRIPT_DIRECTORY=${0:A:h}
APP_DIRECTORY=${SCRIPT_DIRECTORY:h}
REPOSITORY_DIRECTORY=${APP_DIRECTORY:h}
OUTPUT_DIRECTORY=${OUTPUT_DIRECTORY:A}
ASC_KEY_ID=${ASC_KEY_ID:-}
ASC_ISSUER_ID=${ASC_ISSUER_ID:-}
ASC_KEY_PATH=${ASC_KEY_PATH:-}
LOCAL_DESKTOP_DOCKER_IMAGE=${LOCAL_DESKTOP_DOCKER_IMAGE:-electronuserland/builder:wine-chrome@sha256:e042935889a044728987d7e6bad7cffef13cc6bf64828e7678d8735f99ca0846}
LOCAL_LINUX_RUNTIME_IMAGE=${LOCAL_LINUX_RUNTIME_IMAGE:-bahnsparer-linux-x64-runtime:playwright-1.63.0}
LOCAL_WINDOWS_ARTIFACT_DIRECTORY=${LOCAL_WINDOWS_ARTIFACT_DIRECTORY:-}
DESKTOP_RELEASE_DIRECTORY="$APP_DIRECTORY/desktop-release"
NOTARY_STATE_PATH="$OUTPUT_DIRECTORY/state/macos-notary-state.json"
MAC_COMPLETE_PATH="$OUTPUT_DIRECTORY/state/macos-complete"
LOGIN_KEYCHAIN=$(security default-keychain -d user | tr -d ' "')

for value in "$ASC_KEY_ID" "$ASC_ISSUER_ID" "$ASC_KEY_PATH"; do
	[[ -n "$value" ]] || { print -u2 'ASC_KEY_ID, ASC_ISSUER_ID and ASC_KEY_PATH are required'; exit 1; }
done
[[ -s "$ASC_KEY_PATH" ]] || { print -u2 "missing App Store Connect key: $ASC_KEY_PATH"; exit 1; }
[[ -s "$LOGIN_KEYCHAIN" ]] || { print -u2 "missing login keychain: $LOGIN_KEYCHAIN"; exit 1; }
mkdir -p "$OUTPUT_DIRECTORY/state"

DMG="$OUTPUT_DIRECTORY/Bahnsparer-$VERSION-mac-universal.dmg"
MAC_ZIP="$OUTPUT_DIRECTORY/Bahnsparer-$VERSION-mac-universal.zip"
MAC_BLOCKMAP="$MAC_ZIP.blockmap"
MAC_CHANNEL="$OUTPUT_DIRECTORY/latest-mac.yml"
NOTARY_FLAGS=()

if [[ -e "$MAC_COMPLETE_PATH" ]]; then
	for required in "$DMG" "$MAC_ZIP" "$MAC_BLOCKMAP" "$MAC_CHANNEL"; do
		[[ -s "$required" ]] || { print -u2 "incomplete completed macOS set: $required"; exit 1; }
	done
	codesign --verify --strict --verbose=2 "$DMG"
	xcrun stapler validate "$DMG"
	node "$APP_DIRECTORY/scripts/verify-desktop-update-metadata.mjs" \
		"$VERSION" "$MAC_CHANNEL" "$MAC_ZIP" "$MAC_ZIP" "$DMG"
elif [[ -s "$NOTARY_STATE_PATH" ]]; then
	for required in "$DMG" "$MAC_ZIP" "$MAC_BLOCKMAP" "$MAC_CHANNEL"; do
		[[ -s "$required" ]] || { print -u2 "incomplete local macOS recovery set: $required"; exit 1; }
	done
	NOTARY_FLAGS=(--resume-only)
else
	rm -rf "$DESKTOP_RELEASE_DIRECTORY"
	(
		cd "$APP_DIRECTORY"
		CSC_NAME='Maximilian Ritter (T9RHL46525)' \
		CSC_KEYCHAIN="$LOGIN_KEYCHAIN" \
		APPLE_API_KEY="$ASC_KEY_PATH" \
		APPLE_API_KEY_ID="$ASC_KEY_ID" \
		APPLE_API_ISSUER="$ASC_ISSUER_ID" \
		APPLE_TEAM_ID=T9RHL46525 \
		npm run desktop:dist -- --mac --publish never \
			-c.forceCodeSigning=true \
			-c.mac.notarize=true \
			-c.mac.hardenedRuntime=true \
			-c.mac.entitlements=assets/entitlements.mac.plist \
			-c.mac.entitlementsInherit=assets/entitlements.mac.plist
	)

	MAC_APP=$(find "$DESKTOP_RELEASE_DIRECTORY" -maxdepth 3 -type d -name 'Bahnsparer.app' -print)
	[[ "$(print -r -- "$MAC_APP" | sed '/^$/d' | wc -l | tr -d ' ')" == 1 ]]
	MAC_EXECUTABLE="$MAC_APP/Contents/MacOS/Bahnsparer"
	node "$APP_DIRECTORY/scripts/check-electron-package.mjs" "$MAC_EXECUTABLE"
	(
		cd "$APP_DIRECTORY"
		BAHNSPARER_ELECTRON_EXECUTABLE="$MAC_EXECUTABLE" \
			npx vitest run --config vitest.electron.config.ts
	)
	codesign --verify --deep --strict --verbose=2 "$MAC_APP"
	xcrun stapler validate "$MAC_APP"

	SOURCE_DMG="$DESKTOP_RELEASE_DIRECTORY/Bahnsparer-$VERSION-mac-universal.dmg"
	SOURCE_MAC_ZIP="$DESKTOP_RELEASE_DIRECTORY/Bahnsparer-$VERSION-mac-universal.zip"
	SOURCE_MAC_BLOCKMAP="$SOURCE_MAC_ZIP.blockmap"
	SOURCE_MAC_CHANNEL="$DESKTOP_RELEASE_DIRECTORY/latest-mac.yml"
	for required in "$SOURCE_DMG" "$SOURCE_MAC_ZIP" "$SOURCE_MAC_BLOCKMAP" "$SOURCE_MAC_CHANNEL"; do
		[[ -s "$required" ]] || { print -u2 "missing macOS release output: $required"; exit 1; }
	done
	DMG_IDENTITY=$(security find-identity -v -p codesigning "$LOGIN_KEYCHAIN" | \
		awk '/Developer ID Application: Maximilian Ritter \(T9RHL46525\)/ { print $2; exit }')
	[[ "$DMG_IDENTITY" =~ '^[[:xdigit:]]{40}$' ]]
	codesign --force --timestamp --sign "$DMG_IDENTITY" --keychain "$LOGIN_KEYCHAIN" "$SOURCE_DMG"
	codesign --verify --strict --verbose=2 "$SOURCE_DMG"
	cp "$SOURCE_DMG" "$DMG"
	cp "$SOURCE_MAC_ZIP" "$MAC_ZIP"
	cp "$SOURCE_MAC_BLOCKMAP" "$MAC_BLOCKMAP"
	cp "$SOURCE_MAC_CHANNEL" "$MAC_CHANNEL"
fi

if [[ ! -e "$MAC_COMPLETE_PATH" ]]; then
	NOTARY_STATE_PATH="$NOTARY_STATE_PATH" \
	ASC_KEY_PATH="$ASC_KEY_PATH" \
	ASC_KEY_ID="$ASC_KEY_ID" \
	ASC_ISSUER_ID="$ASC_ISSUER_ID" \
		node "$APP_DIRECTORY/scripts/notarize-macos-artifact.mjs" "$DMG" "${NOTARY_FLAGS[@]}"
	xcrun stapler staple "$DMG"
	xcrun stapler validate "$DMG"
	spctl --assess --verbose=4 --type open --context context:primary-signature "$DMG"
	node "$APP_DIRECTORY/scripts/finalize-macos-update-metadata.mjs" \
		"$VERSION" "$DMG" "$MAC_ZIP" "$MAC_CHANNEL"
	rm -f "$NOTARY_STATE_PATH"
	print "macOS $VERSION complete" > "$MAC_COMPLETE_PATH"
fi

if [[ -n "$LOCAL_WINDOWS_ARTIFACT_DIRECTORY" ]]; then
	LOCAL_WINDOWS_ARTIFACT_DIRECTORY=${LOCAL_WINDOWS_ARTIFACT_DIRECTORY:A}
	[[ -d "$LOCAL_WINDOWS_ARTIFACT_DIRECTORY" ]] || {
		print -u2 "missing Windows fallback directory: $LOCAL_WINDOWS_ARTIFACT_DIRECTORY"
		exit 1
	}
	BUILD_WINDOWS=false
else
	BUILD_WINDOWS=true
fi

if [[ "$BUILD_WINDOWS" == true ]]; then
	rm -rf "$DESKTOP_RELEASE_DIRECTORY"
	docker run --rm --platform linux/amd64 \
		-e CSC_IDENTITY_AUTO_DISCOVERY=false \
		-e ELECTRON_CACHE=/root/.cache/electron \
		-e ELECTRON_BUILDER_CACHE=/root/.cache/electron-builder \
		-v "$REPOSITORY_DIRECTORY:/project" \
		-v bahnsparer-release-node-modules:/project/app/node_modules \
		-v bahnsparer-electron-cache:/root/.cache/electron \
		-v bahnsparer-electron-builder-cache:/root/.cache/electron-builder \
		-w /project/app \
		"$LOCAL_DESKTOP_DOCKER_IMAGE" \
		/bin/bash -lc 'set -euo pipefail
			timeout --kill-after=2s 15s wine cmd /c echo ready
			cleanup_android() { node scripts/cleanup-cap-sync.mjs; }
			trap cleanup_android EXIT
			npm ci
			cleanup_android
			trap - EXIT
			npm run build
			npm run build:desktop
			npx electron-builder --win --publish never
			WINDOWS_EXECUTABLE=$(find desktop-release -type f -path "*/win-unpacked/*" -name Bahnsparer.exe -print)
			node scripts/check-electron-package.mjs "$WINDOWS_EXECUTABLE"'
	WINDOWS="$DESKTOP_RELEASE_DIRECTORY/Bahnsparer-$VERSION-win-x64.exe"
	WINDOWS_BLOCKMAP="$WINDOWS.blockmap"
	WINDOWS_CHANNEL="$DESKTOP_RELEASE_DIRECTORY/latest.yml"
else
	WINDOWS=$(find "$LOCAL_WINDOWS_ARTIFACT_DIRECTORY" -type f -name "Bahnsparer-$VERSION-win-x64.exe" -print)
	WINDOWS_BLOCKMAP=$(find "$LOCAL_WINDOWS_ARTIFACT_DIRECTORY" -type f -name "Bahnsparer-$VERSION-win-x64.exe.blockmap" -print)
	WINDOWS_CHANNEL=$(find "$LOCAL_WINDOWS_ARTIFACT_DIRECTORY" -type f -name latest.yml -print)
fi
for required in "$WINDOWS" "$WINDOWS_BLOCKMAP" "$WINDOWS_CHANNEL"; do
	[[ -s "$required" ]] || { print -u2 "missing Windows release output: $required"; exit 1; }
done
node "$APP_DIRECTORY/scripts/verify-desktop-update-metadata.mjs" \
	"$VERSION" "$WINDOWS_CHANNEL" "$WINDOWS" "$WINDOWS"
cp "$WINDOWS" "$WINDOWS_BLOCKMAP" "$WINDOWS_CHANNEL" "$OUTPUT_DIRECTORY/"
WINDOWS="$OUTPUT_DIRECTORY/Bahnsparer-$VERSION-win-x64.exe"
WINDOWS_BLOCKMAP="$WINDOWS.blockmap"
WINDOWS_CHANNEL="$OUTPUT_DIRECTORY/latest.yml"

rm -rf "$DESKTOP_RELEASE_DIRECTORY"
docker run --rm --platform linux/amd64 \
	-e CSC_IDENTITY_AUTO_DISCOVERY=false \
	-e ELECTRON_CACHE=/root/.cache/electron \
	-e ELECTRON_BUILDER_CACHE=/root/.cache/electron-builder \
	-v "$REPOSITORY_DIRECTORY:/project" \
	-v bahnsparer-linux-x64-build-node-modules:/project/app/node_modules \
	-v bahnsparer-electron-cache:/root/.cache/electron \
	-v bahnsparer-electron-builder-cache:/root/.cache/electron-builder \
	-w /project/app \
	"$LOCAL_DESKTOP_DOCKER_IMAGE" \
	/bin/bash -lc 'set -euo pipefail
		cleanup_android() { node scripts/cleanup-cap-sync.mjs; }
		trap cleanup_android EXIT
		npm ci
		cleanup_android
		trap - EXIT
		npm run build
		npm run build:desktop
		npx electron-builder --linux --x64 --publish never'

SOURCE_APPIMAGE=$(find "$DESKTOP_RELEASE_DIRECTORY" -maxdepth 1 -type f -name '*.AppImage' -print)
[[ "$(print -r -- "$SOURCE_APPIMAGE" | sed '/^$/d' | wc -l | tr -d ' ')" == 1 ]]
APPIMAGE="$DESKTOP_RELEASE_DIRECTORY/Bahnsparer-$VERSION-linux-x64.AppImage"
[[ "$SOURCE_APPIMAGE" == "$APPIMAGE" ]] || mv "$SOURCE_APPIMAGE" "$APPIMAGE"
chmod +x "$APPIMAGE"
LINUX_CHANNEL="$DESKTOP_RELEASE_DIRECTORY/latest-linux.yml"
node "$APP_DIRECTORY/scripts/write-update-metadata.mjs" "$VERSION" "$APPIMAGE" "$LINUX_CHANNEL"
node "$APP_DIRECTORY/scripts/verify-desktop-update-metadata.mjs" \
	"$VERSION" "$LINUX_CHANNEL" "$APPIMAGE" "$APPIMAGE"

LINUX_EXECUTABLE="$DESKTOP_RELEASE_DIRECTORY/linux-unpacked/bahnsparer"
node "$APP_DIRECTORY/scripts/check-electron-package.mjs" "$LINUX_EXECUTABLE"
docker build --platform linux/arm64 \
	-t "$LOCAL_LINUX_RUNTIME_IMAGE" \
	-f "$APP_DIRECTORY/docker/linux-x64-runtime.Dockerfile" \
	"$APP_DIRECTORY/docker"
docker run --rm --platform linux/arm64 --user root \
	-v "$REPOSITORY_DIRECTORY:/project" \
	-v bahnsparer-linux-arm64-node-modules:/project/app/node_modules \
	-w /project/app \
	"$LOCAL_LINUX_RUNTIME_IMAGE" \
	/bin/bash -lc 'set -euo pipefail
		cleanup_android() { node scripts/cleanup-cap-sync.mjs; }
		trap cleanup_android EXIT
		npm ci
		cleanup_android
		trap - EXIT
		chown -R pwuser:pwuser node_modules'
docker run --rm --platform linux/arm64 --user pwuser --ipc=host \
	-e DISPLAY=:99 \
	-v "$REPOSITORY_DIRECTORY:/project" \
	-v bahnsparer-linux-arm64-node-modules:/project/app/node_modules \
	-w /project/app \
	"$LOCAL_LINUX_RUNTIME_IMAGE" \
	/bin/bash -lc 'set -euo pipefail
		Xvfb :99 -screen 0 1280x1024x24 -nolisten tcp >/tmp/xvfb.log 2>&1 &
		XVFB_PID=$!
		trap "kill $XVFB_PID 2>/dev/null || true" EXIT
		for attempt in {1..20}; do
			[[ -S /tmp/.X11-unix/X99 ]] && break
			sleep 1
		done
		[[ -S /tmp/.X11-unix/X99 ]] || { cat /tmp/xvfb.log; exit 1; }
		BAHNSPARER_ELECTRON_EXECUTABLE=desktop-release/linux-unpacked/bahnsparer \
			npx vitest run --config vitest.electron.config.ts'
cp "$APPIMAGE" "$LINUX_CHANNEL" "$OUTPUT_DIRECTORY/"

if [[ "$BUILD_WINDOWS" == true ]]; then
	print "Desktop $VERSION built and verified locally for macOS, Windows and Linux."
else
	print "Desktop $VERSION built locally for macOS and Linux; the verified Windows fallback artifact was imported."
fi
