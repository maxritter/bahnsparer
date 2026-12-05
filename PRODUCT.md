# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users

**Fixed-date travellers** know their route and travel day. They want to compare
the real alternatives once, then learn when that day's fare reaches a new low.

**Flexible travellers** can move a trip inside a date range. They want several
days of fares in one view and one price alert for the period.

**Booked travellers** have chosen a connection. They want current times,
platforms, transfer risk and alternatives during the trip, followed by an
honest record of the arrival and help preparing a possible passenger-rights
claim.

People use the installed app in short, often one-handed sessions on mobile
data. The website helps the same audience understand, evaluate and install the
product, and provides its handbook, evidence and legal information.

## Product Purpose

Bahnsparer helps travellers save time and money across one rail trip:

1. compare price, travel time and historical reliability before booking;
2. observe a fixed day or flexible period without repeatedly searching;
3. follow the selected trip live;
4. record the arrival and prepare the facts for a possible passenger-rights
   claim.

Success means a traveller can identify a useful fare and connection, stop
repeating manual searches, and make the next decision with clear evidence and
honest uncertainty. Bahnsparer does not sell tickets, replace the operator's
app or submit compensation claims.

## Positioning

Bahnsparer combines fare, journey time and historical reliability in one
decision, then carries that decision into a local price alert and live journey
record. Fare requests run on the traveller's device, which makes recurring
checks possible without a central fare-search backend or user account.

## Operating Context

The normal journey starts with a route and either one travel day or a flexible
range. The traveller compares days and exact connections, optionally creates a
price alert, and books with the relevant operator. A selected connection can
then become a tracked journey with live guidance, recorded arrival and a
possible compensation estimate.

The installed app is the primary operating surface. Bahnsparer.de is the public
evaluation, distribution and support surface: it explains the product, links
the App Store and Google Play, serves verified desktop downloads, and hosts the
handbook, editorial evidence, privacy notice, terms and imprint. It also
carries a public Bahndaten surface, introduced with 1.18.0 and extended to
daily profiles in 1.21.0: measured punctuality pages for 5,359 stations,
1,607 long-distance trains and 684 routes, plus monthly reports, generated
from the DB Timetables API (CC BY 4.0). The current data covers January to
September 2026 and is refreshed monthly; exact counts live in the generated
files listed under Evidence on Hand. Every figure names its period, sample
and source; the pages hold no live data and no prediction.

## Capabilities and Constraints

- A fixed date opens directly on that day's connections. A flexible search
  starts with up to 14 days. Its Tag step switches between calendar and list,
  filters weekdays without another request and explicitly loads additional
  selected days, up to 31 in that comparison. Calendar pages never exceed
  14 real days. The first search form is unchanged.
- Profile uses matching Farbschema, Tagesansicht and Sprache rows. The default
  day view applies to new flexible searches; changing an open comparison's
  view stays local to that search. System theme continues to follow the device.
- Travellers can compare fares, duration, changes, historical reliability,
  occupancy, facilities, disruptions, different operators and selected
  ticket-saving options before handing off to the provider for booking. They
  can bound departure and arrival with Von/Bis time windows, and an impossible
  window is flagged in place. Search options sit in two summary rows,
  `Reisende & Tickets` and `Verbindungen & Filter`; travellers can be added
  and removed directly, each with their own BahnCard and Deutschlandticket.
- Fresh settings limit extra travel time to one hour beyond the fastest
  otherwise matching connection that day; night trains always stay in the list.
  Stored settings and alerts keep their own choices.
- A Deutschlandticket holder sees the partial fare for the paid part of a
  mixed long-distance and regional connection, whichever order the regional
  legs come in. Unnecessary coverage requests are skipped for pure ICE and
  cross-border connections while released IC/RE trains still count.
- Verified, time-limited BahnCard promotions can lower the card cost used in
  the existing break-even recommendation. The saving per journey still comes
  from DB's exact fare response, while the app names the deadline, validity,
  renewal, cancellation and existing-card restrictions and hides expired
  campaigns locally.
- Price alerts cover fixed days, ranges and recurring journeys. Background
  execution is controlled by the operating system, so Bahnsparer never promises
  a check interval. Background checks and notifications exist only on Android
  and iOS; desktop copy must not promise them.
