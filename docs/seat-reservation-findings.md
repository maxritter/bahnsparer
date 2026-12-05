# Seat reservation findings

## Mixed providers across trains — 2026-09-10 source update

The comparator now quotes each eligible provider/train pair once instead of
discarding a provider unless it supports every train in the journey. It keeps
whole-provider offers and adds a cheaper mixed-provider option only when every
reservable train has a complete convertible quote. A failed train or provider
does not discard valid quotes for other trains. FX lookups are shared per
currency, and missing/invalid conversion never becomes a zero-priced seat.

The comparison still uses DB's one reservation fee for the whole journey.
Each train retains one continuous reservation, its own provider identity,
native price and exact booking action. Booking refreshes the corresponding
provider/train before opening; no synthetic `mixed` provider is called. A mix
does not appear when an equally cheap single-provider option exists. Splitting
one train's reservation at intermediate stops is explicitly out of scope.

Deterministic contracts: `reservation-mixed-providers.test.ts` and
`split-and-mixed-providers.test.tsx`. These prove comparison and UI behavior,
not live availability on every route. Existing provider coverage restrictions
below remain unless independently verified and changed.

## Coverage verification — 2026-09-10, 1.20.0 preparation

The tested, deferred ÖBB patch determines coverage from its existing exact
provider station records instead of requiring both DB station IDs to start
with `81`. This makes the already supported Munich station records usable for
separate reservations to/from the resolved Austrian stops. It is not a new
universal station lookup: the records still cover München Hbf and Gl.5–10,
Wien Hbf and Salzburg Hbf. An unknown station remains unsupported, and a
known station pair still needs an exact, priced provider result. It is NOT
enabled in the 1.20.0 release source: the live checkout proof below failed.
The implementation and its tests are preserved in
`docs/web-media/oebb-coverage-deferred.patch`; no work was discarded.

A bounded live check on 2026-09-10 returned **3 EUR** for **RJX 63**, travel
date **2026-09-11**, **München Hbf Gl.5–10 (8098262), 09:13 → Wien Hbf
(8103000), 13:32**, second class, one seat. The adapter prepared the exact
one-use booking handoff. The checkout page was **not opened** in this check;
it proves the live quote and prepared handoff, not a completed browser handoff
or purchase. A subsequent attempt using the production Electron checkout
harness and shared provider infrastructure obtained the same fresh 3 EUR
quote, then failed with `Anbieter-Checkout geschlossen`. One bounded traced
rerun classified the failure: the official `/en/ticket` page returned HTTP
403 and navigated to a Cloudflare `__cf_chl_rt_tk` challenge URL before the
hidden window closed. It was not a harness provider-ID rejection. The
harness increments its opened counter only after the desktop `loadURL`
operation returns an ID, so its zero opened/shown counts do not mean that no
hidden window was created. No fare-bound ready state was reached and there
were zero cart/order/payment requests. This leaves the
live international checkout handoff unverified; the unit handoff contract is
not a substitute for that missing runtime proof. The restored probe and
trace are in `tmp/reservation-coverage-probe.mts` and
`tmp/reservation-coverage-handoff-2026-09-10.{json,log}`. The harness's
`oneUseHandoffConsumed` field receives the caller's success flag; it does not
independently establish whether the store consumed the token on this failed
attempt.

A subsequent Munich–Salzburg request failed; that is unknown
availability, not a measured absence of reservations.

The deferred patch's deterministic regression passes the Munich–Vienna request through the
production station resolver, the six-request reservation quote contract and
the one-use handoff store. Different train numbers, departure times and
destination stations cannot reuse the quoted reservation. Unknown or
mislabelled stations, cancellations, first class and multiple seats remain
unsupported. Existing checkout tests cover the separate-reservation flow.

Broader changes are deliberately deferred from this bounded preparation:

- **ČD:** Germany-only search suffixes and direct DB-ID/SR70 equality must be
  replaced together in both quote and browser handoff. The measured Prague
  alias (`5400014 → 5457076`) alone does not provide a general station identity
  contract; the generated Czech asset currently supplies a name, not a
  complete provider-ID crosswalk. An international ticket fixture does not
  prove the separate-reservation dialog and final handoff.
- **ÖBB:** extending beyond the existing records needs a verified provider
  station lookup, including search/meta-station and returned EVA identity.
  Removing the country filter does not establish that lookup.
