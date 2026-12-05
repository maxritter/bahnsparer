# Preisvolatilität - the measurement harness

Measures how often, and how far, DB moves the price of the **same journey** over
days. The story it exists to support: a traveller cannot sit and refresh all
day, and the app watches in the background instead.

## Running it

Two terminals, from `app/`:

```bash
caffeinate -is npm run volatility:collect   # leave running for days; Ctrl-C stops it
npm run volatility:dashboard                # http://localhost:7654
```

| Command | What it does |
| --- | --- |
| `npm run volatility:collect` | Collect forever. Resumes on restart, keeps the anchored travel dates. |
| `npm run volatility:collect -- --reset` | **Start a fresh collection**: drop every sample, re-anchor the travel dates to today. |
| `npm run volatility:plan` | Print the journeys, the travel dates and the request budget. Makes no requests. |
| `npm run volatility:dashboard` | Read-only live view. Safe to start and stop while collecting. |
| `npm run volatility:health` | Is it still alive? Exits 1 when the last write is older than 2,5 cycles. |
| `npm run volatility:backup` | Health check plus a consistent snapshot into `backups/`. |
| `npm run volatility:report` | Write the study: `docs/volatility-study.md` plus the raw `.json`. |
| `npm run typecheck:volatility` | Typecheck these modules (separate from the app build). |
| `npx vitest run tests/unit/volatility-*.test.ts` | The tests. |

**Check on a long run rather than trusting it.** A collection once stayed alive
in `ps` while writing nothing for two hours, and a week-long run that dies on day
two is the whole story lost. `npm run volatility:health` answers that in one
command and exits non-zero, so `watch -n 600 npm run volatility:health` works.
Note that `caffeinate -i` stops idle sleep but **not** a closed lid.

`VOLA_DB` points at another database, `VOLA_INTERVAL_MIN` overrides the cadence,
`VOLA_PORT` the dashboard port. Data lives in
`~/.bahnsparer-experiments/volatility/prices.db` - outside the repo, so hourly
writes never churn git.

## Changing what is measured

Edit **`scenarios.json`** and restart. Corridors, booking horizons, departure
windows and request profiles all live there; no engine code needs touching. Every
field is validated on load, because DB accepts an unknown product code and prices
something else rather than rejecting it - a typo would otherwise produce a run
that looks healthy for a week and answers a different question.

## The figure the story rests on

**"Beobachten bringt X EUR"** - `watcherAdvantage`, the mean price of a journey
minus the lowest price seen for it. Someone who looks up a fare once pays
whatever it happens to be, and averaged over every moment they might have looked,
that is the mean; an app that watches books the low. It is honest only as a
statement about the observation window, and the report says so in the document
rather than leaving a journalist to find it.

## Three things the numbers depend on

**Price the journey a person would book.** The unconstrained day minimum is
almost always the 00:00 bucket, a pre-dawn or multi-change regional itinerary.
Measured 2026-08-11, Muenchen -> Hamburg read **17,99 EUR** that way, while the
direct mid-day ICE cost **99,99 EUR** at seven days' notice with a 141,99 EUR
morning peak. That is why every scenario carries a departure window, and why
`ice_direct_midday` leads the dashboard.

**The premium scenarios are where the movement is.** Over the first 16 h of
collection, series averaging 50-80 EUR swung 9,75 EUR and repriced 1,3x, while
series under 25 EUR swung 1,62 EUR and repriced 0,3x. A cheap short hop is a
quiet series.

**The weekday is part of the sample, not an accident of arithmetic.** Round
horizons against a Tuesday anchor put four of five travel dates on a Tuesday -
the cheapest, quietest day of the week. The offsets in `scenarios.json` are
chosen so Friday departures and Sunday returns are covered too; re-derive them if
the anchor changes.

## Method, for anyone checking the figures

- Source: `int.bahn.de`, `angebote/tagesbestpreis` - the same price DB's own site
  shows. Requests go through `curl`; node's fetch is fingerprint-blocked
  (see `docs/db-api-findings.md`).
- One adult, 2nd class, no BahnCard.
- A stored price is the cheapest **non-teilpreis** fare under that scenario. A
  teilpreis covers only part of the route, so counting it would invent a saving.
- Travel dates are **absolute**, anchored on the first run, so every cycle
  re-prices the same journeys - a change in a logged price is a real repricing,
  never a different day sliding into view.
- A failed request is stored with `ok = 0` and no price. A gap is a gap, never a
  "no change".
- Request pacing is AIMD with jitter and per-horizon cadence. Measured over 16 h
  at 216 requests per cycle: 18.248 samples, 99,2 % ok, zero 429s.
