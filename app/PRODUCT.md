# Product

<!-- impeccable:product-schema 1 -->

## Platform

adaptive

## Operating context

The React app is packaged with Capacitor for Android and iOS and with Electron
for macOS, Windows and Linux. All installed variants use the same React source
and local data model.

## Users

**Fixed-date traveller.** Knows the route and travel day. Wants to compare the
real alternatives once, then be notified when that day's fare reaches a new
low.

**Flexible traveller.** Can shift the trip inside a range. Wants several weeks
of fares in one view and a price limit for the whole period.

**Booked traveller.** Has chosen a connection. Wants current times, platforms
and transfer risk during the trip, followed by an honest record of the arrival
and help preparing a possible compensation claim.

All three use the app in short sessions: one-handed and often on mobile data
while travelling, or on a larger screen while planning.

## Product purpose

Bahnsparer saves time and money across one trip:

1. compare price, travel time and historical reliability before booking;
2. observe a fixed day or flexible period without repeatedly searching;
3. follow the chosen trip live;
4. record the arrival and prepare the facts for a possible passenger-rights
   claim.

It does not sell tickets, replace DB Navigator or submit claims.

## Information architecture

- **Suche** sets up the trip and compares days and connections.
- **Preise** contains price alerts and their observed prices.
- **Fahrten** contains booked journeys, live guidance and recorded arrivals.
- **Profil** contains preferences (including personal DB vouchers, which lower
  every shown DB price above their minimum and the reference a shop must beat,
  never a calendar cell or an alert), the persistent German/English language
  choice, notifications, optional iCloud/DB-account connections, help, data
  controls and the product's independence statement. `Feedback senden` opens a
  local mail draft with version and device; it never sends automatically and is
  not repeated after searches or in the booking summary.
  The other three tabs do not repeat that footer.

Price alerts and booked journeys are separate concepts and separate stores. A
watch is a question about a possible future fare; a tracked journey records what
happened after a connection was chosen.

## Capabilities

Before booking:

- a fixed date opens directly on that day's connections and uses the three-step
  rail Suche, Zug, Buchen; a flexible range retains Suche, Tag, Zug, Buchen and
  initially compares up to 14 days. Both may include today, whose fare covers only
  departures still available from now and is never written to the day cache;
- a fixed-date request never renders the Tag calendar while it loads. On the
  populated search, the submit action changes immediately and an indeterminate
  progress bar is drawn directly underneath before any network request starts.
  On the
  flexible Tag step, the calendar has no separate legend or explanatory block
  underneath it; the period-watch action comes next, followed by the action to
  show that day's connections on narrow layouts. Wide layouts keep the selected
  day's connections visible beside the calendar;
- the Tag header offers one icon-labelled calendar/list control beside the
  traveller summary. Its sheet also selects weekdays per direction, with a
  Saturday/Sunday preset. View and weekday changes use existing fares without
  new requests. Only the list offers explicit extension by up to 14 more days
  or to the first month's end, with at most 31 days per comparison. Only missing,
  selected, bookable days are loaded through the same foreground pool. The
  calendar pages at most 14 real dates and adapts to rows at large text sizes;
  failed, unrequested and successfully empty days remain distinct. Period alerts
  inherit the selected dates; neither initial search nor background budgets grow;
- Profil's Darstellung group uses Farbschema, Tagesansicht and Sprache rows,
  each opening a sheet with immediate changes and Fertig. Kalender remains the
  default; a stored list preference seeds new flexible searches, while the
  current search keeps its own view. Hell, Dunkel and System remain available;
- return trips, multiple travellers, BahnCards and one bicycle,
  Deutschlandticket options, up to two ordered via stops with a minimum time
  per stop, one global minimum transfer time and transport preferences;
- reusable search defaults for class, the optional first-class comparison,
  travellers, bicycle, train types, maximum changes, minimum transfer time
  and instant result filters; fresh settings limit extra travel time to one
  hour beyond the fastest otherwise matching connection that day. Stored
  settings and alerts retain their choices. Every search opens on a
  one-week range, extended to at most two weeks in the date fields;
- search options use two compact summary rows: Reisende & Tickets and
  Verbindungen & Filter. Both sheets show their fields on one scroll surface;
  people can be added and removed directly, with personal cards and tickets.
  Query edits need a new search; local filters reuse loaded results. Time
  bounds apply to both legs of a return trip;
