# Contributing to Bahnsparer

Contributions are welcome — bug fixes, operator and fare-comparison improvements, accessibility fixes, translations, tests and documentation updates. All contributions are licensed under the **GNU General Public License v3.0** (see [`LICENSE`](LICENSE)).

## Product boundaries

Before opening a pull request, keep these core invariants in mind:

- **Local-first, no backend:** Every rail operator request goes directly from the user's device. Do not introduce a Bahnsparer rail-data server, tracking/analytics or an account requirement.
- **Honest comparisons:** Prices are non-binding, booking happens with the named provider, and partial or unknown fares never win comparisons.
- **Independent of rail operators:** Bahnsparer is unaffiliated with Deutsche Bahn and other operators. Do not use DB red or imply operator endorsement.
- **One shared UI:** Android, iOS and Electron desktop share the same React application in `app/src/`. Keep platform differences confined to transport, storage and native bridges.

## Repository layout

- `app/` — Shared React + TypeScript application (`app/src/`), Electron desktop shell (`app/desktop/`), Capacitor native projects (`app/android/`, `app/ios/`), tests (`app/tests/`) and tooling (`app/scripts/`)
- `docs/` — Technical protocol findings, architecture notes, reliability score methodology and desktop packaging docs
- `scripts/` and `ml/` — Python scripts and unit tests for historical delay tables and arrival-reliability models
- `PRODUCT.md` and `DESIGN.md` — Product behavior contract and visual design system

## Local setup

Requires **Node.js 22** (`.nvmrc`) and **npm**:

```bash
cd app
npm install
npm run dev
```

For platform-specific builds (Android APK with JDK 21 / Android SDK 36, iOS with Xcode + CocoaPods, and Electron desktop), see the [build guide](docs/building.md).

## Coding conventions

- **Formatting (`app/`):** Tabs for indentation, single quotes, no semicolons and ASCII escapes (`\u00e4`, `\u2013`, `\u20ac`, etc.) in TypeScript/TSX files.
- **Background Runner compatibility:** Modules imported by `app/src/runner/background.ts` run in a separate JavaScript engine without DOM APIs. Keep shared logic free of browser-only globals.
- **Translations:** German is the primary UI language, with English translations checked mechanically. When you add or change user-facing German copy, add the matching English string in `app/src/locales/en.ts` (or `app/src/locales/unchanged.ts` for proper nouns) and verify with `npm run check:translations`.
- **Contrast and palette:** Theme tokens in `app/src/styles.css` are checked for WCAG AA contrast and brand-hue rules via `npm run check:contrast`.
- **Secrets and signing files:** Never commit keystores, `keystore.properties`, signing certificates, API tokens or personal credentials.

## Verification before opening a PR

Run the relevant checks from `app/` before submitting:

```bash
# Required for app code changes: patches, TypeScript, translations, contrast, unit tests and layout tests
npm run check

# Verifies both Vite passes (web app + Background Runner)
npm run build
```

For targeted changes, also run the matching suite:

```bash
# Electron main-process / preload / desktop security changes
npm run test:desktop

# Core navigation, search, alerts or journey workflow changes
npm run test:e2e:browser

# Punctuality / reliability Python scripts (from repo root; full ML tests use scripts/score-model-requirements.lock)
python3 -m unittest scripts/test-ml-safe-run.py scripts/test-check-model-refresh.py scripts/test-clean-ml-data.py scripts/test-generate-model-facts.py scripts/test-record-arrival-audit.py
```

## Pull request guidelines

- Open an issue first for larger features or UX hierarchy changes so we can agree on the approach before you invest time in implementation.
- Keep pull requests focused on a single bug fix or feature.
- Add or update unit/E2E tests covering your change.
- Describe **why** the change is needed, **what** changed, and **how** you verified it (including device/OS if native code changed).
- Never include screenshots with real personal tickets, booking codes or account data.