- **MÁV:** station coverage already comes from its generated provider network
  and DB international codes. The reservation parser verifies an international
  EUR/HUF, single-seat fare with an unheld place reservation. Removing the
  Hungarian-endpoint restriction needs live proof of that same quote and
  handoff contract outside Hungary; a network station entry alone is
  insufficient. No MÁV restrictions were loosened.

The older measurements below retain their original dates and are not current
1.20.0 availability guarantees. No cart, order, payment, passenger or seat-hold
operation was performed during this coverage check.

Measured 2026-08-24 against the live English ČD e-shop. No reservation was
purchased; every check stopped at the priced reservation dialog before the
shopping cart.

## Manual discovery result

For eight tested direct long-distance connections, ČD offered a separate seat
reservation for 74 CZK per person and train. The dialog supported automatic
allocation plus manual carriage and seat entry.

| Route | Train | Result |
|---|---|---:|
| Berlin Hbf - Frankfurt(Main)Hbf | ICE 1131 | 74 CZK |
| Hamburg Hbf - München Hbf | ICE 583 | 74 CZK |
| Köln Hbf - Berlin Hbf | ICE 555 | 74 CZK |
| Fulda - Nürnberg Hbf | ICE 783 | 74 CZK |
| Montabaur - Siegburg/Bonn | ICE 1612 | 74 CZK |
| Münster(Westf)Hbf - Bremen Hbf | ICE 618 | 74 CZK |
| Leipzig Hbf - Hannover Hbf | IC 2046 | 74 CZK |
| Dresden Hbf - Berlin Hbf | railjet 384 | 74 CZK |

ICE 1131 cost 74 CZK in both second and first class. A Berlin - Frankfurt
connection using ICE 1505 and ICE 597 cost 148 CZK, confirming that ČD charges
once per reservable train. A regional Berlin - Potsdam connection offered no
reservation.

At the latest available ECB reference rate during the check, 1 EUR equalled
24.153 CZK. That makes 74 CZK about 3.06 EUR. Against DB's separate
second-class reservation at 5.50 EUR, the checked ČD price was about 44 percent
lower. Card issuers may use a different exchange rate or charge a foreign
currency fee.

## Automated comparison result

The implemented check repeats the public e-shop flow without adding a ticket to
the cart: bootstrap the ČD session, search the exact route and time, require one
unique match by station IDs, train number and scheduled times, select
`isBuyOnlyReservation`, and call the same reservation-price calculation used by
the page. It does not call the booking, basket or payment operations.

A second live matrix on 2026-08-24 tested journeys for 2026-09-07. DB returned
the exact autonomous reservation fee of 5.50 EUR for all eight selected
connections. ČD returned 74 CZK for six and no offer for two:

| Route | DB | ČD |
|---|---:|---:|
| Berlin Hbf - Frankfurt(Main)Hbf | 5.50 EUR | 74 CZK |
| Berlin Hbf - München Hbf | 5.50 EUR | 74 CZK |
| Berlin Hbf - Hamburg Hbf | 5.50 EUR | 74 CZK |
| Köln Hbf - Hamburg Hbf | 5.50 EUR | 74 CZK |
| München Hbf - Berlin Hbf | 5.50 EUR | 74 CZK |
| Hannover Hbf - Berlin Hbf | 5.50 EUR | 74 CZK |
| Frankfurt(Main)Hbf - Berlin Hbf | 5.50 EUR | unavailable |
| Hamburg Hbf - Köln Hbf | 5.50 EUR | unavailable |

The ECB observation for 2026-08-24 was 24.1 CZK per EUR. The six available ČD
offers therefore equalled about 3.07 EUR, 44 percent below DB. Availability is
connection-specific; the app must never replace an unavailable or failed ČD
check with the benchmark price.

The live matrix initially rejected the Berlin routes because DB called the stop
`Berlin Hbf` while ČD called the same EVA station `Berlin Hbf (tief)`. Display
names are not identity. The final matcher requires the numeric origin and
destination station IDs in the connection list, then rechecks the train number
and scheduled departure/arrival in the reservation model.

## Product boundary

The CD provider adapter runs only when all of these conditions hold:

- one selected direct DB connection;
- second class;
- exactly one ICE, IC, EC or railjet leg;
- no cancellation.

Transfers, first class, regional trains and multiple reservable legs remain out
of scope for ČD. DB remains the reference and may still return its own exact
price. A first-class Flexpreis can already include a reservation, while two ČD
reservations in the manual check cost more than one separate second-class DB
reservation.

