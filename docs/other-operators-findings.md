# Other rail operators: current integration evidence

Measured first on 2026-08-09, refreshed on 2026-08-22 and expanded through
2026-09-09 against the live provider interfaces. The current app has three
separate provider capabilities: independent journey search, comparison of the
same selected journey in another shop, and separate-seat comparison.

The first measurements asked whether another operator could beat DB on one
selected journey. The current implementation answers a broader question: which
providers can add their own journeys, which can sell the same journey more
cheaply, and which can reserve the same seat separately?

All providers start enabled and can be switched off individually in Profile.
The switches follow capabilities. Disabling a seller comparison never removes
the DB journey.

## Current scoreboard

| Provider | Independent journey search | Same-journey seller | Calendar and alerts | Saved journey |
| --- | --- | --- | --- | --- |
| **DB** | main search | normal booking always visible | yes | full DB live data |
| **FlixTrain** | own and partner trains | n/a | yes | DB live data when matched, otherwise planned data |
| **Westbahn** | own trains | n/a | yes | DB live data when matched, otherwise planned data |
| **Leo Express** | own trains | n/a | yes | DB live data when matched, otherwise planned data |
| **RegioJet** | direct own trains | n/a | yes | DB live data when matched, otherwise planned data |
| **GoVolta** | own trains | n/a | yes | DB live data when matched, otherwise planned data |
| **European Sleeper** | own trains | automatic | yes | DB live data when matched, otherwise planned data |
| **Snälltåget** | own trains | automatic | yes | DB live data when matched, otherwise planned data |
| **MÁV** | complete international journeys | automatic | yes | DB live data when matched, otherwise planned data |
| **PKP Intercity** | own trains, one end in Poland | automatic | yes | DB live data when matched, otherwise planned data |
| **SNCF Connect** | removed | removed | removed | removed |
| **ČD** | own trains, one end in Czechia | automatic | yes | DB live data when matched, otherwise planned data |

The separate-seat comparison includes ČD, MÁV and ÖBB. Benchmarks can be
re-run locally with `npm run benchmark:providers` from `app/`.

PKP Intercity and ČD search independently again since 2026-09-08. The gate is
the country their own shop sells from - one end in Poland, one end in Czechia -
rather than the station pairs that were measured first, which is what had left
a traveller looking at Leipzig -> Wrocław with DB fares only. Both remain
automatic shops for an exact selected ticket, and ČD still supplies cheaper
separate seats. Each host keeps its own pacing lane and its own Profil switch.
SNCF Connect is removed instead of remaining a research canary because its
CAPTCHA and trusted-touch checkout are not a dependable automatic path.

## Live checkout smoke on 6 December 2026

