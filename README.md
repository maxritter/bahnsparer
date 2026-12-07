<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/img/mark-dark.png">
  <img src="docs/img/mark.png" alt="Bahnsparer" width="96">
</picture>

<h1>Bahnsparer<br><sub>Compare rail fares, travel time and reliability before you book</sub></h1>

**Open-source, local-first rail fare comparison, price alerts and live journey companion.**<br>
Every operator request runs straight from your device — no Bahnsparer server, no tracking and no account.

<a href="https://github.com/maxritter/bahnsparer/releases/latest"><img src="https://img.shields.io/github/v/release/maxritter/bahnsparer?style=for-the-badge&amp;label=latest&amp;color=54713d&amp;labelColor=30363d" alt="Latest release"></a>
<a href="https://github.com/maxritter/bahnsparer"><img src="https://img.shields.io/github/stars/maxritter/bahnsparer?style=for-the-badge&amp;color=54713d&amp;labelColor=30363d" alt="GitHub stars"></a>
<a href="LICENSE"><img src="https://img.shields.io/badge/license-GPL--3.0-54713d?style=for-the-badge&amp;labelColor=30363d" alt="License: GPL-3.0"></a>

<p>
  <a href="#what-you-get">Features</a> •
  <a href="#build-from-source">Build</a> •
  <a href="docs/building.md">Docs</a> •
  <a href="CONTRIBUTING.md">Contributing</a> •
  <a href="https://bahnsparer.de">Website</a> •
  <a href="CHANGELOG.md">Changelog</a>
</p>

<p>
  <a href="https://bahnsparer.de"><b>Download the App</b></a>&nbsp;&nbsp;
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/img/os-marks-dark.svg">
    <img src="docs/img/os-marks-light.svg" alt="Android, iOS, macOS, Windows and Linux" height="18" align="absmiddle">
  </picture>
</p>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/img/readme-hero-dark.webp">
  <img src="docs/img/readme-hero-light.webp" alt="Bahnsparer across four screens: multi-day fare calendar, connection reliability and usual arrival times, price alert with history chart, and live journey tracking for Berlin Hbf to München Hbf." width="840">
</picture>

<sub>Example route shown in the app UI (Berlin Hbf &rarr; M&uuml;nchen Hbf). Prices are non-binding. Book with the seller shown for each ticket.</sub>

</div>

---

## What you get

| Compare days and trains | Watch fares over time | Follow journeys live |
| :---: | :---: | :---: |
| <img src="docs/img/fare-calendar.webp" alt="Multi-day fare calendar comparing daily prices across two weeks for Berlin Hbf to München Hbf" width="260"> | <img src="docs/img/price-alert.webp" alt="Active price alert showing a fare drop below the user limit and price history step chart" width="260"> | <img src="docs/img/live-journey.webp" alt="Live journey view showing current expected arrival, delay buffer and train map action" width="260"> |
| Compare multi-day fare calendars, competing operators, travel time, historical reliability and usual arrival times. | Track routes and date windows with a target price, price-history chart and conservative fixed-day booking guidance. | Follow live destination arrival, transfers and platform changes, log the actual arrival and prepare delay-claim facts. |

| Area | What it does |
| --- | --- |
| **Suche** | Multi-day fare calendar, competing rail operators, historical reliability, usual arrival clock, first-class and second-destination rows, and bicycle carriage. |
| **Preise** | Price alerts with local observation history and conservative fixed-day booking guidance. |
| **Fahrten** | Live arrival and transfer tracking, optional DB-account trip import, recorded arrival log and passenger-rights claim preparation. |
| **Profil** | Traveller defaults, BahnCard and Deutschlandticket settings, notifications, optional private iCloud sync (iPhone/iPad), language, theme and local data export. |

When Flix and bahn.de list the same direct FlixTrain, Bahnsparer shows one departure with both sellers’ prices. On a journey that combines FlixTrain and a DB train, you can see what each ticket covers and how long you have to change. If both legs can be priced separately for your group, you can open each seller’s shop. With separate tickets, missing the connection can mean buying another ticket.

---

<h2 id="build-from-source">Build from source</h2>

Bahnsparer shares one React + TypeScript codebase under [`app/`](app/) (Node.js 22), wrapped with Capacitor for Android/iOS and Electron for macOS, Windows and Linux.

```bash
git clone https://github.com/maxritter/bahnsparer.git
cd bahnsparer/app && npm install
```

| Target | Commands (from `app/`) | Output & details |
| --- | --- | --- |
| **Web (dev)** | `npm run dev` | Local Vite dev server with allowlisted operator relay |
| **Android APK** | `npm run sync && cd android && ./gradlew assembleDebug` | `app/android/app/build/outputs/apk/debug/app-debug.apk` (JDK 21 + SDK 36) |
| **iOS** | `npm run sync:ios && cd ios/App && pod install && open App.xcworkspace` | Open in Xcode, select your Apple team and bundle ID |
| **Desktop** | `npm run desktop:pack` or `npm run desktop:dist` | Unpacked app or `.dmg` / `.exe` / `.AppImage` in `app/desktop-release/` |

Read the complete [build guide](docs/building.md) for signed release APKs, iOS Simulator CLI builds, macOS signing, tests and architecture notes.

---

## Documentation

<details>
<summary><b>Guides, specs and repository layout</b></summary>

| Path | Contents |
| --- | --- |
| [`docs/building.md`](docs/building.md) | Prerequisites, Android APK, iOS, Desktop builds, test commands and architecture boundaries |
| [`docs/desktop.md`](docs/desktop.md) | Electron hardening, signing, notarization and differential update design |
| [`docs/merge/ARCHITECTURE.md`](docs/merge/ARCHITECTURE.md) | Application and local-first storage architecture |
| [`docs/db-api-findings.md`](docs/db-api-findings.md) | Measured Deutsche Bahn transport and fare protocol findings |
| [`docs/other-operators-findings.md`](docs/other-operators-findings.md) | Competing rail operator adapter notes and [`seat-reservation-findings.md`](docs/seat-reservation-findings.md) |
| [`docs/reliability-score.md`](docs/reliability-score.md) | Historical punctuality and arrival-reliability methodology ([`scripts/`](scripts/), [`ml/`](ml/)) |
| [`PRODUCT.md`](PRODUCT.md) · [`DESIGN.md`](DESIGN.md) | Product contract, user workflows and design system tokens |

</details>

<details>
<summary><b>Tests and checks</b></summary>

```bash
cd app
npm run check           # patches, TypeScript, translations, contrast, unit + layout suites
npm run build           # two-pass production build (web bundle + Background Runner)
npm run test:desktop    # Electron main-process security and desktop runtime tests
npm run test:e2e:browser
```

</details>

---

## Contributing & License

Contributions are welcome — see [`CONTRIBUTING.md`](CONTRIBUTING.md) for coding conventions, local checks and pull request guidelines.

Bahnsparer is licensed under the **GNU General Public License v3.0** ([`LICENSE`](LICENSE)). It is an independent open-source project and is not affiliated with, endorsed by or sponsored by Deutsche Bahn AG or any other rail operator.

<div align="center">

Made by [Max Ritter](https://maxritter.net) · [bahnsparer.de](https://bahnsparer.de) · [Build guide](docs/building.md) · [Contributing](CONTRIBUTING.md) · [Changelog](CHANGELOG.md) · [License](LICENSE)

</div>
