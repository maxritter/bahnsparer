# Changelog

All releases and downloadable binaries live on [GitHub Releases](https://github.com/maxritter/bahnsparer/releases).

## 1.33.0 – 2026-12-31

- Adds a live-arrival v2 model trained on 2025 bahn-vorhersage station stops that uses each train's trip history and stop-by-stop progress so far.
- Shows a plain arrival recommendation with a concrete reason in journey tracking when DB's live time looks too optimistic, and shows DB's current time for trains running today in search.
- Displays reliability details as simple counts such as "3 in 10".

## 1.30.0 – 2026-12-07

- Compare Flix and bahn.de prices on one row for the same direct FlixTrain departure.
- See both tickets, their conditions and the transfer time on mixed FlixTrain and DB journeys. Separate booking links appear when both fares can be verified.
- Price alerts exclude cancelled trains and unconfirmed whole-journey prices. German train and arrival-estimate times display correctly when the device is abroad.

## 1.28.5 – 2026-12-05

- Removes the automatic full-screen Christmas fundraiser popup on launch.
- Adds **Info** and **Hide** controls to the seasonal header (and a permanent opt-out button inside the fundraiser view) to permanently hide the campaign from both the header and profile, showing only the open fundraising total.
- Allows removing individual or all recent searches with undo while keeping pinned routes.

## 1.28.4 – 2026-11-22

- Highlights the seasonal Christmas charity campaign for Christkindl e.V. in Munich on first launch during the campaign window, with a profile link to reopen it.

## 1.28.3 – 2026-11-19

- Restores Android price-alert checks in both foreground and background via Chromium's Cronet transport.
- Displays an explicit error when a price check fails.
- Supports cent-exact price-alert thresholds.

## 1.28.1 – 1.28.2 – 2026-11-19

- Restores Deutsche Bahn fare and connection loading on Android and Electron desktop builds.

## 1.28.0 – 2026-11-14

- Adds the seasonal Christmas 2026 charity banner with live betterplace progress (automatically reverting to standard branding on 25 December).

## 1.25.0 – 1.27.1 – 2026-10-01 to 2026-10-27

- Keeps night trains in connection lists even when detour limits are active.
- Adds German regional Länder-Tickets and automatic savings checks when opening the booking overview.
- Adds live train map positioning and configurable 5/10/15-minute arrival reminders.
- Displays BahnBonus point balances when an optional DB account is connected.
- Adds Flex-Ticket train selection and per-leg split-ticket / multi-provider seat-reservation comparisons.

## 1.15.0 – 1.24.0 – 2026-09

- Expands multi-operator search and same-journey shop comparisons across FlixTrain, Westbahn, Leo Express, RegioJet, GoVolta, European Sleeper, Snälltåget, MÁV, PKP Intercity, ÖBB and ČD.
- Adds local arrival-window and live-arrival reliability models with "usually arrived" and "9 in 10 by" estimates.
- Adds full German and English UI support.

## 1.1.0 – 2026-08-18

- Adds optional DB-account OAuth journey import into `Fahrten` without storing DB passwords.
- Adds optional private iCloud sync between iPhone and iPad.
- Adds first-class comparison rows, Deutschlandticket coverage checks, and 30-day journey archiving.

## 1.0.0 – 2026-08

- Initial public release for Android, iOS, macOS, Windows and Linux with multi-day fare calendars, price alerts, split-ticket comparisons, carriage order, transfer risk, live journey tracking and passenger-rights preparation.
