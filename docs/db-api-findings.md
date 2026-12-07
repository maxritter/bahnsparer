# How DB's pricing API actually behaves

Everything here was measured against the live API on 2026-08-04, not taken from
documentation. It is the reason the app has no backend, and the reason it is a
Capacitor app rather than a website.

## Why this matters

The app has no backend and is a native shell rather than a website. Both of
those follow directly from what is measured below, so this document is the
justification for the architecture.

## Block 1: CORS - stops the browser

No DB host sends `Access-Control-Allow-Origin`. The preflight is answered `204`
with `access-control-allow-methods` and `access-control-allow-headers` present
but no allow-origin, so the browser discards the response.

| Host | `OPTIONS` | `ACAO` |
| --- | --- | --- |
| `int.bahn.de` | 204 | absent |
| `www.bahn.de` | 200 | absent |
| `app.services-bahn.de` | 405 | absent |

Confirmed in Chrome from a third-party origin: `fetch()` against `int.bahn.de`
fails with `TypeError: Failed to fetch` for both GET and POST. The origin sent
makes no difference - several unrelated origins all behave identically.

There is no header, mode or proxy trick that fixes this from a browser tab.
`no-cors` yields an unreadable opaque response, service workers obey the same
rules, and the API does not support JSONP.

**Consequence: a plain website or installed PWA cannot work. A native HTTP stack
can.**

## Block 2: TLS fingerprinting - stops server-side HTTP clients

This is the one that is easy to misread as rate limiting. From the **same IP in
the same second**:

| Client | Result |
| --- | --- |
| `curl` (HTTP/1.1) | 200 |
| `curl` (HTTP/2) | 200 |
| Chrome | 200 |
| Node 22 `fetch` (undici) | **403 `{"code":"OPS_BLOCKED"}`** |
| Node 22 `node:http2` | **403 `OPS_BLOCKED`** |
| Python `urllib` | **403** |

It is not the HTTP version - curl passes on both, Node fails on both. It is not
the User-Agent - setting Chrome's UA on Node changes nothing. DB fingerprints
the TLS handshake and rejects known scripting stacks on the **first** request.

A Node-based server is therefore rejected immediately, no matter how little
traffic it sends. "Blocked after a few hours" is not the failure mode any more;
"blocked instantly" is.

**Consequence: any server-side revival needs a TLS-impersonating HTTP client
(curl-impersonate, Go+utls). A native mobile HTTP stack needs nothing - it is
already indistinguishable from a real app, because it is one.**

## The block is Akamai Bot Manager, and it is STORED in a cookie

Measured 2026-08-19. Every DB host answers with Akamai Bot Manager cookies, on
an ordinary 200 and with no authentication involved:

```
set-cookie: _abck=...; Domain=.bahn.de; Path=/; Max-Age=31536000; Secure
set-cookie: bm_sz=...;  Domain=.bahn.de; Max-Age=14400
set-cookie: ak_bmsc=...
```

`_abck` is the verdict cookie and its `Max-Age` is **one year**. Every runtime
the app ships in persists it, which was verified per platform rather than
assumed:

| Runtime | Jar | Verified how |
| --- | --- | --- |
| iOS | `HTTPCookieStorage.shared` (shared by `URLSession`, so both the CapacitorHttp plugin and the GET interceptor) | Swift probe: request -> `.bahn.de\|_abck`, `ak_bmsc`, `bm_sv`, `bm_sz` plus `.services-bahn.de\|_abck` |
| Android | `android.webkit.CookieManager`, on disk at `app_webview/Default/Cookies` | `adb run-as` + sqlite on the emulator, after a real request from the app's own WebView |
| Electron | Chromium's `session.defaultSession` jar | `cookies.get({ domain: 'bahn.de' })` in the live app |

**Consequence: a blocked verdict outlives the request that earned it.** The app
re-sends `_abck` on every later request and DB keeps answering `403 OPS_BLOCKED`
across relaunches, network changes and updates, for as long as the cookie lives.
This is why `curl` never reproduced an escalating block while a device did:
`curl` without a cookie jar is a fresh, unflagged client on every invocation.

Clearing the jar and retrying restores service. Measured on the Android
emulator, in the app's own WebView:

| Step | Jar afterwards |
| --- | --- |
| Real request to `reiseloesung/orte` | `.bahn.de\|_abck`, `.bahn.de\|ak_bmsc`, `.bahn.de\|bm_sz` |
| `CapacitorCookies.clearCookies({url})` for `int.bahn.de` **and** `bahn.de` | **unchanged - all three still present** |
| `CapacitorCookies.clearAllCookies()` | empty |
| Next request | 200, fresh clean grant |

⛔ The second row is the trap: Capacitor's per-URL clear removes a cookie by
writing an expired one for that URL, which is host-scoped and cannot touch a
`Domain=.bahn.de` cookie. Using the targeted API would have shipped an Android
fix that silently did nothing. The same cycle was verified on iOS against
`HTTPCookieStorage` and in Electron against the live session jar.

## A Swiss network can pass locations and still have every fare POST blocked

Measured 2026-08-28 after a tester in Switzerland reported that Bahnsparer only
worked when the same phone used a German mobile network. The comparison used
the same curl TLS stack and the same Swiss exit (`185.150.28.13`, independently
geolocated to CH) for every row:

| Request | Result |
| --- | --- |
| `GET int.bahn.de/.../reiseloesung/orte` | 200 |
| `POST int.bahn.de/.../angebote/tagesbestpreis` | **403 `OPS_BLOCKED`** |
| The same POST on `www.bahn.de` | **403 `OPS_BLOCKED`** |
| Equivalent `POST app.services-bahn.de/mob/angebote/tagesbestpreis` | **200** |