MAV and OEBB use their own exact station, itinerary, class and fare gates.
They do not inherit CD's route assumptions. A failed or unsupported provider is
silent while the other providers and the DB reference continue.

The comparison is provider-neutral. Each registered provider owns its support
gate, quote flow, booking instructions and request pacing. Currency conversion
is separate, ECB-backed and fail-closed. A percentage appears only when both the
DB reference and provider offer are live and a sufficiently fresh rate exists.

## Automatic handoff

ČD's public search produces a session-specific UUID after submission. Its own
share action links to the generic e-shop, not to the selected connection. The
stable train-detail URL contains the train and segment but no booking action.
Bahnsparer therefore cannot transfer the quote session into an ordinary
external-browser URL. A generic public link is not an acceptable handoff.

On the booking click, the app now creates a fresh isolated official ČD session,
submits route, date and time, selects the unique exact train in reservation-only
mode, and verifies the final price again. The provider page stays hidden until
the reservation dialog contains the expected train, endpoints, times and
`Procure for 74 CZK`. A visible cart control must be empty; the isolated desktop
session may omit that responsive control entirely. The traveller takes over at
that dialog and does not re-enter the connection.

The 2026-08-29 regression was ICE 1000, München Hbf to Berlin Hbf (tief),
30 August 2026, 19:18-23:23. The quote and opaque handoff were valid, but the
shared runtime pinned a settled ČD page only for provider id `cd`, not
`cd-reservation`. Electron therefore injected into a provisional navigation
context and never checked the loaded reservation page. The live regression now
requires the exact handoff to become one visible official checkout and then
closes it, with zero cart, order or payment requests. ČD WebViews also retain
their own DOM storage because disabling it crashes the current official page
bootstrap on Android; no Bahnsparer account or rail-data backend is involved.

The live handoff proof used ICE 1131 from Berlin Hbf to Frankfurt(Main)Hbf on
2 September 2026. It stopped before the Procure action, cart, passenger data,
order or payment. Any changed HTML, ambiguous train, mismatched price or redirect
outside the exact official flow closes the hidden session instead of showing a
generic page.

The official Ticket API supports reservation mode through flag `8192`, but each
request requires an `X-User` partner key. No partner credential is embedded in
the distributed app. The adapter instead reproduces the public
website's read-only price calculation with its normal anti-forgery token and
cookie session. Any HTML or endpoint change fails as unknown; it cannot produce
a cheaper result from cached constants.

## Final benchmark, 2026-08-25

The fixed benchmark checked 180 seat-reservation observations without changing
routes or dates after seeing the results:

| Provider | Checked | Comparable | Cheaper | Unavailable | Failed | Median saving |
|---|---:|---:|---:|---:|---:|---:|
| CD | 120 | 99 | 99 | 18 | 3 | 2.43 EUR / 44.17% |
| MAV | 30 | 29 | 29 | 1 | 0 | 3.46 EUR / 62.89% |
| OEBB | 30 | 30 | 30 | 0 | 0 | 2.50 EUR / 45.45% |

All 158 comparable alternatives were cheaper than DB. Across those wins, the
median was 2.43 EUR or 44.17 percent and the mean was 2.63 EUR or 47.85 percent.
When every valid unavailable response counts as zero benefit, the median stays
2.43 EUR and the mean falls to 2.35 EUR per successful check. The strict
equal-or-better-terms control is identical to the practical result.

The published aggregate has SHA-256
`7889711cc63226fd39b9952698ae8ab19c73f3244003b5f37c92b2bdad17b586`.
Its observations, source-file hashes, ECB dates and classified failures are in
the internal `benchmarks/provider-savings/publication.json` aggregate.

## Sources

- [DB seat-reservation prices](https://www.bahn.de/faq/pk/angebot/sitzplatzreservierung)
- [ČD reservation information](https://www.cd.cz/en/typy-jizdenek/rezervace-mista/-28327/)
- [ČD e-shop rules](https://www.cd.cz/e-shop/pravidla-e-shopu/-25762/)
- [ECB CZK reference rates](https://www.ecb.europa.eu/stats/policy_and_exchange_rates/euro_reference_exchange_rates/html/eurofxref-graph-czk.en.html)
- [Official ČD Ticket API specification](https://ticket-api.cd.cz/swaggerUI/cdapi-1.0.0.yml)
- [Third-party cd-mcp implementation reviewed](https://github.com/JanProvaznik/cd-mcp)