Run from Max's Mac with `npx tsx scripts/operator-checkout-smoke.ts
--only-provider <id> --day <YYYY-MM-DD>`, each result repeated against the
v1.28.5 source to separate provider changes from code changes.

- DB answers curl to `int.bahn.de/web/api/reiseloesung/orte` with
  `403 OPS_BLOCKED` from this network, while the desktop app's own Electron
  transport gets 200 with the `@i=U×…` station codes. The smoke now hydrates its
  stations through that Electron bridge; before, the DB client silently fell
  back to Vendo ids without the codes, so the MÁV and ČD gates refused every
  sample.
- MÁV München Hbf -> Budapest-Keleti (15 Dec), Snälltåget Berlin Hbf ->
  Stockholm C (15 Dec) and European Sleeper Hamburg-Harburg -> Bruxelles Midi
  (18 Dec) reached the provider checkout ("ready").
- Snälltåget sold only private compartments on the direct train of 29 Dec, and
  its search returned no products for mid-January yet. The adapter prices seats
  only, so pin `--day` around holidays.
- ČD Berlin Hbf -> Praha hl.n.: CD names the departure "Berlin Hbf (tief)" with
  its own key 8098160, so the opened-day fare check found no key for DB's
  Berlin Hbf (8011160) and rejected every candidate (`station-key`), on v1.28.5
  as well: an opened day showed no ČD trip for this route. Max approved treating
  Berlin Hbf (tief) as Berlin Hbf; on a route that trusts CD's station names, a
  direct train now hands the fare check the two keys CD returned. The smoke then
  reached ČD's checkout for 15 Dec.
- PKP Intercity Berlin Gesundbrunnen -> Warszawa Centralna (10, 11 and 15 Dec):
  `Pociagi` lists 8 EC trains from Berlin Hbf, and every `Sprzedaz` answers
  error 254 "No offers fulfil the criteria". From Berlin Hbf the same search
  prices Super Promo International (157.75 PLN on 10 Dec), so the smoke sample
  now starts there.
- PKP's checkout card writes "Berlin Hauptbahnhof" where DB writes "Berlin Hbf",
  so the page check never found the origin and every Berlin Hbf checkout failed
  (`connection`), on v1.28.5 as well. The check now also accepts "Hbf" spelled
  out; train number and both times still have to match the exact card.
- `npm run operators:smoke`: Leo Express answers error 1160 "Auf dieser Strecke
  fahren wir nicht" for Frankfurt (Main) Süd -> Praha, and GoVolta's
  `api/live_calendar` sits behind a Cloudflare 403 page, from curl and from
  Electron alike. Flix, Westbahn and RegioJet passed.
- `npm run reservations:checkout-smoke`: its DB side uses curl and got no DB
  seat prices (the `OPS_BLOCKED` above). ČD's seat checkout reached its
  confirmed reservation price in one of three runs on the current source and
  in two of three on v1.28.5. Both versions inject byte-identical page
  scripts, and the miss is the same 20-second wait for the price button.

## RegioJet measurement on 9 September 2026

RegioJet's official booking frontend calls the anonymous public-web API at
`https://brn-ybus-pubapi.sa.cz/restapi`. No account, key, cookie or client
secret is needed for its location list, city-pair map, day search or selected
route detail. This is an observed web interface, not a documented developer
API or an assurance of continued access.

The generated route asset reads the German `consts/locations` and
`consts/cityPairs` responses. It currently contains 104 available train
stations in 85 cities and 1,574 directional direct city pairs on which the
provider advertises train service. The train network reaches Austria, Czechia,
Hungary, Poland, Slovakia and Ukraine. Bus-only stations and pairs never enter
the asset; a city that sells both bus and train remains eligible, but every
individual runtime result must contain `TRAIN` and no other vehicle type.

The exact station query Prag Hbf -> Wien Hbf for 13 October 2026 returned 12
direct trains in one response. RJ 1031, 06:01-10:21, carried a 12.90 EUR
headline and 384 free seats. Its detail response confirmed four bookable
classes from 12.90 to 27.90 EUR, exact station ids, one train section and the
fare conditions. Repeating `REGULAR` twice doubled the headline from 12.90 to
25.80 EUR, so the day response is a party total rather than a per-person fare.

The adapter deliberately takes the narrow path:

- exact train-station ids on both ends, requested day, zero changes and a
  positive EUR total;
- adults, seniors, accompanied under-sixes and youths with an exact age; an
  18-26-year-old uses the regular fare because the cheaper category requires
  an ISIC assumption the app does not ask about;
- no 6-14 child, dog, bicycle or first-class comparison until each can be
  mapped to a complete price without another product question;
- one request per day, one-second serial spacing and the shared in-memory day
  cache; a failed response stays unknown and never hides DB;
- an official station/date/party search URL with `route-day` precision. The
  traveller confirms the departure again on RegioJet.

The API answers the official `regiojet.com` Origin but rejects the app's web
origins. Native CapacitorHttp and the Background Runner use their native HTTP
stacks; browser development and Electron therefore carry a narrow allowlist
for `GET /restapi/routes/search/simple`. The provider's Profil switch is the
immediate user-facing kill switch if the public interface changes.

## Audit on 2 September 2026

Triggered by a user who had never seen a non-DB price and asked whether the
providers work at all. Every provider was run on three levels the same day:
adapter against the live interface (curl / vitest), the web development build
(Vite relay), and the built Electron desktop app with its production checkout
bridge (Playwright `_electron`, read-only, no booking pressed).