This is not evidence for a blanket country gate: location lookup and the DB
Navigator API both worked from that Swiss address. It is evidence that Akamai's
decision can be endpoint/API-family specific, and that telling the traveller to
turn off a VPN is insufficient when an ordinary network receives the same
verdict. The `www.bahn.de` alias is not a workaround.

Bahnsparer therefore keeps the web API primary, clears a stored verdict and
retries it once as before, then latches the affected `DbApi` client onto DB
Navigator's Vendo API after a persistent `BlockedError`. The fallback stays
local-first and maps the same travellers, BahnCards, class, train types, vias,
transfer limits and completeness flags. It does not add a Bahnsparer proxy.

The exact fallback code was then run through that Swiss exit, not just fixture
tested. It parsed six price intervals (first headline 34.99 EUR, 34 connections),
five fixed-time journeys (first complete fare 54.99 EUR), and the selected
connection's recon ladder (11 ticket/product offers, including two BahnCard
offers). A reservation-only Vendo request is still unmeasured; the fallback
returns unknown there instead of deriving a fee from bundled reservation rows.

A same-minute parity matrix from the ordinary German connection compared the
complete day minimum on both API families. All five matched exactly: default
27.99 EUR, first class 36.99 EUR, BahnCard 25 20.99 EUR, child 13.99 EUR and
bicycle 27.99 EUR; every response carried six intervals. An ICE-only direct
query forced through Hannover also matched at 35.99 EUR and 17 connections.
Vendo represents bicycle carriage as `wunsch.fahrradmitnahme`; adding a
`FAHRRAD` traveller makes `tagesbestpreis` fail with HTTP 500 and is covered by
the request-shape regression.

## Since about 2026-11-16 both fare APIs block the app's clients

Users of 1.28.0 reported the block message on every search from about
2026-11-16 on, independent of network or VPN. Measured on 2026-11-18 from a
German home connection:

| Client | `int.bahn.de` locations | `int.bahn.de` `tagesbestpreis`/`fahrplan` | Vendo locations | Vendo `tagesbestpreis`/`fahrplan` |
| --- | --- | --- | --- | --- |
| curl, no cookies | 403 `OPS_BLOCKED` | 403 | 200 | 200 |
| Node fetch | 403 | 403 | 452 `OPS_BLOCKED` | 452 |
| Android app (`CapacitorHttp`, emulator API 36) | 200 | **403** (passed for a few minutes in between, then blocked again) | 200 | **452** |
| Desktop Chrome, same-origin on www.bahn.de | 200 | 201 | - | - |
| Hidden app WebView on www.bahn.de, same-origin | - | 201 for the first request, 403 for every following one | - | - |

Headers made no difference on Android (User-Agent removed, curl's, Dalvik's,
`Accept-Encoding: identity`), and a cleared cookie jar did not help either.
Vendo's block arrives as HTTP **452**, not 403. `db-vendo-fares.ts` already
detects it by body; `db-vendo.ts` and `db-api.ts` only check 403.

So the cookie recovery and the Vendo fallback both run and both fail: the
native Android client is now rejected on the fare endpoints of both API
families. Only a real browser session on bahn.de passes reliably. Keeping
the app working would mean making a hidden browser or the app pose as a
person on bahn.de or as DB Navigator, so that DB's bot detection lets it
through. That is deliberate circumvention of a protection DB has tightened,
and it was not built. It needs a product and legal decision (see the legal
note below), not a bugfix.

## Rate limiting is a third, much softer thing

`429` is separate from `403 OPS_BLOCKED`, and it recovers on its own within
15-30 seconds every time it was observed.

| Run | Requests | Rate | 429s |
| --- | --- | --- | --- |
| First scan of the day, 28 days | 28 | 138/min | **0** |
| 84 days immediately after | 84 | 984/min | 82 |
| 27 days, ~250 requests into the day | 40 | 66/min | 11 |
| 27 days, throttled to 21/min | 40 | **21/min** | 11 |

The last two rows are the important ones. Cutting the request rate by 3x did not
reduce the number of 429s at all. **This is a cumulative token bucket, not a
requests-per-minute ceiling.** A rate limit you can pace around would have shown
a difference; this did not.

For the product this is good news: a user running one search per day never
approaches it. A measured browser run did 15 requests at 70/min with zero 429s.
The app still implements AIMD backoff, because a fixed delay demonstrably cannot
be tuned correctly in advance.

The foreground search starts at most one fare request every 450 ms (a steady
133.3/min, below the measured 138/min clean run) and allows up to four responses
in flight to hide network latency. Outbound and return calendars share that single pool:
parallel directions do not double the launch rate or maintain separate 429
state. Pooled searches also disable the API client's one-off retry loop, so the
pool sees the first 429 and moves every queued request into the same backoff.

## Why not a central server, at any size

At 1M users, server-side polling for fare alerts would mean roughly
users x saved-connections x days requests per refresh cycle - on the order of
10^7-10^8 requests. Against an API that starts returning 429 in the hundreds per
IP per day, no amount of caching closes that gap, and spreading it over rotating
IPs is the kind of workaround that invites exactly the blocking it tries to
dodge.

Spreading the same work across the users' own devices makes the arithmetic
trivial: each device issues tens of requests per day from its own residential
IP, for its own data.

## The endpoints in use

Request bodies were captured from bahn.de's own frontend in Chrome DevTools.

**Station search** - `GET https://int.bahn.de/web/api/reiseloesung/orte?suchbegriff=<q>&typ=ALL&limit=<n>`

