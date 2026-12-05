#!/bin/zsh
set -euo pipefail

VERSION=${1:-}
BUILD_NUMBER=${2:-}
OUTPUT_DIRECTORY=${3:-}
if [[ ! "$VERSION" =~ '^[0-9]+\.[0-9]+\.[0-9]+$' ]] || \
   [[ ! "$BUILD_NUMBER" =~ '^[1-9][0-9]*$' ]] || \
   [[ -z "$OUTPUT_DIRECTORY" ]]; then
	print -u2 'usage: build-ios-release-local.zsh <version> <buildNumber> <outputDir>'
	exit 2
fi

SCRIPT_DIRECTORY=${0:A:h}
APP_DIRECTORY=${SCRIPT_DIRECTORY:h}
IOS_DIRECTORY="$APP_DIRECTORY/ios/App"
OUTPUT_DIRECTORY=${OUTPUT_DIRECTORY:A}
ASC_KEY_ID=${ASC_KEY_ID:-}
ASC_ISSUER_ID=${ASC_ISSUER_ID:-}
ASC_KEY_PATH=${ASC_KEY_PATH:-}
DEVELOPER_DIR=${DEVELOPER_DIR:-/Applications/Xcode.app/Contents/Developer}
LOCAL_RELEASE_TEMP_DIRECTORY=$(mktemp -d "${TMPDIR:-/tmp}/bahnsparer-ios-release.XXXXXX")
ARCHIVE="$LOCAL_RELEASE_TEMP_DIRECTORY/App.xcarchive"
EXPORT_DIRECTORY="$LOCAL_RELEASE_TEMP_DIRECTORY/export"

cleanup() {
	rm -rf "$LOCAL_RELEASE_TEMP_DIRECTORY"
}
trap cleanup EXIT INT TERM

for value in "$ASC_KEY_ID" "$ASC_ISSUER_ID" "$ASC_KEY_PATH"; do
	[[ -n "$value" ]] || { print -u2 'ASC_KEY_ID, ASC_ISSUER_ID and ASC_KEY_PATH are required'; exit 1; }
done
[[ -s "$ASC_KEY_PATH" ]] || { print -u2 "missing App Store Connect key: $ASC_KEY_PATH"; exit 1; }
mkdir -p "$OUTPUT_DIRECTORY"
export DEVELOPER_DIR

(
	cd "$APP_DIRECTORY"
	npm run sync:ios
)
(
	cd "$IOS_DIRECTORY"
	xcodebuild -workspace App.xcworkspace -scheme App \
		-configuration Release -destination 'generic/platform=iOS' \
		-archivePath "$ARCHIVE" \
		"MARKETING_VERSION=$VERSION" \
		"CURRENT_PROJECT_VERSION=$BUILD_NUMBER" \
		CODE_SIGNING_ALLOWED=NO \
		archive
)

ARCHIVED_APP="$ARCHIVE/Products/Applications/App.app"
[[ -d "$ARCHIVED_APP" && ! -e "$ARCHIVED_APP/_CodeSignature" && ! -e "$ARCHIVED_APP/embedded.mobileprovision" ]]
codesign --force --deep --sign - \
	--entitlements "$IOS_DIRECTORY/App/App.entitlements" \
	"$ARCHIVED_APP"
codesign --verify --deep --strict "$ARCHIVED_APP"
codesign -d --entitlements :- --xml "$ARCHIVED_APP" \
	> "$LOCAL_RELEASE_TEMP_DIRECTORY/archive-entitlements.plist"
[[ "$(/usr/libexec/PlistBuddy -c 'Print :com.apple.developer.icloud-container-identifiers:0' "$LOCAL_RELEASE_TEMP_DIRECTORY/archive-entitlements.plist")" == 'iCloud.de.bahnsparer.app' ]]
[[ "$(/usr/libexec/PlistBuddy -c 'Print :com.apple.developer.icloud-services:0' "$LOCAL_RELEASE_TEMP_DIRECTORY/archive-entitlements.plist")" == 'CloudKit' ]]

(
	cd "$IOS_DIRECTORY"
	# Xcode's openrsync invokes rsync via PATH and fails when Homebrew GNU rsync precedes /usr/bin.
	PATH="/usr/bin:/bin:/usr/sbin:/sbin:$PATH" xcodebuild -exportArchive \
		-archivePath "$ARCHIVE" \
		-exportPath "$EXPORT_DIRECTORY" \
		-exportOptionsPlist ExportOptions.plist \
		-allowProvisioningUpdates \
		-authenticationKeyPath "$ASC_KEY_PATH" \
		-authenticationKeyID "$ASC_KEY_ID" \
		-authenticationKeyIssuerID "$ASC_ISSUER_ID"
)

IPA="$EXPORT_DIRECTORY/App.ipa"
[[ -s "$IPA" ]]
IPA_CHECK="$LOCAL_RELEASE_TEMP_DIRECTORY/ipacheck"
mkdir "$IPA_CHECK"
(
	cd "$IPA_CHECK"
	unzip -q "$IPA"
	codesign --verify --deep --strict Payload/App.app
	SIGNATURE=$(codesign -dvvv Payload/App.app 2>&1)
	[[ "$SIGNATURE" == *'Authority=Apple Distribution'* ]]
	[[ -f Payload/App.app/embedded.mobileprovision ]]
	security cms -D -i Payload/App.app/embedded.mobileprovision > profile.plist
	codesign -d --entitlements :- --xml Payload/App.app > signed-entitlements.plist
	[[ "$(/usr/libexec/PlistBuddy -c 'Print :Entitlements:get-task-allow' profile.plist)" == false ]]
	[[ "$(/usr/libexec/PlistBuddy -c 'Print :Entitlements:application-identifier' profile.plist)" == 'T9RHL46525.de.bahnsparer.app' ]]
	/usr/libexec/PlistBuddy -c 'Print :Entitlements:com.apple.developer.icloud-container-environment' profile.plist | grep -q Production
	[[ "$(/usr/libexec/PlistBuddy -c 'Print :get-task-allow' signed-entitlements.plist)" == false ]]
	[[ "$(/usr/libexec/PlistBuddy -c 'Print :application-identifier' signed-entitlements.plist)" == 'T9RHL46525.de.bahnsparer.app' ]]
	[[ "$(/usr/libexec/PlistBuddy -c 'Print :com.apple.developer.icloud-container-environment' signed-entitlements.plist)" == Production ]]
	[[ "$(/usr/libexec/PlistBuddy -c 'Print :com.apple.developer.icloud-services:0' signed-entitlements.plist)" == CloudKit ]]
	[[ -f Payload/App.app/PrivacyInfo.xcprivacy ]]
)

cp "$IPA" "$OUTPUT_DIRECTORY/Bahnsparer-$VERSION-ios.ipa"
print "iOS $VERSION ($BUILD_NUMBER) built and verified locally."
