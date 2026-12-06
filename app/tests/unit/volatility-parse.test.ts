// Tests for the price-volatility collector's response decoding.
//
// Two of these guard against bugs that actually shipped. The 201 check: the
// collector once required exactly HTTP 200 while tagesbestpreis answers a POST
// with 201, so every price it fetched was thrown away and stored as a gap - 72
// journeys, zero data. The window check: the day minimum is almost always the
// 00:00 bucket, so reporting it described a pre-dawn journey nobody books
// (Muenchen -> Hamburg read 17,99 EUR against 99,99 EUR for the mid-day direct
// ICE a traveller actually takes).
//
// The fixture is the same recorded response db-api.test.ts uses, so these fail
// if DB renames a field we depend on.

import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { bucketHour, cheapest, cheapestBucket, decode, is2xx } from '../../scripts/volatility/parse.js'
import type { Bucket } from '../../scripts/volatility/types.js'

const HERE = dirname(fileURLToPath(import.meta.url))
const FIXTURE = readFileSync(join(HERE, '..', 'fixtures', 'tagesbestpreis.json'), 'utf8')

const MIDDAY = ['10', '13', '16']

describe('is2xx', () => {
	it('accepts 201 Created, the status tagesbestpreis actually returns', () => {
		expect(is2xx('201')).toBe(true)
	})

	it('accepts 200', () => {
		expect(is2xx(200)).toBe(true)
	})

	it('rejects non-2xx statuses and the internal failure tags', () => {
		for (const status of ['199', '300', '403', '429', '500', '503', 'parse', 'curl:7', '']) {
			expect(is2xx(status)).toBe(false)
		}
	})
})

describe('decode against the recorded response', () => {
	it('reads every bucket with its fare', () => {
		const { buckets, min } = decode(FIXTURE)
		// Fixture: 3 buckets - 00:00 = 70,99, 07:00 = 75,99, 10:00 = 74,99, all
		// full fares. Read out of the raw JSON by hand, not from this parser.
		expect(buckets).toHaveLength(3)
		expect(buckets?.map(b => b.p)).toEqual([70.99, 75.99, 74.99])
		expect(min).toBe(70.99)
	})

	it('reads the bucket start from `ab`, not from a nested field', () => {
		// An earlier build read abschnitte[0].abfahrtsZeitpunkt and stored null for
		// every bucket, which silently disabled every departure window.
		const { buckets } = decode(FIXTURE)
		expect(buckets?.[0].ab).toBe('2026-08-20T00:00:00')
		expect(buckets?.every(b => typeof b.ab === 'string')).toBe(true)
	})

	it('carries the journey behind the fare - duration and changes', () => {
		// Reporting a price without the journey behind it is what made the old
		// numbers misleading. The fixture's first bucket holds TWO direct ICE
		// connections, 14940 s and 14700 s, so the shortest is 14700 s - read out
		// of the raw JSON, and the reason this is a minimum and not the first hit.
		const { buckets } = decode(FIXTURE)
		expect(buckets?.[0].dur).toBe(14700)
		expect(buckets?.[0].ch).toBe(0)
	})

	it('takes the SHORTEST journey in a bucket, not whichever DB listed first', () => {
		const body = JSON.stringify({
			intervalle: [{
				ab: '2026-01-01T10:00:00', preis: { betrag: 50 },
				verbindungen: [
					{ verbindung: { verbindungsDauerInSeconds: 20_000, umstiegsAnzahl: 2 } },
					{ verbindung: { verbindungsDauerInSeconds: 15_000, umstiegsAnzahl: 1 } },
				],
			}],
		})
		const { buckets } = decode(body)
		expect(buckets?.[0].dur).toBe(15_000)
		expect(buckets?.[0].ch).toBe(1)
	})

	it('distinguishes an empty day from an unparseable body', () => {
		expect(decode(JSON.stringify({ intervalle: [] }))).toEqual({ min: null, buckets: [] })
		expect(decode('<html>Access blocked</html>')).toEqual({ min: null, buckets: null })
	})

	it('survives a response whose intervals are missing fields', () => {
		const body = JSON.stringify({ intervalle: [{}, { preis: {} }, { ab: 5, preis: { betrag: 'x' } }] })
		const { buckets, min } = decode(body)
		expect(buckets).toHaveLength(3)
		expect(min).toBeNull()
		expect(buckets?.every(b => b.p === null && b.dur === null && b.ch === null)).toBe(true)
	})
})

describe('bucketHour', () => {
	it('extracts the hour a bucket starts at', () => {
		expect(bucketHour('2026-08-20T13:00:00')).toBe('13')
	})

	it('returns null for anything that is not a timestamp', () => {
		expect(bucketHour(null)).toBeNull()
		expect(bucketHour('2026-08-20')).toBeNull()
	})
})

describe('cheapest with a departure window', () => {
	it('considers the whole day when no window is given', () => {
		expect(cheapest(decode(FIXTURE).buckets)).toBe(70.99)
	})

	it('excludes buckets outside the window', () => {
		// Fixture: the cheapest fare (70,99) departs at 00:00, so a mid-day window
		// must skip it and return the 10:00 fare of 74,99. This asserts the night
		// bucket is really dropped, not merely that some minimum exists.
		expect(cheapest(decode(FIXTURE).buckets, MIDDAY)).toBe(74.99)
	})

	it('excludes teilpreise, which do not cover the route', () => {
		const buckets: Bucket[] = [
			{ ab: '2026-01-01T10:00:00', p: 19.99, teil: true, dur: null, ch: null },
			{ ab: '2026-01-01T13:00:00', p: 44.99, teil: false, dur: null, ch: null },
		]
		expect(cheapest(buckets, MIDDAY)).toBe(44.99)
	})

	it('returns null when the window contains no sellable fare', () => {
		const buckets: Bucket[] = [{ ab: '2026-01-01T00:00:00', p: 10, teil: false, dur: null, ch: null }]
		expect(cheapest(buckets, MIDDAY)).toBeNull()
		expect(cheapest([], null)).toBeNull()
		expect(cheapest(null, null)).toBeNull()
	})
})

describe('cheapestBucket', () => {
	it('returns the bucket the cheapest fare belongs to, with its journey', () => {
		const buckets: Bucket[] = [
			{ ab: '2026-01-01T10:00:00', p: 89.99, teil: false, dur: 21600, ch: 0 },
			{ ab: '2026-01-01T13:00:00', p: 59.99, teil: false, dur: 27000, ch: 1 },
		]
		const best = cheapestBucket(buckets, MIDDAY)
		expect(best?.p).toBe(59.99)
		expect(best?.dur).toBe(27000)
		expect(best?.ch).toBe(1)
	})

	it('returns null when nothing qualifies', () => {
		expect(cheapestBucket([], MIDDAY)).toBeNull()
	})
})