Returns location identifiers. The `id` field carries a volatile
`@p=<timestamp>@i=<id>@` suffix that bahn.de strips before using it in a fare
request; the app strips it too.

**Day best price** - `POST https://int.bahn.de/web/api/angebote/tagesbestpreis`

One request covers **one day** and returns six time-of-day intervals
(00-07, 07-10, 10-13, 13-16, 16-19, 19-24), each with its cheapest fare. So a
4-week calendar costs 28 requests. Responds `201` on success.

```json
{
  "abfahrtsHalt": "A=1@O=Berlin Hbf@X=13369549@Y=52525589@U=80@L=8011160@",
  "ankunftsHalt": "A=1@O=Muenchen Hbf@X=11558339@Y=48140229@U=80@L=8000261@",
  "anfrageZeitpunkt": "2026-08-11T00:00:00",
  "ankunftSuche": "ABFAHRT",
  "klasse": "KLASSE_2",
  "produktgattungen": ["ICE","EC_IC","IR","REGIONAL","SBAHN","BUS","SCHIFF","UBAHN","TRAM","ANRUFPFLICHTIG"],
  "reisende": [{"typ":"ERWACHSENER","ermaessigungen":[{"art":"KEINE_ERMAESSIGUNG","klasse":"KLASSENLOS"}],"alter":[],"anzahl":1}],
  "schnelleVerbindungen": true,
  "autonomeReservierungOnly": false,
  "bikeCarriage": false,
  "reservierungsKontingenteVorhanden": false,
  "nurDeutschlandTicketVerbindungen": false,
  "deutschlandTicketVorhanden": false
}
```

Responses are always compressed, even without an `Accept-Encoding` request
header - a client that does not decompress sees binary garbage.

## Every request field that actually changes the answer

Measured on 2026-08-05, Berlin Hbf -> Muenchen Hbf on 2026-08-20, against both
fare endpoints. "Effect" means the returned prices or the returned set of
connections changed.

| Field | Effect | Notes |
| --- | --- | --- |
| `reisende[].typ` | yes | `ERWACHSENER` 75.99, `SENIOR` 48.99, `JUGENDLICHER` 64.99, `KIND` 37.99, `HUND` 37.99 (half adult, additive), `KLEINKIND` no offer at all |
| `reisende[].anzahl` | yes | two adults price at exactly 2x one adult, so grouping is a faithful encoding |
| `reisende[].alter` | **no** | identical price with `[]` and `["8"]`; each traveller type already carries its age band |
| `ermaessigungen[].art` | yes | `BAHNCARD25` and `BAHNCARD50` both give 56.99 in 2nd class - Sparpreis is capped at 25% either way |
| `ermaessigungen[].klasse` | yes, in 1st class only | BC50 bought for 1st class 74.99 vs the same card bought for 2nd 99.99. **This is the card's class, not the journey's** |
| `klasse` | yes | invalid values answer `422` with an empty body |
| `produktgattungen` | yes | dropping ICE surfaces 51.00 regional itineraries the default response never contained |
| `maxUmstiege` | yes | `0` moved the 07:00 interval from 75.99 to 65.99 - a cheaper direct fare the unconstrained response omitted, so no local filter could ever find it. Re-measured 2026-09-02, Coburg -> Berlin Suedkreuz on 2026-09-08: `0` returned only the three direct ICEs (74.99, 67.99, 79.99), and `fahrplan` with `maxUmstiege: 0` priced the same three trains identically |
| `minUmstiegszeit` | yes | `30` changed one interval from 77.99 to 89.99 |
| `zwischenhalte: [{id, aufenthaltsdauer}]` | yes | via Leipzig moved the 16:00 interval from 63.99 to **39.99**, flagged `teilpreis: true`. Never send `[]`. Re-probed 2026-08-30: two ordered stops returned 201 with fares; three, four and five each returned 422 with an empty body, so the app must cap this at two. |
| `bikeCarriage` | yes | different connections and prices; 49.99 vs 70.99 in the first interval |
| `nurDeutschlandTicketVerbindungen` | yes | returns regional-only itineraries a D-Ticket covers end to end |
| `deutschlandTicketVorhanden` | yes, **journeys endpoint only** | Bad Toelz -> Hamburg 108.92 -> 89.99 with `hasTeilpreis: true`. On tagesbestpreis it answers `intervalle: []` plus a `nachrichten` entry saying best-price search is not possible with these settings |
| `ankunftSuche: 'ANKUNFT'` | yes | anchors on arrival; 64.99 vs 76.99 |
| `schnelleVerbindungen: false` | **no observable effect** | probed on this route; left at `true` |
| `maximaleUmstiege`, `nurDirektverbindung`, `umstiegszeit`, `viaLocations` | **silently ignored** | plausible-looking names that do nothing - the working spellings are the ones above |

The app treats `nurDeutschlandTicketVerbindungen` as a necessary constraint,
not as sufficient proof for a zero fare. Every non-walking leg in the response
must still use a covered product. DB can expose an approved train as both IC and
RE, so that exact physical alias is accepted. Since the 2026-10-01 customer
report, an IC/ICE leg entirely within Rostock Hbf (8010304), Ribnitz-Damgarten
West (8012763), Velgast (8010355) and Stralsund Hbf (8010338) is also eligible.
DB explicitly releases all IC/ICE on this section for second-class D-Ticket
travel: https://www.bahn.de/service/informationen-buchung/nahverkehrsfreigabe.
The Navigator fare adapter reproduced ICE 1532 on 2026-10-09 at 17:01-17:56
in both ordinary and restricted requests; its regular two-person price was
35.98 EUR and the leg attribute `9G` confirmed the release. The web fare
endpoint returned HTTP 403 during this probe. The response fixture is
`app/tests/fixtures/fahrplan-rostock-stralsund-dticket.json`.

