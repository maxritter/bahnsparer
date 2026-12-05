# Bahnsparer design system

This is the implementation guide for both product surfaces:

- `app/`: React + Capacitor, shipped to iOS and Android.
- `site/`: TanStack Start and Tailwind CSS, shipped at bahnsparer.de.

There is one visual system with two implementations. Shared semantic token
values must stay identical. Surface-specific tokens are allowed only where the
surface has a genuinely different job, such as the website’s departure board.

Authority, in order:

1. `.claude/rules/bahnsparer-brand-and-legal.md` for trademark boundaries.
2. `DESIGN.md` for normative design tokens and product-wide direction.
3. `app/src/styles.css` and `site/src/styles.css` for shipped implementation.
4. This document for implementation patterns and verification.

Palette B — Navy, Salbei & Bernstein — is canonical. Older graphite wording is
retired; do not carry it into components, screenshots, or store assets.

## 1. Brand and assets

### Independence is part of the interface

Bahnsparer must not look like a Deutsche Bahn property. DB red, the DB cube,
DB wordmarks, DB typography, and any implication of endorsement are banned.
Naming a data source factually is fine. The visible independence statement
stays in public and embedded surfaces.

The short human test is: *would a reasonable traveller think Deutsche Bahn made
this?* If the answer is “maybe,” the design is not ready.

### Logo pipeline

`brand/logo.png` is the source. `brand/cut-logo.py` creates every derivative;
never hand-export one size. The script un-mattes the two-color art before
resampling so small cuts do not acquire dusty white edges.

| Cut | Use |
| --- | --- |
| Mark: ring + train + rail | app icon, adaptive foreground, touch icon, headers |
| Train + rail | favicon at 16/32/48 px, where the ring is too fine |
| Mark + real typography | Dynamic Open Graph cards |
| Full lockup + tagline | Splash screens |

Dynamic social cards use the real light-surface `mark.png`, Manrope text and a
bounded branded or editorial background. The default card follows Palette B's
warm light surface; generated artwork never recreates the mark or renders
product copy. Dark app surfaces use `mark-dark.png` and `splash-dark.png`. Only
the navy parts are repainted to a light ink; the sage ring remains. Header
images are decorative because the adjacent text supplies the accessible name.

The art uses `#161f27` and `#789361`. Palette B intentionally matches those
values with light-theme `--brand` / `--ink` and `--accent`. The raster and CSS
pipelines remain separate: use the CSS token in interface code instead of
sampling the image.

## 2. Palette B

Deep navy carries the interface, sage carries quiet identity, amber carries
prices, and green identifies the cheapest option. These are semantic
assignments, not a decorative palette.

### Shared tokens

The app and site declare all 13 values below in both themes. The contrast script
fails if either implementation diverges from Palette B or from the other one.

| Token | Light | Dark | Role |
| --- | --- | --- | --- |
| `--bg` | `#f5f4f1` | `#0e1116` | page |
| `--surface` | `#ffffff` | `#171c24` | cards, fields, masthead, navigation |
| `--surface-sunken` | `#eceae5` | `#11151b` | grouped wells, notices, quiet bands |
| `--ink` | `#161f27` | `#eef1f5` | primary text |
| `--ink-muted` | `#484e55` | `#a8b1bb` | secondary text and captions; at least 7:1 on page, card and sunken surfaces (raised from `#5a6069` / `#9aa3ad` after a legibility report, 2026-09-07) |
| `--line` | `#c9cbc6` | `#2b323c` | borders, dividers, rules |
| `--brand` | `#161f27` | `#dfe4ea` | primary action, selection, focus, wordmark |
| `--brand-ink` | `#ffffff` | `#131820` | content on a brand fill |
| `--accent` | `#789361` | `#8fa878` | restrained brand chrome and illustration |
| `--fare` | `#9a5b00` | `#f0a63a` | every price figure |
| `--cheapest` | `#54713d` | `#a3c487` | cheapest / realized best value only |
| `--cheapest-wash` | `#e4ecd6` | `#213021` | cheapest-state ground |
| `--danger` | `#9b1c1c` | `#fca5a5` | destructive, invalid, or broken only |