| Provider | Adapter live | Web build | Desktop app | Note |
| --- | --- | --- | --- | --- |
| FlixTrain | smoke pass | calendar + rows | - | `maxTransfers` now binds every provider (registry) |
| Westbahn | smoke pass | rows Muenchen -> Wien Westbahnhof | - | not sold to Wien Hbf (connection map) |
| Leo Express | smoke pass | rows + calendar Frankfurt(M) Sued -> Prag Hbf | - | Czech spelling "Praha hl.n." resolved no station; exonym alias added |
| GoVolta | smoke pass | no trips 3-9 Sep Amsterdam -> Berlin | - | runs on few days; the smoke scans up to 180 days |
| European Sleeper | 1 trip, exact fare | calendar only (day list needs checkout) | 1 row + seller (7 EUR dearer) | night train: hidden by the default `ohne Nachtzug` filter |
| Snalltaget | 2 trips, exact fare | calendar only | **no row, seller check failed** | token GET sent `body: ''`; Electron validator rejects a GET with a body. Fixed: `body: null` |
| MAV | 1 trip, exact fare | calendar only | seller (6,01 EUR dearer), seat 740 HUF vs 5,50 EUR | seat stations: Budapest-Keleti, Wien Hbf, Muenchen Hbf only |
| PKP Intercity | **curl timeout** (TLS ok, no HTTP bytes, IPv6-only host) | calendar only | seller 152,51 PLN, 2,78 EUR cheaper | only Berlin Gesundbrunnen, not Berlin Hbf |
| CD | benchmark bridge rejects `persistWebViewData: true` since 1.12.0 | calendar "ca." marker Berlin -> Praha | seller 418 CZK, 2,69 EUR cheaper; seat 74 CZK vs 5,50 EUR on 6/8 ICE routes | live API healthy; the collector, not the adapter, is stale |
| OeBB seat | - | - | no quote Muenchen -> Wien | both ends must be Austrian (`81xxxxx`) |
| SNCF | not run | disabled | disabled | canary only |

Why a traveller rarely saw any of this: every route gate was a short list of
exact station pairs (Berlin Gesundbrunnen -> Warszawa, Muenchen -> Budapest,
Berlin -> Praha, Berlin/Hamburg -> Stockholm, Muenchen -> Wien Westbahnhof),
the five international shops list day rows only where a checkout runtime
exists (Android, iOS, desktop - never the web build), two of them are night
trains the default filter hid, and the seat providers other than CD cover a
handful of stations. Remaining gaps after this audit: calendar markers still
compare provider and DB station names verbatim, so a Czech or Polish spelling
lists rows but earns no cell marker; the benchmark's CD bridge needs the
runtime's `persistWebViewData` contract; PKP's host answers Chromium but not
curl today.

## What changed on 8 September 2026

Triggered by mydealz: a traveller checked Leipzig -> Wroclaw, saw DB's 34,99
EUR and PKP's own 104,44 zl side by side, and asked where the difference had
gone. It had gone into the gate. PKP's and CD's operator adapters were
complete, measured and simply absent from `createOperators`, so nothing asked
them anything.

- Both are registered again and reach the day list, the calendar and background
  alerts. PKP resolves any DB station id, because PKP's own international search
  speaks DB's seven-digit numbering; CD resolves any pair with one Czech end.
- The default `ohne Nachtzug` filter is gone, so the two night trains named
  above are no longer hidden from the traveller who searched for them.
- `refreshCd` in `scripts/stations/cd.mjs` had been written, exported and never
  called - which is why the shipped Czech-name asset held one station. It is
  called now, its sweep only follows the characters CD returns, and its prefix
  comparison folds diacritics.
- Still open: a complete CD sweep walks CD's whole European station list through
  50-row pages (`iMaxCount` above 50 answers with 10, measured 2026-09-08) and
  did not finish in one sitting, so the generated asset is unchanged. It only
  supplies a Czech spelling where DB answers with a German exonym, and DB
  returns the Czech name for most Czech stations.