Coverage still requires a restricted response and matching movement/times.
Through legs beyond the released section, unidentified endpoints and other ICE
or unknown products reject the match. First class and non-holder fares stay
payable. ICE-only probes run only when both query endpoints are within the
verified section; unrelated ICE-only queries still spend no coverage request. This fail-closed check also protects
against a stale or mirrored ordinary response being mistaken for the restricted
answer.

Invalid enum values are not always rejected: `klasse`, `produktgattungen` and
`ankunftSuche` answer `422` with an empty body, but an unknown `reisende[].typ`
or `ermaessigungen[].art` is silently accepted and priced as something else. So
these values cannot be guessed - see the next section for where they come from.

## The booking link can carry BOTH legs of a round trip

Measured 2026-08-06 by performing a Hin- und Rueckfahrt search on bahn.de and
reading the resulting URL, then replaying a hand-built one. The shop link
Bahnsparer already produces becomes a round-trip link by adding three fields:

| Field | Value | Meaning |
| --- | --- | --- |
| `rd` | `2026-09-14T00:00:00` | return departure, Berlin **wall clock**, same rule as `hd` |
| `rza` | `D` | departure/arrival anchor for the return, mirroring `hza` |
| `rz` | `[]` or `[[id,name,minutes]]` | the return leg's intermediate stops, mirroring `hz` |

What that buys, confirmed by walking the flow: bahn.de runs its own two-step
booking (Hinfahrt -> Rueckfahrt -> Angebote), the return step opens on `rd`, and
it prints a **Gesamtpreis** over both tickets. `bp=true` survives, so each leg
still opens on the Bestpreis view rather than a chronological list.

Two things worth knowing before touching `shop-link.ts`:

- **The extra fields bahn.de emits are not required.** Its own URL also carries
  `sot`, `zot`, `soei`, `zoei`, `rv`, `ar`, `s` and `nfv`; a link without any of
  them, and with the location ids stripped of their volatile `@p=..@i=..@`
  suffix, produced the identical flow.
- **`rz` is the return's vias, so it is the outbound list REVERSED.** A via is
  stated in travel order; replaying `hz` on the return routes the traveller
  through the first stop last, which is not what "ueber Leipzig" means.

Bahnscanner, by comparison, links each leg separately - two links the traveller
has to keep in sync themselves, and the second fare may be gone by the time they
reach it.

## `angebote/stammdaten` - DB's own enumeration

`GET https://int.bahn.de/web/api/angebote/stammdaten?lang=de` returns every
traveller type, discount and product with its id and German label. No auth,
5.4 KB, `200`. It is the authoritative source for the codes the app hardcodes:

| Traveller | id | Discount | id |
| --- | --- | --- | --- |
| `ERWACHSENER` (27-64) | 13 | `KEINE_ERMAESSIGUNG` | 16 |
| `SENIOR` (ab 65) | 12 | `BAHNCARD25` | 17 |
| `JUGENDLICHER` (15-26) | 9 | `BAHNCARD50` | 23 |
| `KIND` (6-14) | 10 | `BAHNCARD100` | 24 |
| `FAMILIENKIND` (6-14) | 11 | `BAHNCARDBUSINESS25` | 19 |
| `KLEINKIND` (0-5) | 8 | `BAHNCARDBUSINESS50` | 18 |
| `HUND` | 14 | `A-VORTEILSCARD`, `CH-HALBTAXABO_OHNE_RAILPLUS`, ... | see response |

bahn.de's own "Kind (6-14 Jahre)" entry emits `11` (FAMILIENKIND), not `10`;
the two codes do not price identically in an accompanied party. On 2026-10-14,
the mobile day endpoint quoted Berlin Hbf to Braunschweig Hbf, ICE 856 on
2026-10-23 at 14:38, for one adult with BahnCard 25 and one child without a card:
`KIND` cost 83.73 EUR; `FAMILIENKIND` cost 50.24 EUR. These are exactly the two
prices in the customer report. A lone child cost 33.49 EUR with either code.
The web endpoint was blocked with HTTP 403 during this probe, so the measured
price comparison comes from the mobile endpoint. Both adapters now encode the
UI's `KIND` as `FAMILIENKIND`, as bahn.de does; DB decides fare eligibility.
BahnCard 100 is deliberately
unsupported by the app - DB returns no offer at all for its holders, so a fare
calendar would render completely empty.

## Journey detail - what a bare price hides

Every `verbindungen[]` entry already carries, at no extra request:

- `auslastungsmeldungen: [{klasse, stufe}]` - expected occupancy, 0 unknown to
  4 exceptionally high, per class, and again per section and per stop;
- `verbindungsAbschnitte[].halte[].gleis` - the platform;
- `verkehrsmittel.richtung` - the train's final destination, which is what a
  platform display shows;
- `verkehrsmittel.zugattribute[]` - categories `BEFOERDERER`, `BORDBISTRO`,
  `FAHRRADMITNAHME`, `BARRIEREFREI`, `INFORMATION`, `SPRINTER`;
- `himMeldungen: [{ueberschrift, text, prioritaet, modDateTime}]` and
  `priorisierteMeldungen` - disruption notices;
- `originCancelled` / `destinationCancelled`;
- `serviceDays[].planningPeriodEnd` - the last day DB currently sells. Measured
  `2026-12-12`; `2026-12-13` returns `intervalle: []` with message code
  `WEB-1000`;
