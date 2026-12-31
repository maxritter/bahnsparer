<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/img/mark-dark.png">
  <img src="docs/img/mark.png" alt="Bahnsparer" width="96">
</picture>

<h1>Bahnsparer<br><sub>Find affordable, punctual trains</sub></h1>

**Compare fares across 14 rail operators and check real punctuality.**<br>
Track prices for up to 31 days, set price alerts and follow live arrivals.

<p>
  <a href="https://apps.apple.com/de/app/bahnsparer-zeit-geld-sparen/id6798348029"><b>App Store</b></a> ·
  <a href="https://play.google.com/store/apps/details?id=de.bahnsparer.app"><b>Google Play</b></a> ·
  <a href="https://github.com/maxritter/bahnsparer/releases/latest"><b>FOSS APK &amp; Desktop</b></a> ·
  <a href="https://bahnsparer.de">bahnsparer.de</a>&nbsp;&nbsp;
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/img/os-marks-dark.svg">
    <img src="docs/img/os-marks-light.svg" alt="Android, iOS, macOS, Windows and Linux" height="18" align="absmiddle">
  </picture>
</p>

<p>
  <a href="#berlin-to-munich">Walkthrough</a> •
  <a href="#build-from-source">Build</a> •
  <a href="#documentation">Docs</a> •
  <a href="#contributing-and-license">Contributing</a>
</p>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/img/readme-hero-dark.webp">
  <img src="docs/img/readme-hero-light.webp" alt="Berlin Hbf to München Hbf in Bahnsparer, from the fare calendar to the live arrival time." width="840">
</picture>

<sub>Prices are non-binding. Book each ticket with the seller shown.</sub>

</div>

---

## Berlin to Munich

**Compare dates.** In this example, the cheapest ticket costs €16 less on Monday than on Tuesday. The calendar shows two weeks at a time. Extend your search to compare up to 31 days.

| [<img src="docs/img/fare-calendar.webp" alt="Fares start at €23.99 on Monday, 24 August, and €39.99 on Tuesday." width="280">](docs/img/fare-calendar.webp) | [<img src="docs/img/price-alert.webp" alt="The fare drops to €23.99 against a €29.99 target." width="280">](docs/img/price-alert.webp) | [<img src="docs/img/live-journey.webp" alt="ICE 1005 is due in Munich at 13:17 instead of 13:03." width="280">](docs/img/live-journey.webp) |
| :---: | :---: | :---: |
| Monday from €23.99 | €6 below your target | 14 minutes late |

**Check reliability.** See how often trains ran on time. Past results can’t predict or guarantee your arrival time.

**Plan for delays.** When DB’s arrival time looks too optimistic, Bahnsparer suggests a later time to plan with and says why. It draws on the train’s past arrivals and its delay so far, all on your device.

**Watch a fare.** Pick a day or date range. Get alerts on Android or iOS for fares at or below your target price.

**Follow your train.** Check live times, transfers, platform changes and carriage order. Import DB bookings on mobile.

**Prepare a delay claim.** Log your actual arrival time. Bahnsparer estimates compensation. DB decides your claim.

## 14 rail operators and ticket shops

When Deutsche Bahn and FlixTrain sell tickets for the same direct train, Bahnsparer shows both fares side by side.

Deutsche Bahn · FlixTrain · Westbahn · Leo Express · RegioJet · GoVolta · ÖBB Nightjet<br>
European Sleeper · Snälltåget · ČD · MÁV · PKP Intercity · ÖBB · Trenitalia

**Seat reservations.** Compare prices from DB, ČD, MÁV and ÖBB for the same train.

**Split tickets.** Two tickets can cost less than one on the same train. A missed connection may mean buying a new ticket.

**Railcards.** Bahnsparer supports the BahnCard, the Deutschlandticket and seven Austrian, Swiss and Dutch railcards.

## Local-first and open source

Your device requests fares directly from each seller. Bahnsparer requires no account and doesn’t track you.

Your trips and price alerts stay on your device. On iPhone and iPad, you can turn on private iCloud sync.

---

## Build from source

Use [Node.js 22](.nvmrc) and npm. The [build guide](docs/building.md) covers platform requirements and signing.

```bash
git clone https://github.com/maxritter/bahnsparer.git
cd bahnsparer/app
npm install
```

| Target | Run from `app/` |
| --- | --- |
| Web | `npm run dev` |
| Android | `npm run sync && cd android && ./gradlew assembleDebug` |
| iOS | `npm run sync:ios && cd ios/App && pod install && open App.xcworkspace` |
| Desktop | `npm run desktop:dist` |

## Documentation

<details>
<summary><b>Guides and design notes</b></summary>

- [Build guide](docs/building.md) · [Desktop packaging](docs/desktop.md) · [Architecture](docs/merge/ARCHITECTURE.md)
- [Deutsche Bahn](docs/db-api-findings.md) · [Other operators](docs/other-operators-findings.md) · [Seat reservations](docs/seat-reservation-findings.md)
- [How arrival reliability is calculated](docs/reliability-score.md) · [Data scripts](scripts/) · [Models](ml/)
- [Product](PRODUCT.md) · [Design](DESIGN.md) · [Changelog](CHANGELOG.md)

</details>

<details>
<summary><b>Tests</b></summary>

Run these commands from `app/`.

```bash
npm run check
npm run build
npm run test:desktop
npm run test:e2e:browser
```

</details>

## Contributing and license

The [contributing guide](CONTRIBUTING.md) covers local checks, coding conventions and pull requests.

Bahnsparer is open source under the [GNU General Public License v3.0](LICENSE).

Bahnsparer is independent of Deutsche Bahn AG and all other rail operators.

---

<div align="center">

[bahnsparer.de](https://bahnsparer.de) · [GitHub Releases](https://github.com/maxritter/bahnsparer/releases/latest) · [Changelog](CHANGELOG.md)

Made by [Max Ritter](https://maxritter.net)

</div>