- Still open: the same-journey seller comparison for PKP cannot be widened the
  same way. PKP echoes DB's numbering for German stops but answers with its own
  internal codes for Polish ones (Warszawa Centralna comes back as 242), and
  comparing a journey DB planned requires naming every station back.

## Historical refresh on 25 August 2026

This section records what the benchmark implementation exposed at the time.
The 2 September shipping decision above supersedes its PKP, ČD and SNCF
independent-discovery claims.

- Five enabled provider adapters independently search the selected day, price
  the complete requested party and prepare an automatic fare-level checkout:
  European Sleeper, Snälltåget, MÁV, PKP Intercity and ČD. SNCF discovery stays
  monitored as an Android canary but is absent from every user-facing surface.
- The same five adapters expose bounded calendar and background scans. Provider-only
  days can therefore price a calendar cell and trigger a price alert even when
  DB has no complete fare.
- Every provider trip can be saved under `Fahrten`. Bahnsparer resolves it
  against DB Vendo for live data when possible. Without a match, planned times
  remain available and the UI explicitly says that no live data is available.
- The seller registry separately checks the exact selected journey at ČD, PKP
  Intercity, MÁV, European Sleeper and Snälltåget. The DB action
  remains visible, and each seller is individually switchable.
- In 60 fixed independent searches, 57 returned at least one trip. Together the
  providers returned 185 trips; all 185 had a complete price and prepared fare
  handoff. One search was unavailable and two failed. The benchmark was
  read-only and did not open booking pages.
- A separate production-bridge checkout smoke opened, showed and closed the
  exact fare state at MÁV, ČD, European Sleeper, Snälltåget and PKP. SNCF was
  not marked green: after the DataDome refresh returned 200, its exact BFF call
  received an active CAPTCHA challenge before a fresh trip or checkout could be
  created. A fresh Android run on 30 August reached the exact SNCF price again,
  but its responsive checkout required a trusted touch that injected scripts
  cannot provide. SNCF therefore remains fail-closed in search, alerts and
  seller comparison and does not remove the normal DB result.

## Earlier provider measurements retained

- Westbahn's public ticketshop exposes `timetable/get-timetable` with departures,
  Standard/Comfort/First fare components, child and bicycle components. Six
  bounded repeats returned 200. The response prices fare components, so the
  adapter composes the requested party rather than treating one component as a
  total.
- Leo Express exposes `graph.leoexpress.com/le`. Its public search returns the
  party total, Economy, Business and named sleeper classes, capacity and
  train/bus legs; six bounded repeats returned 200. A fallback response may move
  to the next available date, which the adapter rejects for the requested day.
  Leo also offers a contractual API programme for metasearch systems; the
  current adapter uses the public web query and records that stability risk.
- GoVolta's `api/live_calendar` returns a long selling horizon with per-person
  base fare, Economy/Premium supplements, times, actual stops and availability.
  Three bounded repeats returned 200. The adapter caches that horizon in memory
  so opening another day does not repeat the same large request.
- The shipped route gates now come directly from public booking assets:
  Westbahn exposes 62 stations plus its directional `connectionMap`, Leo ships
  163 active train stations in its German search bundle, and GoVolta's live
  form currently exposes exactly Amsterdam, Amersfoort, Deventer and Hengelo
  towards Berlin. The earlier tentative Hannover/Braunschweig/Magdeburg/
  Osnabrueck/Bad Bentheim entries and the reverse GoVolta direction were removed
  because the live form does not offer them.
- `npm run operators:smoke` passed against all four live sources on 22 August:
  two-adult Flix; Westbahn with two adults, adult plus child, bicycle, Standard,
  Comfort and First; Leo with adult, senior, child, an 18-year-old, bicycle,
  Economy and Business; and four-person GoVolta Economy/Premium from one cached
  calendar request.