### Fare bands and departure board

The fare calendar uses three discrete tercile bands. A continuous color ramp is
too noisy at seven-column phone scale and hides the shape of cheap weeks.

| Role | Light | Dark | App | Site |
| --- | --- | --- | --- | --- |
| Cheap band | `#eef2e6` | `#161d12` | `--tier-cheap` | `--band-cheap` |
| Middle band | `transparent` | `transparent` | `--tier-mid` | no class needed |
| Dear band | `#f1ece1` | `#201b13` | `--tier-dear` | `--band-dear` |

The website’s board adds only these surface-specific tokens:

| Token | Light | Dark | Role |
| --- | --- | --- | --- |
| `--board-bg` | `#e9e5dd` | `#0f1115` | board ground |
| `--board-shadow` | `rgb(0 0 0 / 0.18)` | `rgb(0 0 0 / 0.6)` | its single elevation |

Light board cells re-scope `--surface-sunken` to `#f1eee8` so amber clears AA.
Dark board cells re-scope it to `#171a20` so the board reads as a panel rather
than a hole.

### Semantic enforcement

1. Amber means “this is a price.” It is not a heading, focus, icon, or generic
   emphasis color.
2. Green means “this is the cheapest.” It is not generic success or positivity.
3. Sage means quiet brand identity. It is not price, selection, success, or
   cheapest state.
4. Navy and neutral surfaces carry actions, selection, progress, and structure.
5. Maroon means destructive, invalid, or broken. It never appears in branding.
6. Muted ink is still text and must clear 4.5:1 on its actual surface.

Never hardcode a color in a component. Add a semantic token to both themes,
expose it to Tailwind where needed, add its real contrast pairs, and run the
checks.

## 3. Type and iconography

### Manrope and numerals

Manrope is self-hosted at variable weights 400–800 with `font-display: swap`.
It keeps the interface distinct from system-default SaaS styling and gives fare
figures stable, readable shapes without sending visitors to a font CDN.

Use weight 800 and `-0.02em` tracking for page headings. Use `-0.03em` for the
wordmark. Every price and aligned numeric comparison uses `.num` or an
equivalent tabular-numeral declaration.

| Role | App | Site |
| --- | --- | --- |
| Caption / metadata | `--text-xs: 0.8rem` | `--text-micro: 0.8rem`, lh 1.45 (0.75rem until 2026-09-07) |
| Body / UI | `--text-base: 1rem`, lh 1.5 | `--text-body: 1rem`, lh 1.65 |
| Card title / lead | `--text-lg: 1.25rem` | `--text-lead: 1.25rem`, lh 1.55 |
| Subheading | component hierarchy | `--text-h3: 1.5rem`, lh 1.25 |
| Section heading | component hierarchy | `--text-h2: 2.125rem`, lh 1.15 |
| Hero display | not used | `--text-display: 3rem`; `--text-mega: 3.5rem` |
| Fare figure | `clamp(1.375rem, 6vmin, 2.25rem)` | board-specific size |

Keep `vmin` on app fare figures. A `vw` clamp grows in landscape when vertical
room is smallest. App prose is capped near `62ch`; website articles and legal
copy use roughly `68ch`.

### Icons

Use the hand-authored stroke set in `app/src/components/Icons.tsx` and the
matching site icons. The set uses a 24 px grid, round caps and joins, and
`currentColor`. Do not introduce emoji, Unicode symbols as interface icons,
third-party icon fonts, or an unrelated stroke language.

## 4. Space, shape, depth, and motion

### Spacing

The app declares the 4 px base scale directly; the site uses Tailwind’s matching
scale.