- cheapest complete fare per day, time-of-day details and exact connections;
- optional comparison with first class for an opened day, using one additional
  day request; choosing it keeps the second-class results in place and carries
  that connection into the trip. In a D-Ticket-only search this comparison
  deliberately looks outside that filter. A first-class supplement becomes
  comparable only after an accepted D-Ticket or the exact second-class base
  fare makes its full out-of-pocket price known; when a complete first-class
  long-distance fare is then cheaper, that fare replaces the supplement. A
  connection whose fare cannot be matched to a complete offer remains
  unselectable and can be checked again;
- optional comparison with a second destination on an opened day, using one
  additional day request and keeping the requested destination's rows first;
- visible fare class, price, duration, transfers, expected occupancy, facilities
  and disruptions on each DB connection; expanded train legs repeat the priced
  class and name trains DB explicitly marks as second-class only;
- historical train punctuality, an on-device reliability score and a shared
  arrival-clock pair in comparison rows and expanded train details: `Meist
  angekommen` and `9 von 10 bis`. The pair names its measured train/population
  and stop; for changing journeys it applies after reaching the connections.
  A differing recent median carries its exact window, while the p90 remains
  seasonal. The late share and a notable cancellation rate remain in expanded
  details; percentages, counts, definitions and model explanations disclose
  under `Zuverlässigkeit im Detail`. Missing data never creates a clock. The
  last measurable train supplies the pair, so an unmeasured tail is not silently
  described as the destination. Booking-summary leg rows remain compact.
  Transfer advice still names the chance tier, missed share, onward platform
  and what missing the change costs from already loaded connections;
- connection lists open on the app's recommendation and show the whole day
  without a fold, flat on the page: one head names direction, route, day,
  count and class once, then the sort row, the time-of-day bands and the
  connection cards. One menu button names the order and opens a sheet with
  the recommendation on top and nine sorts in three groups, each explained
  (`Flexpreis` asks one fare ladder per visible row of the opened day and
  shows the flexible ticket on the anchor; a train without one keeps its
  Sparpreis and says so):
  one criterion (`Günstig`, `Schnell`, `Früh`, `Spät`), reliability
  (`Zuverlässig`, `Pünktlicher Zug`, `Sicherer Anschluss` - connection chance
  first, waiting time second), comfort (`Wenig ausgelastet`). The filter
  sheet offers the same time-of-day bands as chips, with `genau` for exact
  clock times.
  Best-of markers use `Günstigste`, `Schnellste`, `Zuverlässigste` and
  `Bester Kompromiss`; reliability always uses the same term;
- one automatic savings check on the booking summary for each selected leg:
  split tickets, ticket shops, seat reservations, then competing operators.
  Split tickets start collapsed even on a hit: the summary retains ticket
  count, total and saving; opening it shows each segment beside a compact
  price/provider booking action. Conditional Deutschlandticket checks retain
  their established position after split tickets;
  Länder-Tickets ergänzen die gemeinsame Sparchecks-Karte: konkrete DB-Angebote werden nach Bewegung, Gruppe, Klasse und Gültigkeit geprüft. Eine gemeinsame Tageskarte zählt einmal; eine Länderübersicht erreicht alle 16 Bundesländer und führt zum offiziellen Anbieter. Unbekannte Voraussetzungen bleiben ohne bestätigten Preisvorteil;
  all applicable savings checks start automatically on the booking summary, show progress while pending and keep their results independent. A party without a Deutschlandticket receives the purchase calculation automatically when the chosen journey can be covered at least in part. The existing-ticket check appears when a traveller has ticked one, and
  names the cost of the missing tickets only for such a mixed party. On a
  connection with regional or bus legs around its long-distance trains the
  checks answer for that part: seats are priced per reservable train and the
  row names the train; a D-Ticket holder's row names the covered regional part
  and DB's remainder, and for a journey that leaves Germany the rest from the
  border (`Bis zur Grenze mit D-Ticket · Restpreis`); the Ticket-Shops row
  stays when no shop was asked and names the reason (route, party, class);
  when no operator serves the whole route but one serves
  the long-distance corridor, the row prices that corridor, names it, and
  automatically adds the DB feeder before any total is compared with the through fare;
  DB supplies the exact reference fare and reservation fee, while independent
  registries ask every compatible ticket or seat seller without another user
  action. Only an exact itinerary, complete party total, known fare conditions
  and one-click restoration of the quoted fare can replace the DB choice.
  Known disadvantages such as no cancellation or exchange stay eligible and
  are named before booking; unknown or partial results fail closed. ČD, MÁV
  and OEBB can supply separate seat reservations on their measured routes.
  Ticket sellers with a measured price win or provider-only coverage include
  ČD, MÁV, PKP Intercity, European Sleeper and Snalltaget where
  the selected journey fits the provider's exact live contract. OEBB ticket,
  SBB and Trenitalia adapters stay out of the automatic app comparison because
  the fixed benchmark found no defensible user benefit. Non-EUR quotes use a fresh ECB rate
  and disclose excluded card or issuer fees. Session-bound sellers open only
  after Bahnsparer has rebuilt and reverified the exact route, train, class and
  fare in an isolated official checkout;