- `planningPeriodEnd` belongs to ONE service, not to the sale: a regional train
  on a construction timetable reports its own period end weeks before the ICE
  beside it. Until 1.18.0 the app took the day's LAST connection's value as the
  sales horizon and, when that fell on or before today, clamped every date
  control to it (user report, Samsung S24, 2026-09-08). The app now keeps the
  day's latest value, moves its horizon only outwards and never to a past day.
- `planningPeriodEnd` is only the outer timetable horizon, not proof that every
  local operator has supplied services through that date. Measured 2026-08-25:
  Neundorf, Plauen -> Plauen(Vogtl) ob Bf returned tram 3 on 15 September with
  `serviceDays[].irregular` ending 9 October, then no journey on 15 October or
  19 November. The complete Neundorf -> Frankfurt(Main)Messe search therefore
  returned no `fahrplan` journeys and no `tagesbestpreis` intervals on 19/20
  November, while Plauen(Vogtl) ob Bf -> Frankfurt(Main)Messe remained priced.
  A global sales horizon must not turn an absent local timetable into an app
  error or a promised connection;
- `hasTeilpreis`, and `intervalle[].teilpreis` - **the price covers only part of
  the route**. Presenting one of those as "the price" is the most likely silent
  bug in a fare app, so the app prefers a complete fare even when a partial one
  is cheaper, and labels it when there is no alternative. On `tagesbestpreis`
  the per-connection flag is `intervalle[].verbindungen[].teilpreis`, beside
  `abPreis` and `klasse`; the `verbindung` object inside carries **no**
  `hasTeilpreis` at all. Measured 2026-09-02, Coburg -> Berlin Suedkreuz on
  2026-09-08 without a transfer limit: `ICE 1206 > FLX 1240` at "ab 30,99"
  arrived as `teilpreis: true` on its wrapper and made the 13:00 interval
  partial, while the same interval's direct ICE 1206 at 67,99 stayed
  `teilpreis: false`. Reading only the journey turned that 30,99 into a
  complete-looking day price; `tests/fixtures/tagesbestpreis-teilpreis.json`
  keeps that interval.

`reiseAngebote` is always `[]` here. The fare ladder comes from recon.

## Realtime - measured 2026-08-06

`angebote/fahrplan` carries a realtime prognosis in the SAME response that
carries the price. No extra request, no extra endpoint.

| Field | Where | Measured value |
| --- | --- | --- |
| `abfahrt.echtzeit` / `ankunft.echtzeit` | `startHalt`, `zielHalt`, every `halte[]` | NJ 40490: soll 02:18, ez 03:32 (+74 min) |
| `ezVerbindungsDauerInSeconds` | journey | 3060 against 3360 planned |
| `ezGleis` | `halte[]` only, never on `startHalt` | Nuernberg 5 -> 6 |
| `ereignisZusammenfassung.prioritaet` | journey | `HOCH` |
| `risNotizen[]` | journey and section | `text.realtime.connection.platform.change`, and `key: "FT"` carrying the REASON ("Behoerdliche Massnahme") with `routeIdxFrom`/`routeIdxTo` |
| `serviceDays[].irregular` | journey | "6. Aug bis 11. Okt 2026; nicht 8., 9. Aug" |
| `samePlatform` | section | see the trap below |

**Echtzeit only exists once the train is in service.** Measured on
Nuernberg -> Wuerzburg at 02:40, asking for departures +1 h, +2 h, +4 h, +8 h and
+24 h: five connections each time, **zero** with an `echtzeit` field. The NJ that
had left Vienna at 18:36 the previous evening carried one for its entire
remaining run - as far ahead as Amsterdam at 11:15, eight hours later, with the
delay visibly recovering from +88 min in Nuernberg to +16 min in Amsterdam.

So the trigger is "the train is running", not "departure is near". A fare
calendar built weeks ahead gets nothing from realtime, which is why the app
treats a missing prognosis as *unknown* and never as *on time*.

**Trap: `samePlatform` is not a comparison of track numbers, and it sits on the
section BEFORE the change.** Measured: ICE 1005 arrives in Nuernberg on track 8,
ICE 583 leaves from track 9, and DB reports `samePlatform: true` on the FIRST
section - they are the two faces of one island. Deriving this from `gleis`
ourselves would announce a platform change that does not exist.

**Trap: notice priority is the difference between noise and news.** On
Berlin -> Muenchen for 9 August 2026, DB attached "Der Zug faellt zwischen
Bamberg und Bamberg aus" as `HOCH` and "RE 14, RE 19, RE 20 und S 1 -
Bauarbeiten" as `NIEDRIG`. The second rides on every connection of the day and
names lines the journey never touches. Rendering both alike is what made a real
cancellation look routine.

The same `verkehrsmittel.zugattribute` list carries two facts needed to explain
mixed journeys without guessing: `BEF\u00d6RDERER` names the company operating a
train, while the measured `K2` and `J2` attributes explicitly state `nur 2.
Klasse`. Absence of those class attributes is not proof that first class exists;
the app therefore uses them only for the negative statement.

## Arrival-board forecasts and capture - checked 2026-10-21

`ezAnkunftsDatum` is realtime, including future forecasts; its presence does
not mean the train has arrived. Customer evidence for ICE 693 on 2026-10-19
showed a 21:48 forecast captured at 20:30 and frozen as the final +37-minute
arrival. The customer reported arriving at 22:06 (+55); the supplied historical
train-run screenshot instead showed 22:07. Neither value should silently
replace a stored observation based only on that discrepancy.

Capture and account import now accept this field as an arrival only when it
is valid and no later than the capture/import instant. Future values stay
unrecorded so later checks can read revised forecasts. Loading stored journeys
also clears still-future values left by older versions. This cannot recover an
already historical wrong arrival or prove physical arrival independently of DB.