| Token | Value |
| --- | --- |
| `--space-1` | 4 px |
| `--space-2` | 8 px |
| `--space-3` | 12 px |
| `--space-4` | 16 px |
| `--space-5` | 24 px |
| `--space-6` | 32 px |
| `--space-8` | 48 px |

The app is dense and task-oriented. The website earns larger section intervals
through whitespace, not through extra containers.

### Shape

| Token | Value | Use |
| --- | --- | --- |
| `--radius-sm` | 6 px | controls, chips, cells, notices |
| `--radius-md` | 10 px | cards and grouped surfaces |
| `--radius-lg` | 14 px | the board and largest disclosures |

Pills are not a general component style. The bottom-navigation selection and
badge are deliberate affordance exceptions. Circles are reserved for state
dots.

### Depth

Separation comes from a 1 px `--line` border on `--surface`, or from a tonal
`--surface-sunken` well. Cards, grids, settings, and ordinary navigation do not
float.

The only elevation shadows are the station autocomplete popover and the website
board. Inset selected-cell treatments and focus outlines are rings, not
elevation. No glass surfaces, backdrop blur, or decorative shadow stacks.

### Motion

App color and border transitions use `150ms cubic-bezier(0.4, 0, 0.2, 1)`.
Fare cells may reveal as scan data arrives; the static website demo may stagger
the same reveal by index. Nothing exceeds 500 ms, and reduced-motion preferences
remove all nonessential movement.

A repeating hatch is allowed for a skipped weekday because it carries state
without color. Decorative gradients remain banned.

## 5. Product hierarchy

### App: operate, then disclose

1. **Search:** the form is three station rows with exactly one action each
   (swap beside Start, plus beside Ziel, remove on the optional second
   destination), the segmented pairs `Fester Tag | Zeitraum` and
   `Einfach | Hin & Rück`, one compact date card per leg (closed: the chosen
   day or range in one line; open: the native date inputs with their clamps),
   a `Reisende & Optionen` row that states the current values and opens a
   sheet, the two broadly useful shortcuts `Nur ICE` and `Nur direkt` as
   full-width chips, and the primary search action. Everything that costs a
   new DB request (travellers with BahnCard and Deutschlandticket per person,
   class and the first-class comparison, bicycle, D-Ticket-only, arrive-by,
   the ten transport products with `Alle | Fernverkehr | Nahverkehr` presets,
   transfers and minimum transfer time, up to two via stops) lives in that
   sheet and is applied with `Übernehmen`. While the scan runs the query
   collapses to a `SearchSummary` header line (route, then dates and options
   as one caption), one progress line with the running best fare (`bisher ab
   70,99 €`) and bar sit directly above a read-only calendar whose cells
   resolve one by one; nothing blocks.
2. **Completed query:** no summary card over the steps. Each step names
   direction, route and date once in its own head - the Tag step over its
   calendar card, the Zug step in the day head, the booking step on its leg
   cards - and the rail's `Suche` is the way back to the editor.