- Westbahn's browser checkout accepted the generated route/day handoff for
  Muenchen Hbf -> Wien Westbahnhof and carried a selected 53.99 EUR Standard
  fare through tariff and seat selection to the final non-binding cart action.
  No purchase or cart submission was made. The multi-party/class figures remain
  part of the same pre-publication live smoke gate.

## ÖBB: ticket search and seat reservations take different paths

`shop.oebbtickets.at` answers a plain request with **403** and a 94 KB
"Zugriff vorübergehend eingeschränkt" page. A real Chrome gets the interstitial
too - `Just a moment...`, then a Turnstile widget with a literal
"Verify you are human" checkbox (Ray ID `a287180ffd50ef17`).

The legacy host every open-source OEBB client uses,
`tickets-mobile.oebb.at/api/domain/v4/init`, is **dead**: 503 on three
consecutive tries, and it resolves to OEBB's own IP rather than Cloudflare's, so
it is retired rather than blocked. `tickets.oebb.at` 302s to the Cloudflare host.

This remains the reason why ÖBB is not enabled as an automatic ticket seller:
the fixed Munich–Vienna cohort also produced no measured price win. It is not a
blanket statement about every ÖBB feature. The separate-seat registry has its
own automatic resolver, exact price validation and official booking handoff, so
ÖBB reservations are enabled independently of the ticket seller.

On 2026-09-10 a patch removing the separate-reservation adapter's Austria-only
country filter was tested, then deferred from 1.20.0. Its existing exact station
records could admit Munich–Austria requests. A live quote for RJX 63 on 2026-09-11, München Hbf
Gl.5–10 09:13 to Wien Hbf 13:32, returned 3 EUR and a prepared exact handoff.
The checkout did not reach its ready state: a traced production Electron
harness attempt hit HTTP 403 and a Cloudflare challenge on the official page,
then the hidden window closed. The live handoff remains an open verification
gate. The patch is preserved in `docs/web-media/oebb-coverage-deferred.patch`,
not enabled in release source. This is bounded station-record coverage,
not a universal ÖBB station lookup; see `seat-reservation-findings.md` for the
remaining ČD, ÖBB and MÁV coverage contracts and the failed Salzburg probe.

## DB never sells the extension cheaper, so the trick cannot be derived

Berlin Hbf -> X, 2nd class, one adult, `angebote/tagesbestpreis`:

| Day | Muenchen | Kufstein | Innsbruck | Salzburg | Wien |
| --- | --- | --- | --- | --- | --- |
| 2026-08-12 | 39.99 | 67.99 | 69.99 | 39.99 *(Teilpreis)* | 89.99 |
| 2026-08-15 | 49.99 | 72.99 | 80.99 | 50.99 | 67.99 |
| 2026-08-22 | 29.99 | 75.99 | 79.99 | 29.99 *(Teilpreis)* | 37.99 |
| 2026-09-08 | 17.99 | 17.99 | 48.99 | 17.99 *(Teilpreis)* | 37.99 |

The extension is never below the domestic leg. DB prices its own Europa-Spezial;
the saving the trick depends on is OEBB's Sparschiene, a different fare product
that only OEBB sells. Note also how often Salzburg comes back flagged
`teilpreis` - the partial-fare trap `bahnsparer-db-api.md` describes, arriving
exactly where a naive comparison would want to use it.

## Flix: the one that works

Base: `https://global.api.flixbus.com`. No key, no session, no auth header.

```
GET /search/autocomplete/cities?q=<name>&lang=de&country=de
GET /search/service/v4/search
      ?from_city_id=<uuid>&to_city_id=<uuid>&departure_date=DD.MM.YYYY
      &products=%7B%22adult%22%3A1%7D&currency=EUR&locale=de
      &search_by=cities&include_after_midnight_rides=1
```

Booking hand-off:

```
https://shop.flixbus.de/search
  ?departureCity=<uuid>&arrivalCity=<uuid>&rideDate=DD.MM.YYYY&adult=N
  &departureStop=<uuid>&arrivalStop=<uuid>
```

Not `shop.flixtrain.com` - that host does not resolve.