A bounded arrival-board request at Stuttgart Hbf on 2026-10-21 returned the
same train number at multiple neighbouring stops. Capture and background delay
matching therefore require the train number and the exact planned event; when
`abfrageOrt.evaNr` is supplied it must match the requested station too. Missing
identity stays unresolved. This adds no requests.

The live resolver continues using the destination arrival board after the
planned arrival has passed, so reopening a delayed ride does not fall back to
the origin departure board. Run parsing retains arrival and departure delays
separately, including a known zero and a missing event. An intermediate
destination's departure delay must not become its arrival delay.

## The departure board reaches about an hour ahead - measured 2026-09-01

`bahnhofstafel/abfahrt` (Vendo, `app.services-bahn.de/mob/`) **ignores the time
you ask for**. Measured on Berlin Hbf against a train leaving 3.5 h later, with
the requested instant carried in `zeit`, `anfrageZeitpunkt`, `abgangsDatum` and
`uhrzeit` in turn: every response held the same window of roughly the next hour
from *now*, and the train never appeared on any of them.

That is the whole reason the live companion looked broken to a tester. A journey
saved for the evening was not on the board, so the app concluded DB had nothing
and said so - while `angebote/fahrplan` for the same leg was already carrying an
`echtzeit` arrival.

The app therefore uses two sources for one question. Inside the board's reach it
keeps the board plus `zuglauf/<id>`, which give the stop list, platforms and the
route. Beyond it, the connection search answers instead: `journeysAt(from, to,
departure)` returns the same realtime arrival for the matched train hours ahead.

**Trap: the search reads Berlin wall-clock time, not an instant.** Passing the
stored `2026-08-18T18:29:00+02:00` shifted the query by two hours, because the
offset is parsed as part of the local time rather than as a zone. Send
`berlinWallClock(iso)`; `app/tests/unit/journey-resolve.test.ts` guards it.

## What a DB account order carries - measured 2026-09-01

Field names only; no values were read off the device. Beyond the trains, times
and stops the import already used, one order carries:

| Field | Meaning | Used for |
| --- | --- | --- |
| `reservierungen[]` with `wagen[].nummer`, `wagen[].plaetzeBeschreibung`, `zugnummer`, `kategorie`, `anzahlPlaetze` | the reserved coach and seat, per train | the seat shown while riding and in the booking rows |
| `standardInfos.auftragsnummer` | DB's order number | the first field of DB's own claim form; shown and shared |
| `standardInfos.zeitlicheGueltigkeit.{erster,letzter}Geltungszeitpunkt` | ticket validity | matters once a delay lifts the Zugbindung |
| `fahrtrichtung` | outbound or return | one booking row |
| `fgrInfo.{fgrMoeglich,antragIds,mehrfacheinreichungPossible}` | DB's own passenger-rights verdict, and whether a claim already exists | the quiet row under the app's own estimate, and the "a claim already exists" state |
| `mobilitaetseingeschraenktereisendeInfo.anzahlRollstuehle` | booked wheelchair spaces | one booking row, only when present |
| `fahrradResStatus` | bicycle reservation state | **not built** - the enum values are unmeasured, and no order with a bicycle was available |
| `identifikationsperson`, `reisendenProfil` | name and salutation | **deliberately not stored**; the app does not need them |

## Punctuality is NOT in this API

Full field trees of `angebote/fahrplan`, `reiseloesung/fahrt` and
`reiseloesung/abfahrten` were dumped and contain no statistical field of any
kind. Historical punctuality comes from DB's **Timetables API** instead,
published under CC BY 4.0 (stated on developers.deutschebahn.com under
LIZENZBESCHREIBUNG) and collected by `piebro/deutsche-bahn-data`.
`scripts/build-delay-table.py` turns that into the table the app ships; its
docstring carries the measurement and aggregation decisions behind it.

The Hugging Face dataset's `main` branch is mutable: historical monthly files
can be reprocessed and its schema has changed before. The builder therefore
resolves `main` once, reads both the file list and every Parquet file through
that immutable dataset commit, and records `sourceRevision` plus
`sourceSchemaVersion` in the app and website artifacts. Schema version 2 means
the separate `arrival_is_canceled` and `departure_is_canceled` fields; a stop is
cancelled when either field is true. The monthly workflow independently
recomputes sampled rows from that recorded revision before it opens a PR.

The join works because the two sides agree exactly: the fare API's
`verkehrsmittel.kategorie` + `.nummer` and `halte[].extId` match the dataset's
`train_type` + `train_number` and `eva`. Two things to know before touching it:
**`kategorie` is not `produktGattung`** (a Nightjet is `EC_IC` by product group
and `NJ` by category), and the dataset zero-pads EVA to eight digits while the
fare API does not.

## `angebote/recon` - the full fare ladder

### Regional first-class calendar totals (measured 2026-10-02)

Hagen Hbf to Koeln Hbf on 2026-10-07, one adult with BC25 first class:
Vendo `tagesbestpreis` returned 12.90 EUR with `istTeilpreis: false`; its
`angebotsCluster` and condition arrays were empty. The exact journey's recon
named `NRWupgrade1.KlasseFahrt` and required a second-class ticket. A separate
second-class recon priced `EinzelTicket NRW Erwachsene` at 25.80 EUR, making
the combined price 38.70 EUR. A complete first-class Super Sparpreis at
17.99 EUR was also confirmed. This is one dated sample, not a standing fare.