3. **Fare selection:** make the month readable first. The calendar card
   opens with the grid; under it one line names the cheapest days
   (`Günstigste Tage · Mi, Do, So, Di`) and the price spread
   (`Spanne · 70,99–99,99 €`), the primary action follows and the period
   watch is a text link under it. Every cell shows the price and its duration
   or `direkt`. A selected day remains a stateful decision, not a purely
   visual highlight.
   Every cell uses the cheapest complete price across DB and the active provider
   searches. A provider-only day stays selectable even without a complete DB
   fare. Converted prices retain their original currency and carry "ca." rather
   than looking like exact euro prices.
   The Zug step is flat on the page: no card and no sunken panel around the
   list. The day head names direction and route as a caption
   (`Hinfahrt · Berlin Hbf → München Hbf`), the day as the heading beside
   `Datum ändern`, and the count and class once
   (`12 Verbindungen · 2. Klasse`); a row repeats a class only when it
   differs from the day's. `Preise unverbindlich` is said once, on the
   booking step. Chips never wrap and stay short (`Nicht bestätigt`,
   `1. Klasse gesamt`, `Zweites Ziel`). The connection row is
   a card with three anchors: departure–arrival with the train names under
   it, the duration with `Direkt` or the transfer bar and change time under
   it, and the amber price. One Kennzahl line replaces metric cards:
   `● 94 % zuverlässig` (the dot turns green from 80 %, the number carries the
   meaning) and the seat icon with the occupancy word. Best marks are chips
   (`Bester Kompromiss` brand-filled, `Günstigste` green wash, `Schnellste`
   and `Zuverlässigste` neutral). Operator rows and comparison rows (first class,
   second destination, alternative without D-Ticket) use the same grid with a
   dashed border; the first-class row sits directly under the same physical
   train with its price difference, the second destination is exactly one row
   per day after the requested destination's rows. Details open as a timeline
   with one control: the chevron in the chip row closes, the comparison to the
   day's fastest stands small under the price, the card ends on its single
   action (`Wählen` / `Gewählt`) with `Alle Tarife` as a text link. The
   timeline reads times, a dot-and-rail column, stop and platform, the train
   with its facts as chips (`Sprinter`, `Auslastung mittel`, `Bordbistro`,
   operator, priced class), the transfer as one sunken box (`12 min Umstieg ·
   88 % Anschlusschance`, `weiter 13:50 ab Gleis 7`, `Nächster Zug bei
   Verpassen: 14:12, Ankunft 16:40` from the day's own list), then
   `Zuverlässigkeit` as two unframed rows of three - `Pünktlich`, `Typisch`,
   `Ausgefallen`, then `Spätestens` (nine arrivals in ten), the season
   comparison and the `Score` the Kennzahl line is built from - and the
   sentence that these are historical values, not a forecast. A recent window
   that disagrees leads the first row.
   Sorting is one menu button (`Sortiert nach Empfohlen`) that opens a sheet:
   the recommendation alone on top, then `Ein Kriterium` (`Günstig`,
   `Schnell`, `Früh`, `Spät`), `Zuverlässigkeit` (`Zuverlässig`, `Pünktlicher
   Zug`, `Sicherer Anschluss`) and `Komfort` (`Wenig ausgelastet`), each with
   its half sentence. Filters are a sheet with all twelve `FareFilters` as
   word rows - the departure first as the day's time-of-day bands with
   `genau` for clock times - edited as a draft and applied by a primary button
   that carries the live count (`3 Verbindungen zeigen`); active filters return
   to the list as removable chips above one honest line (`3 von 12
   Verbindungen`, cheapest under the filters).
4. **Trip review:** one card per leg (`Hinfahrt · Di, 15. Sep.` chip,
   `Ändern`, the shared connection row, `Reise verfolgen` and `Teilen` as
   quiet actions), then ONE `Sparchecks` card with one row per check and leg
   (seat reservation, Deutschlandticket, ticket shops, further operators,
   split tickets, the missed-connection check): the label and its fact on the
   left, the verdict on the right (`kein Vorteil`, `kein Preis`, `44 %
   günstiger`); a row with something to do opens as a disclosure, a hit
   starts open. The seat block carries one button (`Bei ČD reservieren`) and
   the DB seat map as a text link. A direct second-class ICE, IC or railjet may include
   automatic reservation offers from ČD, MÁV or ÖBB. Lead with the cheapest
   complete offer, explain a foreign provider once, keep the exact route, date,
   train and class together, and preserve the DB action for travellers who
   want its seat map. A cheaper ticket seller never replaces or hides the
   normal DB booking. `Nach dem Buchen` is one card with two switch rows, each
   with one line under it: `Fahrten verfolgen · Live-Zeiten, Gleise,
   Entschädigung` (the hand-off to Fahrten, with the quiet fare question) and
   `Preise beobachten · je Richtung ein Alarm, Limit 69,99 € · Ändern` (one
   prepared alert per direction with the limit already 1.00 EUR below that
   direction's current low; `Ändern` opens the limit fields). The qualified
   total at fare scale with its party caption, the one primary booking action
   (combined or per direction, seller or operator checkout when chosen) and
   the one caption `Oder nur Hinfahrt · Rückfahrt. Preise unverbindlich,
   gebucht wird bei der DB.` form a sticky foot over the navigation, visible
   however far the review is scrolled; there is no `Zurück` button, the step
   rail is the way back. Partial fares remain qualified and cannot masquerade
   as the whole-trip total. From 64 rem the review is two columns: legs and
   the foot left, savings checks and `Nach dem Buchen` right.
   During a tracked journey, adopting an alternative is an explicit action
   (`Dieser folgen`). After arrival, keep the possible amount, official claim
   steps and shareable facts in one green card. Unknown fares stay unknown and
   never remove the official hand-off.
5. **Watchlist:** a collapsed alert is two lines: route and amber price, then
   context (`11.–17. Sep. · Limit 16,99 €`, `Fr, 2. Okt. · PKP · 89 PLN`,
   `Jeden Mo, Do · 12 Termine`) with the movement right in green. Freshness is
   one footer line beside `Jetzt prüfen`. The open card turns the old
   hierarchy around: the observed price is the largest number, the limit a
   quiet line with `Ändern` (the input appears only while editing), one row
   of icon tools under the head (`Preisalarm verwalten`: pause, duplicate,
   rename, filters, the weekday rule where none is set, delete at the far
   end), the history an amber step line with a green now-dot, a dashed limit
   and the measurements as points on the line (a tapped point names its
   price, travel day, train and time; the axis labels read at `--text-xs`),
   the travel days in the same fare grid as the search (a tapped day opens
   its results), `Bei bahn.de öffnen` as a quiet link when a link exists, one
   disclosure (`Alle Preise`) and the derived promise sentence. A tapped
   notification lands on the open card with a green
   found-line, the previous price as reference and one booking action.
   Recurring alerts show their weekday chips on the card; paused and ended
   alerts are dimmed one-liners with exactly one action (`Weiter`,
   `Duplizieren`). Use the same text role for watch and journey routes. The
   current best fare may come from any active journey provider, including a
   provider-only day; name that provider and keep native currency and the
   ECB provenance beside the approximate euro amount. From 60 rem the list
   selects on the left and the card fills the right pane.
6. **Journeys:** the balance is two stats (`Pünktlich x von y`,
   `Verspätung gesamt`); a measured saving is a caption, never a headline.
   The next journey is a card with a status chip and `Details` / `Begleiten`;
   earlier journeys are one line each with the outcome on the right (`+18
   min` with `Ankunft` under it, `Entschädigung möglich · ca. 18,75 €` as a
   green chip once the estimate is computed, `Ankunft nicht erfasst` stays
   muted and never reads as punctual). Three import paths fill one list:
   the search's `Fahrt verfolgen`, a pasted DB-Navigator or bahn.de link
   (`+ Neu` sheet) and the DB account (selection per booking, duplicate
   detection, fare left empty and editable). The live companion is built
   around the arrival tile: navy ground, the destination time as the largest
   number on the screen, hairline rows for `Für deine Planung · 9 von 10 bis`
   (the live model, planning line only — alarms use DB times exclusively) and
   `Nächster Halt`; a delay strikes the old time; a cancellation is the only
   danger use (`Ankunft entfällt`, never a misleading clock). A lost
   connection reads the next reachable alternative in the tile, lists
   alternatives in the search's connection row with the delay in the price
   slot and a reliability value, and `Dieser folgen` moves times, platforms
   and the reminder to that train while the booked arrival stays visible as
   the Fahrgastrechte baseline.
7. **Settings:** the overview shows every group as one row with its current
   value as caption (`Reisende & Klasse`, `Standardfilter`, `Weitere
   Anbieter`, `Zugarten`, notifications with a green status dot, appearance,
   data, help, version).
   There is no search-range setting: a search always opens on one week.
   Search defaults cover class, the optional first-class comparison (factory
   on), travellers with BahnCard and Deutschlandticket per person, bicycle,
   transport products and instant filters (factory: without night trains).
   There is no fare-ladder prefetch switch: every tier loads on demand behind
   `Alle Tarife`, and a setting whose only difference is a request per opened
   connection is the app's own accounting, not a traveller's decision. Providers are four roles, none omitted: six
   operators in the search comparison, four independent foreign journey
   searches, six ticket shops, three seat-reservation shops. Journey switches
   affect lists, calendar and alerts (off also removes DB-listed trains of
   that operator); ticket- and seat-shop switches affect only the automatic
   check after selection and never remove a DB row; an unknown or partial
   result fails closed. Notification and background problems are two status
   cards with one repair action each. DB-account management lives here
   (Fahrten only uses the connection); the iCloud scope is stated honestly
   (price history, notification state and DB access stay on the device);
   deleting all data confirms inline.
8. **Product footer:** show the independence, price disclaimer and solo-project
   credit once at the end of Profile. Do not repeat it below Search, Prices or
   Journeys.

### Control placement

Duplicate a control only when the second placement removes a repeated task
without changing its meaning:

| Surface | Controls | Reason |
| --- | --- | --- |
| Main search | ICE only, direct only | Broadly useful binary choices for the current trip |
| Options sheet | Every choice that changes the DB request | Complete per-trip query editor, applied with one button |
| Profile defaults | Class, first-class comparison, travellers, bicycle, transport products, instant filters | Stable traveller choices and safe reusable defaults |
| Result filters | All twelve `FareFilters`, as a draft with a live count | Recomputes loaded data without another request |

Deutschlandticket-only journeys, transfer caps, minimum transfer time,
arrival mode, and via stops stay out of Profile. They depend on the route or
day and can silently remove useful connections when persisted. Transport
products are a default since the 2026-08 redesign because the search offers
presets to change them in one tap.

Hierarchy changes must preserve behavior: route/options changes clear stale
selections, same-day returns validate timestamps, cached and notification entry
paths still fetch missing connections, filters do not silently summarize hidden
selections, and booking links retain the selected provider and leg semantics.

On the booking summary, applicable savings checks start automatically for each
selected leg. The ticket result leads with one decision: the cheapest complete
exact fare for the same journey, its seller and the DB reference. The DB action
always remains visible. Known disadvantages follow in a
short `Dafür:` sentence before the booking action; an unknown condition cannot
win. The seat-reservation result is a flat source comparison rather than a
nested card: DB reference price, the selected cheapest provider, then one
booking action. Unavailable providers do not become a list the traveller has to
scan. Every action prepares the provider session automatically; route, date,
train, class and fare are never a second form in Bahnsparer. A percentage is
shown only for live, currency-normalized prices; no offer and failed check
remain separate states.

An independently discovered provider journey uses the same `Fahrten` handoff
as a DB journey. If train number, stops and times resolve through DB Vendo, the
existing live companion supplies DB times, platforms and transfer guidance.
Without a match, the saved journey keeps its planned itinerary and shows a
specific no-live state. Unknown live data never becomes zero delay.

### Website: evidence, action, then depth

1. The shared masthead keeps the wordmark, theme control, and primary “App
   laden” action compact and available on every public route.
2. The landing hero leads with one concrete use case and the fare grid as real
   product evidence. “Handbuch ansehen” is secondary.
3. Fixed-date and flexible travellers receive equal weight immediately below
   the hero.
4. Three lead capabilities remain prominent. The complete supporting inventory
   stays visible as three balanced six-item lists. Each function gets one short
   explanation; details remain in the handbook. The shared masthead links to
   real subpages instead of repeating anchors within the landing page. The
   landing FAQ keeps only the nine questions that matter before installing.
5. `ArticlePage` and `ArticleSection` own editorial navigation and evidence;
   `LegalPage` owns restrained reading-width legal content. Do not merge them.
6. Editorial art and product/data figures must explain the adjacent claim. Use
   the warm-paper illustration style for concepts, but prefer live product
   previews and data-driven figures when the site already has the underlying
   information. The Bahndaten overview hero combines the measured punctuality
   rate, monthly trend, and delay summary in one compact panel. Keep decorative
   imagery out of legal pages.
7. Rail directories reveal 12 entries initially and disclose the remainder on
   demand. Reports show a compact chronological trend before the full list.
8. Embedded handbook and legal routes omit public-site chrome but keep the
   independence statement.

## 6. Component patterns

### App

| Pattern | Contract |
| --- | --- |
| Button | 48 px default target; brand-filled primary; border-based default; quiet text action only for secondary work |
| Book link | An anchor, not a button, because it opens the provider and must retain link behavior |
| Card | `--surface`, 1 px line, 10 px radius, 16 px padding; use only for a coherent unit |
| Disclosure | Native `details` / `summary`, 48 px summary target, plain plus/minus state |
| Notice / hint | Sunken neutral surface; warnings strengthen ink instead of becoming brand red |
| Fare grid | Seven fixed columns, discrete bands, amber fares, green cheapest state, selected/marked rings, functional skipped hatch; the same grid renders read-only during a scan and on a price-alert card |
| Stats | Auto-fitting cells separated by the container’s 1 px gap, not brittle child-border rules |
| Empty state | A finished bordered surface with a short explanation, never a dashed drop-zone treatment |
| Segmented / chip | Use only for true exclusive or multiple selection; state must be semantic (`aria-pressed` or native input) |
| Progress | Animate `transform`, not width, so a 28-day scan does not relayout on every update |
| Sheet | Native `dialog`: bottom sheet below 40 rem, centred dialog above; head with the title and at most one quiet action, scrolling body, footer with the primary action carrying a live count; the page behind is inert |
| Connection row | Three anchors (time + trains, duration + transfer, amber price) and one Kennzahl line (reliability dot + %, seat icon + occupancy word); chips for best marks; dashed border for operator and comparison rows; the same row serves search, trip review and rescue alternatives |
| Arrival tile | Navy ground, destination time as the largest number on the screen, hairline rows for planning line and next stop; strikethrough for a superseded time; danger only for a cancellation |

### Website

| Pattern | Contract |
| --- | --- |
| `SiteShell` | Shared masthead and footer for public pages; compact, border-led, no promotional chrome stack |
| `Wordmark` | Light/dark mark swap plus one text accessible name |
| `LandingSection` | Border rule, max-width container, generous vertical rhythm; avoid a generic card wrapper |
| `.board` / `FareGrid` | The hero evidence; matches app fare semantics and contrast |
| `ArticlePage` | Sticky grouped index on desktop, native index disclosure on mobile |
| `ArticleSection` | Optional evidence rail on desktop, single reading column on mobile |
| `EditorialImage` | Captioned warm-paper concept art from `site/public/editorial`; only when it clarifies the topic |
| Product/data figure | Accessible HTML built from real product or rail data; exact values remain visible as text |
| `LegalPage` | `68ch` reading measure and independence note in embedded mode |
| `Faq` | Native accordion; visible text and structured data share one item source |

## 7. Theme, responsive, and accessibility contract

### Theme

Both surfaces resolve light, dark, or system preference to `<html data-theme>`
before paint. CSS consumes that attribute and never independently chooses a
palette with `prefers-color-scheme`, so an explicit light preference can override
a dark device.

The meta theme color matches the `--surface` band beneath browser chrome. In the
Capacitor app, status-bar style names refer to icon contrast: a resolved dark
theme uses `Style.Dark` for light foreground icons; a resolved light theme uses
`Style.Light` for dark foreground icons. Apply the native style after the bridge
is available and whenever the resolved theme changes. Android also mirrors the
resolved preference into AppCompat night mode: older WebViews leave the system-bar
area and native controls owned by the activity, so icon style alone can otherwise
produce white status-bar icons on a white window in the app's dark theme.

### Responsive behavior

- The app includes safe-area insets and a bottom reserve for fixed navigation.
- At 320 px, flexible date pairs stack into one column so native date controls
  cannot force the search card wider than the viewport.
- The website supports narrow phone through desktop without horizontal scroll.
- Editorial evidence moves below prose and navigation collapses on small screens.
- Embedded pages remain usable inside the app’s narrower viewport.

### Accessibility

| Minimum | Use |
| --- | --- |
| 48 px | app buttons, inputs, selects, switches, disclosures, primary controls |
| 44 px | compact app variants and all website interactive targets |
| 60 px | app bottom-navigation destinations |

Text meets WCAG 2.2 AA: 4.5:1 for normal text and 3:1 for large text. Focus is a
3 px `--brand` outline with 2 px offset; controls inside clipped groups move the
ring inward instead of losing it. Color never carries meaning alone: cancelled
connections use a strike, partial fares use a label, occupancy uses bar count,
and selected or cheapest cells use surface/ring treatment as well as color.

Native text size is part of the layout contract, not a browser default to pin.
On iOS, `font: -apple-system-body` on `body` supplies the Dynamic Type size. A
hidden system-font probe measures that style and publishes an absolute
`--native-text-size`; its resize observer follows changes made while the app is
open, and the absolute value stops nested captions from compounding the scale.
Spacing, widths, and breakpoints remain root-relative so only type scales. The
fixed wordmark is identity chrome; functional labels, controls, explanations,
and values scale through the full system range. At 200%, long labels wrap and
bottom-navigation destinations grow rather than clipping or disappearing.

Use one `h1`, ordered headings, labeled landmarks, real buttons and links,
visible focus, captions and equivalent alt text for screenshots, real text for
chart values, and `prefers-reduced-motion` for every animation.

## 8. Copy, validation, and screenshots

### Copy

- German `du`, never `Sie`; calm, exact, concise, and without emoji.
- Lead with the answer. Put the caveat beside the claim, not in hidden legal
  copy: “Preise unverbindlich, gebucht wird auf bahn.de.”
- Pricing is present tense: “Kostenlos. Kein Konto, keine Zahlungsdaten.” Never
  promise permanent free access.
- Split tickets are checked, not promised to save. Background timing is a system
  allowance, not a guaranteed interval.
- Terminology mirrors the visible UI labels.

### Verification

For any changed app design:

```sh
cd app
npm run check
npm run build
```

`check:contrast` parses app and site CSS, verifies Palette B, confirms all 13
shared tokens match in both themes, checks the real foreground/background pairs,
and enforces the no-DB-red hue guard. The app check also validates attributes,
versions, tests, store screenshot dimensions, and real Chromium layout geometry
at 320 px with normal, 130%, and 200% text.

For any changed website design:

```sh
cd site
npm run typecheck
npm run lint
npm run test
npm run check:copy
npm run build
```

Tests are not visual evidence. Verify app changes in an installed iOS or Android
artifact and website changes in a browser at desktop, phone, dark, light, and
320 px where relevant. Read the accessibility tree, exercise disclosures and
primary actions, and confirm no horizontal overflow.

When the shipped app changes visually, rebuild all store screenshot sets from
the running artifact. Use the canonical Palette B presentation background,
retain truthful UI states and store-safe copy, validate exact dimensions, and
inspect a contact sheet before publishing.