**`departureStop`/`arrivalStop` are the two that matter, and they were nearly
missed.** They are not guessable: the first attempt assumed no per-connection
targeting existed, because clicking a result never changes the shop's URL and
the API response carries no booking link. The parameter names came from reading
the shop's own search bundle
(`d3k6pebee3cv6.cloudfront.net/search-mask/robotnik/current/main.*.js`), which
declares the whole schema in one object:

| field | URL param |
| --- | --- |
| departureCity / arrivalCity | `departureCity` / `arrivalCity` (int or uuid) |
| departureDate / returnDate | `rideDate` / `backRideDate`, `dd.MM.yyyy` |
| departureStop / arrivalStop | `departureStop` / `arrivalStop` |
| filters | `filters` |
| passengers | `adult`, and siblings set the same way |

Measured on Koeln -> Hamburg, 16.08.2026: the city-only link listed **16**
itineraries including coaches and departures from Messe/Deutz and Koeln
Flughafen; adding the two stop ids listed **2** - the 11:01 and the 17:01 from
Koeln Hbf. The stop ids come straight from the search response's
`departure.station_id` / `arrival.station_id`.

There is still no per-RIDE URL, so the traveller picks between the remaining
rows. Station UUIDs passed as `departureCity` are rejected (the page title
renders empty), and `search_by=stations` still validates the ids as cities.

### Seven things measured, each of which changed the code

1. **It sends CORS.** `access-control-allow-origin` reflects the caller's
    Origin, so a browser tab reaches it directly. Flix needs no dev relay, and
    `vite.config.db-relay.ts`'s `int.bahn.de` allowlist stays as narrow as it is.
2. **One search covers a whole day.** Berlin -> Koeln returned 57 itineraries in
    one 7.6 KB response, so a 28-day calendar is 28 requests, not 28 x n.
3. **Its rate limit is its own.** Ten rapid day-searches: ten 200s, no 429,
    13 s wall at concurrency two. A Flix request does not bring a DB 429 closer,
    which is why scanning both hosts is not "double the budget".
4. **`price.total` is the PARTY total**, not per person - `adult=2` returned
    exactly 2x the `adult=1` figure (17.98 vs 8.99).
5. **An unrecognised `products` key returns ZERO results** rather than being
    ignored. That is the opposite of DB's behaviour, and it is why an
    unmappable party is refused instead of approximated. `children` IS accepted
    and priced - at the full adult fare on the measured route - but its age band
    is undocumented, so mapping DB's `KIND` onto it would price a different
    person. Adults only until that band is measured.
6. **`platform_fee_in_price_required` was true**, and `total_with_platform_fee`
    exceeded `total` by 0.99 EUR. That gap is wider than several measured
    DB-vs-Flix differences, so quoting `total` would flip a comparison.
7. **Half the "train" results are not FlixTrain.** On one Berlin -> Koeln day,
    four of eight bookable train itineraries carried a `nationalexpress` leg -
    a Flix PARTNER brand. The brand map distinguishes `core` from `partner`, and
    the app names the operator from it rather than assuming.

### The filter is load-bearing

That same day returned 26 bus-only, 10 train+bus, 9 train-only, 10 train+train
and 2 bus+train. Filtering to train-on-every-leg matters more than it looks:

```
train-only cheapest, fee included : 34.98 EUR   <- the honest answer
unfiltered cheapest, fee included : 31.97 EUR   <- what a missing filter gives
```

The wrong answer is **cheaper**, so a broken filter does not look broken - it
looks like a better deal, against a ten-hour coach. `tests/fixtures/flix-search-berlin-koeln.json`
keeps a real trimmed payload with all five shapes so this stays covered.

### A search option binds Flix too - measured 2026-09-02

Coburg -> Berlin Suedkreuz, ten days, `maxUmstiege: 0`: DB returned three direct
ICEs per day (67,99-79,99 EUR). The Flix search for the same corridor returned
"DB Regio + FlixTrain" itineraries with one change at 27,98-58,48 EUR every
day - train on every leg, so the train-only filter kept them, and nothing
applied the transfer limit to a provider. Every calendar cell then carried the
Flix fare under a "DB" badge, because the badge shortened the brand running
the first leg. The registry now drops any provider trip whose `changes` exceed
the search's `maxTransfers`, on every surface, and the calendar badge names the
seller (`FlixTrain`) with the operating brands in its title.

