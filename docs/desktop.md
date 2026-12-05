# Desktop app

Bahnsparer uses one React application on all installed platforms. Capacitor
hosts it on Android and iOS; Electron hosts the same renderer on macOS, Windows
and Linux. There is no second desktop UI and no copied feature implementation.

## Run and package

From `app/`:

```bash
npm run desktop:dev     # build shared renderer + Electron main/preload, then open it
npm run test:desktop    # source-level Electron window and security tests
npm run desktop:pack    # unpacked app for the current OS
npm run desktop:dist    # distributable configured for the current OS
```

VS Code exposes three launch entries with distinct names: website, browser app
and `Desktop app: start Electron`. There are no attach-to-running-process
entries. The desktop launch runs `npm run desktop:dev` in `app/`.

`electron-builder.yml` writes packages to `app/desktop-release/`; Vite keeps the
renderer in `app/dist/`. Those directories must never share a path because both
tools clean their output before writing.

## Runtime boundary

The renderer has no Node.js access. The preload exposes one request method and
Electron's main process performs DB requests only after validating method,
host, headers and body size. Production uses the `app://bahnsparer` scheme and a
Content Security Policy; browser security stays enabled.

Do not make Electron globally appear to be a Capacitor native platform. That
would call mobile-only plugins. Desktop search uses its own transport while
storage and sharing retain their web fallbacks.

Current desktop support:

- search, fare comparison, stored watches, journeys and profile settings;
- local persistence in the desktop profile;
- clipboard sharing when native Web Share is unavailable;
- no background price runner, local notifications or app deep links yet.

## Updates

Installed desktop builds use `electron-updater` against the public
`maxritter/bahnsparer-releases` repository. The renderer receives no update
token or privileged bridge: the Electron main process checks after launch,
downloads in the background and offers a restart once the verified payload is
ready. It checks again after resume or unlock when the last check is at least
five minutes old, and retries an offline failure after 15 minutes rather than
waiting for the six-hour normal interval. Choosing later keeps the app usable
and installs on an ordinary quit.

electron-builder creates the differential data together with each package. The
release jobs keep the matching channel metadata beside it:

- macOS uses a signed universal ZIP and its blockmap; the DMG remains the
  user-facing first installer;
- Windows uses the NSIS installer and its blockmap;
- Linux keeps its blockmap inside the AppImage; `latest-linux.yml` records the
  exact embedded `blockMapSize`, otherwise electron-updater cannot find it and
  falls back to the full AppImage.

The jobs use `--publish never`, so electron-builder does not upload anything.
For Linux, `write-update-metadata.mjs` writes `latest-linux.yml` from the exact
AppImage bytes after the packaged app has passed its runtime check.

They retain the channel files, payloads and blockmaps as workflow artifacts;
only the central release job has
the token that creates the immutable public release. Every update asset is in
`SHA256SUMS.txt`, and channel metadata is checked against the exact payload's
version, byte size and SHA-512 before publication. AppImage verification also
inflates the embedded blockmap and checks its declared size. A differential
plan can be measured between two releases with
`scripts/desktop-differential-plan.mjs`.

Differential behavior is platform-specific:

- Windows can reuse the NSIS installer and external blockmaps from the first
  normally tagged update onward. A replacement tag such as
  `v1.11.1-build2` cannot be inferred from app version `1.11.1`, so that one
  transition safely falls back to the full installer.
- Linux can reuse the originally downloaded AppImage on its first update.
- macOS installs from a DMG but updates from a ZIP. Squirrel.Mac has no ZIP to
  compare after the initial DMG installation, so its first update downloads
  the complete ZIP; later updater-delivered ZIPs are cached for differential
  updates. Shipping that ZIP inside the DMG would nearly double the initial
  download and is deliberately not done.

An installed build falls back to the complete payload when a differential
download is impossible. Existing builds without the updater need one final
manual installation of the first updater-enabled release.

## Package hardening

Production renderer, runner, main and preload code is minified without source
maps. The package whitelist contains only the built assets, and the ASAR/fuse
checker rejects unexpected roots. Electron disables Run-as-Node, Node options,
CLI inspect arguments and privileged `file:` handling, while enforcing ASAR
integrity and loading only from ASAR.

ASAR is an archive, not encryption. Minification and fuses stop casual browsing
and common tampering; they cannot make client-side algorithms secret from a
determined reverse engineer. Logic that must remain confidential belongs on a
server, not in Electron, Android or iOS binaries.

## macOS signing

Direct distribution uses a Developer ID Application certificate, Hardened
Runtime, Apple's timestamp service and notarization. Use the same disposable
keychain locally that CI uses; this avoids relying on a stale long-lived
keychain import without putting credentials in the repository:

```bash
P12="/path/to/Developer-ID-Application.p12"
KEYCHAIN="$TMPDIR/bahnsparer-$(openssl rand -hex 16).keychain-db"
read -s "P12_PASSWORD?P12 password: "
KEYCHAIN_PASSWORD=$(openssl rand -hex 32)
cleanup_signing_keychain() {
  security delete-keychain "$KEYCHAIN" >/dev/null 2>&1 || rm -f "$KEYCHAIN"
  unset P12_PASSWORD KEYCHAIN_PASSWORD
}
trap cleanup_signing_keychain EXIT
security create-keychain -p "$KEYCHAIN_PASSWORD" "$KEYCHAIN"
security unlock-keychain -p "$KEYCHAIN_PASSWORD" "$KEYCHAIN"
security set-keychain-settings "$KEYCHAIN"
security import "$P12" -k "$KEYCHAIN" -T /usr/bin/codesign -P "$P12_PASSWORD"
security set-key-partition-list -S apple-tool:,apple: -s -k "$KEYCHAIN_PASSWORD" "$KEYCHAIN"
CSC_KEYCHAIN="$KEYCHAIN" CSC_NAME='Developer ID Application: Your Name (TEAMID)' \
  npm run desktop:pack -- -c.forceCodeSigning=true
```

Notarization additionally needs `APPLE_API_KEY`, `APPLE_API_KEY_ID` and
`APPLE_API_ISSUER`. CI reads the equivalent App Store Connect secrets and the
two `MACOS_DEVELOPER_ID_APPLICATION_*` secrets. The workflow accepts a macOS
artifact only after `codesign`, Gatekeeper and stapler validation all pass.

## Releases and downloads

`.github/workflows/release-desktop.yml` builds on native macOS, Windows and
Linux runners and exercises each packaged app. Every package uses a stable,
platform-specific filename:

- `Bahnsparer-<version>-mac-universal.dmg`
- `Bahnsparer-<version>-win-x64.exe`
- `Bahnsparer-<version>-linux-x64.AppImage`

Official releases publish immutable binaries and checksums to
`maxritter/bahnsparer-releases` using `DESKTOP_RELEASE_REPOSITORY` and
`DESKTOP_RELEASE_TOKEN`, and verify anonymous downloads byte-for-byte. Without
those variables, local builds stay strictly local.