- split-ticket comparison can use the same individually enabled ticket sellers
  for exact selected sub-journeys, including ČD journeys with a Czech endpoint.
  It keeps DB alternatives, rejects incomplete fares and shows each part's shop,
  native currency and known restrictions beside its booking action. The bounded
  scan prioritizes transfers and country boundaries; it is not an exhaustive
  search of every possible split. Seat reservations may combine different
  providers across different trains, but each train's reservation stays
  continuous. Every train must be fully priced before a mixed saving appears;
- verified, time-limited BahnCard campaigns may replace only the card purchase
  price in the existing break-even recommendation. The saving per journey still
  comes from DB's exact fare response; booking deadline, validity, renewal,
  cancellation and existing-card restrictions stay visible, and expired
  campaigns disappear automatically without a network request;
- a D-Ticket-only day also names the cheapest complete paid alternative for the
  opened day, so a materially faster ICE remains visible with its real fare;
- FlixTrain, Westbahn, Leo Express, RegioJet and GoVolta are compared where the public
  source can price the selected travellers and operator class completely.
  Their request-free route gates use generated public station assets; a skipped
  provider names its missing traveller, class or add-on support. Each result row
  names the booking provider, while positive switches for further providers are
  separated from connection filters. Switching a provider off also removes
  trains mirrored through DB from calendar prices, connection lists, trip
  summaries and saved price checks;
- European Sleeper, Snalltaget and MAV also discover complete international
  journeys independently of DB on their measured networks. Their bounded
  read-only day prices join the same multi-day calendar and local price alerts,
  including provider-only days; SEK remains visible beside an ECB-based
  approximate euro value. Checkout sessions and one-use handoffs are created
  only for an opened travel day and refreshed when its booking action is used;
- PKP Intercity and CD also search independently, on every route their own shop
  sells rather than on the station pairs that happened to be measured first: PKP
  wherever one end is in Poland, CD wherever one end is in Czechia. Both remain
  automatic shops for an exact selected ticket, and CD remains a separate-seat
  source. A reservation action re-quotes its exact train and price on the tap;
  native preparation keeps a full hidden viewport until the verified provider
  state can be revealed. Each is a switch of its own in Profil, and each host
  keeps its own pacing lane. SNCF Connect is removed because its CAPTCHA and trusted-touch
  checkout cannot provide a dependable automatic handoff;
- provider trips are compared in the background only when their
  actual endpoints match the requested route; on request, the app can add
  priced rail connectors with a 30-minute buffer for separately booked tickets;
- direct hand-off to the relevant operator for booking.
- native sharing of a chosen connection through a branded Bahnsparer preview,
  with the exact operator hand-off preserved for the recipient.

That preview hands a validated route and day back to the Android or iOS app
through `bahnsparer://search`; arbitrary web links never become app state.

Price observation:

- fixed-day, date-range and recurring alerts;
- complete fares from every active provider, including days on which DB has no
  fare; foreign-currency alerts name the original amount and the approximate
  euro value;
- separate limits and add actions for outbound and return journeys after a
  search, each initially one euro below that direction's current lowest fare;
- on Android and iOS, local background checks and new-low notifications;
- observed prices, price history and booking links;
- before the first alert, Preise explains the search and direct-add paths and
  previews one clearly labelled example; example prices never count as local
  history;
- active alerts stay expanded, while paused and ended alerts share a compact
  disclosure; price limits become inputs only while they are being edited;
  routes use the same type role as journey routes, while larger type is reserved
  for observed prices and changes; empty and notification facts are stated once;
  deletion is available in the alert header and remains confirmation-protected;
- an overview of active alerts, priced travel days and observed price drops.

Booked journeys:

- independently discovered provider itineraries enter the same Fahrten store.
  Bahnsparer resolves live times through DB Vendo when that physical train is
  present there; otherwise the planned itinerary stays usable and the app says
  that DB has no live data instead of claiming the train is punctual;
- live times, platform changes, transfer risk, reachable alternatives and
  route; each found alternative carries the same reliability score as the
  search results;