## Matching a DB station to a Flix city

For the direct-train comparison introduced in 1.30.0, the city match only decides
which Flix search to run. The list groups a departure only when the actual boarding
and alighting stops, scheduled times and operator identify one direct FlixTrain.
The stop-specific shop link opens the list for that day. On 7 December 2026 the
shop listed three Berlin–Heidelberg departures for 14 December, including the
selected 13:52–18:57 train at €43.38. See the [launch-day DB measurements](db-api-findings.md#sales-opened-on-7-december-2026)
for the separate ICE fare and the 16-minute connection to Stuttgart.

⛔ **Never match by name.** Flix's autocomplete is fuzzy, and its top hit for a
DB station name is routinely a different city:

```
"Koeln Hbf"   -> Berlin      "Hamburg Hbf" -> Berlin      "Bad Toelz" -> Koblenz
```

`flix-route.ts` matches on **coordinates**, with the name as a **veto**: the
nearest Flix city within 15 km that shares a normalised name token wins.
Coordinates pick which candidate; the shared token decides whether the nearest
one is the same place at all - without it, Ludwigshafen resolves to Mannheim and
Offenbach to Frankfurt, pricing a train from a station the traveller is not at.
Verified to resolve to themselves: Berlin, Koeln, Frankfurt, Hamburg, Leipzig,
Duesseldorf, Stuttgart, Essen, Ludwigshafen, Offenbach, Fuerth. Verified to
resolve to nothing: Muenchen (`has_train_station: false`) and Bad Toelz.

The list is **shipped**, not fetched - `src/lib/flix-cities.ts`, 584 cities,
regenerated by `scripts/fetch-flix-cities.mjs`. That is what lets an unserved
corridor cost zero requests, which is most corridors. The staleness it buys runs
in the safe direction: a city added after the last regeneration makes the app
SILENT about a comparison it could have made, never wrong about one.

It costs the Background Runner bundle ~57 KB (bundle 128 KB total). Coordinates
are rounded to 4 decimals - about 11 m, far finer than a 15 km match needs.

## The carrier fare is not always the journey fare

Added 2026-08-18 after the FareWeave comparison.

Flix searches by city, while the traveller chooses DB stations. A result for
Berlin Suedkreuz can therefore appear for a search from Berlin Hbf. The carrier
fare is true for the Flix leg, but it is not the price of the requested journey.

Bahnsparer now resolves the actual provider stop and treats the fare as directly
comparable only when both endpoint names match the requested stations after
conservative normalisation. An unresolved or different endpoint remains
unknown in the calendar and background checks. Those request-budgeted paths do
not start extra DB searches to manufacture a total.

In the foreground, the traveller can explicitly complete the journey. The
completion has these invariants:

- at most one rail-only DB search before the operator leg and one after it;
- at least 30 minutes between separately booked tickets;
- no bus connector;
- a Deutschlandticket connector costs zero only when DB explicitly returns a
  Deutschlandticket-only journey;
- a partial connector fare never produces a total;
- at most two results survive: the cheapest complete journey and the fastest
  non-dominated complete journey;
- when a stop or connector cannot be resolved, the UI keeps the known carrier
  price but labels the total as unknown.

This is deliberately stricter than adding the cheapest nearby DB fare to every
Flix result. It protects both goals of the product: the price covers the whole
requested journey, and the displayed duration includes the extra travel and
ticket-change buffer.

## Legal standing

Same as `bahnsparer-db-api.md`: an undocumented API used without permission.
Moving the requests onto user devices changes who makes them, not whether they
are authorised. Flag before any public launch.

The OEBB trick itself - buying a longer ticket and getting off early - is
reported in the German press as a legal grey area. The app does not implement
it, does not recommend it, and cannot price it, so nothing here depends on
settling that question.