`fareForTravelDay` now verifies regional first-class quotes automatically,
with two extra tariff requests per day, paced within the existing global
start-rate/token budget. First-class background slices preserve the original
per-run request allowance. Repeated exact journey/party/class quotes share a five-minute
cache. Unknown totals remain selectable journeys but cannot supply calendar
minima or alerts. Ordinary long-distance/second-class pricing retains its
existing request path. Previous first-class calendar summaries are invalidated;
unverified old watch amounts cannot become price-change baselines. Physical
and browser verification belongs to the release evidence, not this sample.

`POST https://int.bahn.de/web/api/angebote/recon` with the `ctxRecon` a journey
already carries returns every purchasable offer for that exact connection:

```json
{"ctxRecon":"...","klasse":"KLASSE_2","reisende":[...],"anfrageZeitpunkt":"...",
  "reservierungsKontingenteVorhanden":false,"deutschlandTicketVorhanden":false,
  "nurDeutschlandTicketVerbindungen":false,"autonomeReservierungOnly":false}
```

Measured for one ICE Berlin -> Muenchen: Super Sparpreis 76.99 (KL2) / 100.99
(KL1), Sparpreis 85.99 / 113.99, Flexpreis 173.90 / 321.70, each with
`konditionsAnzeigen` spelling out "Zugbindung", "Stornierung ausgeschlossen",
"Kein City-Ticket", "Zutritt zur DB Lounge". DB also quotes its own BahnCard
saving as a condition line ("19,25 EUR Ersparnis durch BahnCard Rabatt") next to
a Probe BahnCard price, which is what makes a break-even statement arithmetic
rather than a guess.

**Trap:** those savings are per fare. The largest one in the response belongs to
the Flexpreis; quoting it next to a Sparpreis overstates a BahnCard by more than
ten times. Pair the saving with the fare the traveller is actually buying.

## FlixTrain tickets in DB answers - measured 2026-12-06

DB and FlixTrain announced on 25 November 2026 that bahn.de sells FlixTrain
tickets from 7 December 2026, for travel from 13 December. Measured through the
desktop app's DB bridge on 6 December, 09:20, for travel on 14 and 19 December
(Berlin Hbf -> Koeln Hbf, Berlin Hbf -> Stuttgart Hbf, Hamburg Hbf -> Koeln Hbf):

- FlixTrain sections carry `verkehrsmittel.name: "FLX 1237"`, `kategorie: DRF`,
  `produktGattung: IR` and the attribute `BEF` = "FlixTrain". Until sales open
  they also say "DB-Fahrscheine gelten nicht" and "Tickets unter
  www.flixtrain.de".
- A FlixTrain-only journey has no price on `tagesbestpreis` or `fahrplan`
  (`MDA-AK-MSG-2000` "Preisauskunft nicht moeglich"), and recon returns no offer.
- Most journeys with a FlixTrain section and a DB train still came back as
  `teilpreis: true` priced for the DB section only (FLX 1239 + ICE 1554 + ICE 512,
  39,99).