- the live companion opens by itself when Fahrten is opened on the travel day;
  collapsing it leads back to the list, where the day's card keeps the last
  loaded live arrival and reopens the companion. Before the travel day the
  card states that Bahnsparer follows the journey automatically - as a
  notification promise on Android and iOS, as an honest live-times-only line
  elsewhere, and as the real state with an enable action while notifications
  are off;
- one prominent destination state: the current expected arrival when live data
  exists, the planned arrival before that, or a cancelled destination instead of
  a misleading clock time; when the booked onward train is no longer reachable
  and a reachable alternative is known, the expected arrival reads over that
  next reachable connection instead of the train the traveller cannot catch;
- an alternative selected after a missed connection becomes the route the app
  follows, while the original booked arrival remains the compensation baseline;
- optional import of current and historical journeys from the traveller's DB
  account into the same Fahrten list and statistics;
- a paid DB order whose named offer contains `Flexpreis` becomes an existing
  Flex ticket; a saved DB trip never does. People without a connected account
  can enter the route, day and paid fare themselves and must confirm validity
  for the selected train;
- the Flex-ticket train chooser ignores every displayed fare, includes unpriced
  connections and starts with the fastest connection among those with the fewest
  changes. It may prefer a train at least ten reliability points better only
  without another change and with at most 30 minutes additional travel time;
- a train chosen for an existing Flex ticket becomes the journey's sole planned
  route. A later disruption rescue remains distinct and preserves that planned
  arrival as the passenger-rights baseline;
- before the first journey, Fahrten explains search, tracking and link import;
  the empty balance previews the real statistic labels without inventing an
  arrival, delay or saving;
- complete fares from selected Bahnsparer connections, with a manual correction
  control; DB-account journeys keep the fare unknown because the account journey
  response does not supply an attributable amount;
- DB-account booking date, offer, class, traveller count and reservation status;
- each stored train names the expected occupancy for the booked class when DB
  supplied it; the journey states whether a DB-account booking includes a seat
  reservation and keeps every missing reservation or occupancy fact explicitly
  unknown;
- an explicit re-read action compares the booked connection with DB's current
  train run and names cancelled or missing stops, changed times and changed
  platforms; it keeps the booked schedule as the passenger-rights baseline and
  never turns an unavailable live answer into an all-clear;
- optional local reminder five minutes before the current arrival estimate;
- a background notification when DB announces a delay of five minutes or more,
  a worsening of five more, or a cancellation for a tracked ride that is about
  to run or under way; when the announced delay endangers a transfer, the
  notification names one reachable alternative connection, and whether the
  ticket is valid on it remains DB's decision;
- when DB supplies a live destination time 15 to 360 minutes before the
  scheduled arrival, an on-device model may add the time that nine of ten
  comparable forecast states stayed under; DB's time remains the primary
  arrival and the only input to alarms, passenger-rights and rescue decisions;
- recorded actual arrival with an explicit `nicht erfasst` state;
- collapsed completed journeys and an automatic archive after 30 days;
- overview of stored train legs, captured punctuality and total delay;
- possible compensation estimate from 60 minutes captured destination delay;
  the app can post a local claim-ready notice, prepares the recorded facts for
  sharing, and links the traveller to DB's claim flow;
- a traveller-entered reimbursement remains separate from that estimate and
  produces an effective journey price only after money was actually received.
  BahnBonus is shown only as DB-purchase context and never assigned a cash value;
- sharing of the current arrival estimate from the live journey companion.

The DB-account entry in Profil also contains the existing manually entered DB
vouchers as an inline disclosure. Editing them never requires account login,
including on desktop. iCloud controls appear only on iOS, where sync exists.

The optional DB-account card in Profil also reads BahnBonus reward points,
status points and the measured no-status state through the existing mobile
login. Opening the Daten sheet loads them; an explicit refresh re-reads them.
The last successful read stays dated after a failed refresh. Missing data never
becomes zero, and account data is neither persisted nor synced to iCloud.
Expiry, earmarked points, cards, vouchers and redemption are outside this view:
the connected account's mobile API has not supplied those data for verification.

Across the product, a traveller can recommend Bahnsparer from the separate
support area in Profil, directly below the Profile heading and before search defaults. One short
line reads “Jede Bewertung hilft.” (non-store: “Empfehlen hilft.”); the
existing footer retains independence and the developer credit. The compact
title and short explanation share one line at normal phone widths, with
actions underneath; the layout wraps at large text sizes. Store installs ask for an
honest review through a direct store link; the App Store link opens its review
form. Desktop shows both store links directly and keeps the existing social
sharing expansion. Non-store builds offer recommendation without a rating
link. Sharing retains copy/success/failure feedback and can be tried again.