- Tracked journeys show live times, platforms, transfer risk, alternatives and
  the route, then record actual arrival when possible. Compensation remains a
  non-binding estimate and the traveller submits any claim to the operator.
- Travellers can optionally connect their own DB account to import current and
  past bookings into Fahrten and to read BahnBonus and status points. It is
  DB's account, not a Bahnsparer one: the refresh token stays in the device's
  secure store and account data is neither persisted nor synced.
- Profil holds a support area where travellers can recommend Bahnsparer and,
  on store installs, rate it. It has no payment request, reward or
  review-dependent feature.
- The app is a React interface packaged with Capacitor for Android and iOS and
  Electron for macOS, Windows and Linux. Rail-data requests run on the device
  and there is no Bahnsparer account. App data stays on the device unless the
  traveller enables private iCloud sync on iPhone or iPad.
- The website is a separate TanStack Start application. Its server-side scope
  is limited to public product operations: optional newsletter signups,
  release notifications, verified downloads, shared-connection previews and
  the open punctuality read API over the generated Bahndaten files. Nothing on the server calls Deutsche Bahn; it is
  not a fare-search backend and the reliability model runs only in the app.
- Installed builds never ask a server whether they may start and never show an
  update demand; Profil names the installed version as information only. The
  website keeps a fail-open compatibility endpoint for builds that predate the
  removal of the version gate in 1.21.0.
- A partial fare never stands in for a complete ticket price. Unknown arrival,
  reliability or distance data stays unknown. Displayed prices are advisory;
  the provider's checkout price is binding.
- Historical reliability describes past comparable journeys, not a prediction
  for the selected travel day. A price drop is not claimed as money saved
  because Bahnsparer does not know what the traveller booked.
- German is the default language. The app and every public website route are
  also complete in English; the selected language persists in the app and is
  carried across website navigation. New visitor-facing copy must update both
  catalogs, and CI fails when either translation is missing.

## Brand Commitments

The product name is **Bahnsparer**. It is independent of Deutsche Bahn AG and
every other operator. Product and marketing copy must not imply an endorsement,
partnership or official status, and must not use the DB cube, DB typography or
DB red as identity.

German copy uses direct `du` language; English uses equally plain, direct
second-person wording. Both lead with concrete outcomes and do not hide what
the app does behind slogans. Free pricing is stated only in the present tense;
future work must not promise permanent free access, guaranteed savings, exact
background timing or a successful compensation claim.

## Evidence on Hand

- Published product copy and store constraints:
  `docs/play-store-listing.md` and `docs/app-store-listing.md`.
- Shipped app screenshots for Android phones, iPhones and iPads:
  `docs/store/`.
- Product handbook, editorial explanations and legal commitments:
  `site/src/routes/`.
- Reproducible reliability-score methodology and calibration evidence:
  `docs/reliability-score.md`.
- Generated public punctuality data behind the Bahndaten pages and read API:
  `site/src/data/rail-data.json`, `site/src/data/rail-stations.json` and
  `site/src/data/rail-stops.json`.
- Fare-volatility and savings studies with their source data:
  `docs/volatility-study.md`, `docs/volatility-study.json`,
  `docs/saving-study.md` and `docs/saving-study.json`.
- The app-specific product record, including detailed information architecture
  and native constraints: `app/PRODUCT.md`.

Unverified user counts, download numbers, ratings, testimonials and
permanent-pricing claims must not be invented. Documents marked as proposals,
including `docs/pricing.md`, are not shipped product truth.

## Product Principles

1. Put price, time and reliability in the same travel decision.
2. Make alerts and live journeys useful products, not leftovers from search.
3. Keep unknown or partial data visibly unknown or partial.
4. Answer from local data before spending another scarce network request.
5. Every top-level capability must save the traveller time or money.

## Accessibility & Inclusion

The website targets WCAG AA in light and dark themes, semantic HTML, keyboard
operation, visible focus and reduced-motion support. The installed app is
mobile-first and one-hand aware, with safe-area support and 48 px primary touch
targets. Product copy must remain understandable without specialist rail or
legal knowledge.