- One journey was already priced whole: Berlin Hbf 13:52 -> Stuttgart Hbf, FLX
  1237 to Heidelberg Hbf then ICE 1097. `fahrplan` gives `angebotsPreis` 85,37
  with `hasTeilpreis: false`; `tagesbestpreis` lists it without a price
  (deferred to recon). Recon returns each offer with `klammerTyp: REISEKETTE`
  and the code `MDA-MEHRERE-BEFOERDERER-REISEKETTE` ("Fuer jedes dieser Angebote
  wird eine eigene Fahrkarte ausgegeben"). The second-class bundles are named
  for their flexibility: "Nicht flexibel" 85,37 = FlixTrain "Standard-Ticket"
  67,38 (`issuer: FLIXTRAIN`, `buchbarkeit: NICHT_BUCHBAR`) to Heidelberg Hbf +
  DB Super Sparpreis 17,99 from Heidelberg Hbf; "Teilweise flexibel" 89,37;
  "Beste Flexibilitaet" 109,28.
- **Trap:** the same answer lists first-class "Super Sparpreis" 23,99, "Sparpreis"
  29,99 and "Flexpreis" 77,40 with `kontextTyp: UPSELL_VERKNUEPFT` and
  `teilpreis: false`. Their one ticket covers only Heidelberg Hbf -> Stuttgart
  Hbf. Read as whole fares they made a 23,99 first-class Berlin -> Stuttgart.

The pre-launch response is preserved in `app/tests/fixtures/recon-flixtrain-reisekette.json`.

### Sales opened on 7 December 2026

The following quotes were observed on 7 December for travel on 14 December. The fixture
`app/tests/fixtures/flix-db-launch.json` contains the direct train, mixed journey,
standalone ICE and matching Flix response.

| Selected journey | What the services returned |
|---|---|
| FLX 1237, Berlin Hbf 13:52 to Heidelberg Hbf 18:57 | DB quoted €43.38. The Flix shop showed €43.38 including the required fee. The single Flix ticket in DB recon had no `haltIntervall` and was marked `NICHT_BUCHBAR`. |
| Continue on ICE 1097, Heidelberg Hbf 19:13 to Stuttgart Hbf 19:52 | DB quoted €61.37. The same Flix departure and an independent DB lookup for the exact ICE gave €43.38 + €17.99. The DB shop showed the train and €17.99 on the tested Pixel 7a. |
| Same two trains with BahnCard 25 | The DB leg fell to €13.49, giving €56.87 in total. The Flix leg stayed at €43.38. A Deutschlandticket made no difference on this all-long-distance journey. |
| First-class request or family | DB returned `KLASSENMIX` at €67.37 for first class on the ICE and second class on Flix. One adult and one child cost €103.36. The separate Flix lookup supports adult second-class parties. |

The timetable total alone does not establish that DB will sell every ticket. Buchen can
show the DB quote and its ticket conditions while distinguishing an unconfirmed checkout.
Separate-purchase actions require exact, current offers for both legs. If either disappears
or the ICE is cancelled on refresh, both actions are withdrawn. Combined DB checkout and
the corresponding Vendo offer shape remain unconfirmed. Calendar and background checks
never spend extra recon requests to turn these quotes into alert prices.

## DB Navigator share import - measured 2026-08-17

DB Navigator's `Reise teilen` text contains a bahn.de URL with a `vbid` UUID.
That UUID resolves without imitating the Navigator client:

```text
GET https://int.bahn.de/web/api/angebote/verbindung/{vbid}
```

The response carries `hinfahrtRecon` and `hinfahrtDatum`. Sending both through
the existing `angebote/recon` request returns the exact shared connection. The
measured share resolved Gifhorn -> Hannover Hbf, 13:31-14:11, as one connection;
its journey price was absent, which is valid for Fahrt tracking because the
arrival record needs the train and times, not a reconstructed fare.

**Trap:** `/angebote/verbindung/teilen` is the create direction, not the lookup
endpoint. `/teilen/{id}` returns 404, while `/angebote/verbindung/{vbid}` is the
read path. The public web endpoint accepted Bahnsparer's ordinary JSON headers;
the mobile-service endpoint required a DB Navigator user agent and is therefore
not used.

## The booking link and bahn.de's "Fehler-Code 751" bot page - measured 2026-09-08

A mydealz reader (Android Chrome) tapped "Bei bahn.de buchen" and landed on
`bahn.de/kontakt/access-error` with "Fehler-Code 751 ... Das Verhalten Ihres
Browsers aehnelt dem eines Bots".

What the link can and cannot cause:

- The link is `https://www.bahn.de/buchung/fahrplan/suche#<params>`. Everything
  Bahnsparer adds sits in the fragment, which a browser never sends to the
  server. Akamai decides on the request for `/buchung/fahrplan/suche` alone,
  so no parameter of ours - `hz=[]`, `dlt`, `bp`, `dltv` - can trigger or avoid
  the block. Dropping them changes nothing.
- The block is DB's browser policy. Since May 2026 DB's Bot Manager rejects
  browsers by User-Agent, fingerprint and network: Linux user agents, Firefox
  ESR, old engines, some VPN and shared-IP ranges (heise 2026-05-20, netzwelt
  2026-05; DB confirmed "Zugriffsverhalten, IP-Adressbereiche sowie technische
  Besonderheiten des Browsers" and admitted false positives). A fresh
  automation browser reproduces it on every bahn.de page, including the plain
  start page, which is why a Playwright reproduction of "our link" proves
  nothing about the link.
- Android: DB Navigator claims every `bahn.de` URL through App Links
  (`/.well-known/assetlinks.json`, `delegate_permission/common.handle_all_urls`
  for `de.hafas.android.db`). Whether the system hands our link to the app or
  to Chrome is the user's link setting; the fragment travels with the intent.
  iOS: the `apple-app-site-association` file lists only `/buchung/start`,
  `/app/ticket`, `/link_auftragdetails` and a few account paths - not
  `/buchung/fahrplan/suche` - so on iPhone the link always opens Safari.

What the app does about it: nothing in the link, because there is nothing to
fix there. The Buchen step and the Handbuch name the next useful step - another
browser or a reload, the link stays valid - and the app never rewrites the
User-Agent of the system browser.

## BahnBonus through the existing mobile account - measured 2026-09-30

The connected account was registered for BahnBonus by its owner. Its browser
client (`kf_web`) returned point balances, earmarked points and quarter-end
expiry through `web/api/kundenbindung/bahnbonus/status`. That endpoint rejected
the existing `kf_mobile` token with HTTP 401; browser success did not establish
mobile access.

DB Navigator's installed APK declares the actual mobile read:

```
GET https://app.services-bahn.de/mob/kundenkonten/{kundenkontoId}/bbStatus
Accept: application/x.db.vendo.mob.bahnbonus.v1+json
```

This returned HTTP 200 through the Pixel's native HTTP stack and the existing
mobile OAuth refresh token. It was then re-read with the current-source
`createDbAccountClient` and production fetch/header shape, with the same result.
Only the owner's connected account was used; no points were redeemed.

The response contains `activeBonusPoints: 0`, `activeStatusPoints: 0`,
`bbSubscription: true`, `bbLock: false`, `statusLevel: "0"` and `loyaltyNumber`.
The app discards the membership number. The observed mobile response does not
contain earmarked or expiring points or an expiry date. Those fields must not
be filled from assumptions about a new account. Only level "0" is currently
mapped; an unverified or missing level stays unavailable.

Reads happen on opening the Daten sheet or explicit refresh, not in the runner.
The prior successful response stays visibly dated on a failed refresh. Missing
counts stay unknown, not zero. No extra credentials, web-login session or
Bahnsparer backend is introduced.

## Reproducing any of this

For a raw check outside the app:

```bash
curl -s --compressed "https://int.bahn.de/web/api/reiseloesung/orte?suchbegriff=Berlin+Hbf&typ=ALL&limit=1" \
  -H 'Accept: application/json'
```

If that returns 200 and the same call from Node returns `403 OPS_BLOCKED`, the
fingerprinting finding still holds.

## Legal note

This uses an undocumented API without permission. Community clients for the same
API state outright that permission is strictly speaking necessary. Moving
requests onto user devices changes who is making them, not whether they are
authorised. Worth resolving before any public launch.