After two complete search-to-booking flows and at least seven days of use,
store installs may ask through the platform's own rating dialog after a saved
manual price alarm, an observed price drop or an arrival recorded on time.
The request waits 2.5 seconds; continued interaction, hiding the app, a dialog,
an input, an error, onboarding, a booking/search flow or a journey in progress
prevent it. Completed summaries only count. Attempts are coalesced, at most
once per version and no sooner than 120 days after the last attempt. Manual
store-link handoffs share that cooldown. The app cannot know whether the store
displayed its dialog or whether someone reviewed it. No satisfaction question,
star target, reward or review-dependent feature. Counters stay local and reset
with "Alle lokalen Daten löschen". No payment CTA is part of this area.

Installed builds never ask a server whether they may start and never show an
update demand. Profil names the installed version as information only. Direct
APK installs remain fully usable without Google Play; the install channel is
read only for feedback metadata and for offering a rating link to actual store
installs.

The desktop apps cover interactive search, price comparison, stored watches,
journeys and profile settings. Background checks, local notifications and app
deep links remain mobile-only until Electron receives dedicated capability
implementations; desktop copy must not promise those mobile-only behaviours.
Desktop updates are downloaded by the Electron main process and use
electron-builder blockmaps when the current and target releases support a
differential transfer.

An explicitly stored alarm for today is checked immediately, remains available
to ordinary background runs, and ends at midnight or once no bookable departure
remains. Background execution still has no guaranteed time.

## Truthfulness rules

- Historical reliability is not a prediction for the travel day.
- A historical usual-arrival time is the scheduled arrival shifted by the
  measured median. It remains historical evidence; only the live companion may
  call DB's current destination time an expected arrival.
- The live model is an uncertainty bound around DB's current destination time,
  not a replacement forecast. Outside its measured horizon it remains absent.
- A price drop is not money saved; the app does not know what was booked.
- Kilometres are not shown until tracked journeys contain a reliable distance.
- A partial fare never stands in for a complete ticket price.
- An operator fare is shown as the full journey price only when the operator
  serves both requested endpoints or every required connector has a confirmed
  price. Otherwise the total stays unknown.
- A missed arrival capture never becomes zero delay or a punctual journey.
- Background checks have no promised schedule.
- Displayed prices are advisory; the operator's checkout price is binding.
- Compensation is a non-binding estimate; DB decides the claim.

## Technical position

Every DB-data request runs on the traveller's device. There is no Bahnsparer
rail-data or sync backend and no Bahnsparer account. Capacitor uses native HTTP;
Electron sends the same validated request shape through a narrow preload bridge
to its main process. The DB APIs do not support browser CORS and reject ordinary
server clients. An optional DB-account connection uses OAuth with PKCE and keeps
its refresh token in the native secure store; it imports journeys but never
syncs credentials. The request budget is scarce, so everything answerable from
local data stays local.

On iPhone and iPad, the traveller may explicitly enable private CloudKit sync
for WatchConfig, tracked journeys, saved routes and search settings. Price
history, notification state, local recovery copies and DB credentials remain
device-local. Sync is fail-open: local use continues offline, then retries on a
later launch or resume. There is no file-export workflow and no custom sync
server.

The route overview remains a local SVG from DB's train-run polyline. Opening
"Meinen Zug auf der Karte ansehen" lazily loads an OpenFreeMap basemap directly
from the device. That service receives the IP address and viewed map area, not
the train number, ticket or device GPS. Train geometry and the estimated point
are rendered locally; the point changes only after a successful DB run response
and stays at its last position when data are stale. No background GPS or
Bahnsparer rail-data backend is used. Arrival sharing remains a text snapshot;
there is no automatically updating public journey link.

## Brand and voice

Bahnsparer is independent of Deutsche Bahn AG and every other operator. No DB
red, DB cube or copy implying endorsement. German is the default interface and
uses direct `du` wording; the complete English interface uses equally plain,
direct wording and concrete outcomes. Neither language uses slogans that hide
what the app does.

## Product principles

1. Price, time and reliability belong in one decision.
2. The alert and live journey are products, not leftovers from the search.
3. Unknown data stays unknown.
4. Local data should answer before another network request is spent.
5. Every top-level area must save time or money.
6. The installed artifact on each supported platform is the verification target.
