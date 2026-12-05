import { beforeEach, describe, expect, it, vi } from 'vitest'

const { nativeShare, clipboardWrite } = vi.hoisted(() => ({
	nativeShare: vi.fn(async () => undefined),
	clipboardWrite: vi.fn(async () => undefined),
}))

vi.mock('@capacitor/share', () => ({ Share: { share: nativeShare } }))

import {
	openShareSheet, shareApp, shareArrival, shareButtonLabel, shareClaimFacts, shareConnection, shareDay,
	socialShareLinks,
} from '../../src/lib/share.js'
import { sharedSearchFromUrl } from '../../src/lib/share-link.js'
import type { Connection, Leg, Station } from '../../src/lib/types.js'
import type { TrackedJourney } from '../../src/lib/journeys.js'

const leg = (over: Partial<Leg> = {}): Leg => ({
	line: 'ICE 1003', product: 'ICE', category: 'ICE', number: '1003',
	from: 'Berlin Hbf', to: 'München Hbf', fromExtId: null, toExtId: null,
	departure: '2026-08-09T04:36:00Z', arrival: '2026-08-09T10:23:00Z',
	fromPlatform: null, toPlatform: null, fromPlatformActual: null, toPlatformActual: null,
	departureRealtime: null, arrivalRealtime: null, samePlatformAfter: false,
	direction: null, amenities: [], occupancy: null, cancelled: false,
	...over,
})

const connection = (over: Partial<Connection> = {}): Connection => ({
	departure: '2026-08-09T04:36:00Z',
	arrival: '2026-08-09T10:23:00Z',
	durationMs: 5 * 3600_000 + 47 * 60_000,
	changes: 0,
	price: 64.99,
	legs: [leg()],
	stopovers: [],
	occupancy: null,
	departureRealtime: null,
	arrivalRealtime: null,
	disruption: null,
	notices: [],
	hasPartialPrice: false,
	cancelled: false,
	runsOn: null,
	...over,
})

const station = (name: string, extId: string): Station => ({
	id: `A=1@O=${name}@L=${extId}@`, extId, name,
})
const ROUTE = {
	from: station('Berlin Hbf', '8011160'),
	to: station('München Hbf', '8000261'),
}
const HREF = 'https://www.bahn.de/buchung/start?hd=2026-08-09T06:36:00'

beforeEach(() => {
	nativeShare.mockReset()
	nativeShare.mockResolvedValue(undefined)
	clipboardWrite.mockReset()
	clipboardWrite.mockResolvedValue(undefined)
	Object.defineProperty(navigator, 'clipboard', {
		configurable: true,
		value: { writeText: clipboardWrite },
	})
})

describe('sharing a connection', () => {
	it('carries the day, because a price without one cannot be used', () => {
		const { text } = shareConnection(connection(), ROUTE, '2026-08-09', HREF, 66)
		expect(text).toContain('Berlin Hbf')
		expect(text).toContain('München Hbf')
		expect(text).toMatch(/9\.\s*August/)
		expect(text).toContain('64,99')
	})

	it('never promises the price will hold', () => {
		// The reader opens this minutes later, against a contingent that may be
		// gone. Leaving the caveat out makes the sender look like they guaranteed it.
		const { text } = shareConnection(connection(), ROUTE, '2026-08-09', HREF, 66)
		expect(text).toMatch(/ohne Gewähr/)
		expect(text).toMatch(/bahn\.de/)
	})

	it('quotes punctuality only when there is a figure', () => {
		expect(shareConnection(connection(), ROUTE, '2026-08-09', HREF, 66).text)
			.toMatch(/66\s*% historisch pünktlich/)
		// A regional leg has no record, and "0 % puenktlich" would be a lie.
		expect(shareConnection(connection(), ROUTE, '2026-08-09', HREF, null).text)
			.not.toMatch(/pünktlich/)
	})

	it('shares a Bahnsparer preview that keeps the exact booking hand-off', () => {
		const target = shareConnection(connection(), ROUTE, '2026-08-09', HREF, null)
		const url = new URL(target.url)
		expect(url.origin + url.pathname).toBe('https://bahnsparer.de/teilen')
		expect(url.searchParams.get('from')).toBe('Berlin Hbf')
		expect(url.searchParams.get('to')).toBe('München Hbf')
		expect(url.searchParams.get('fromExtId')).toBe('8011160')
		expect(url.searchParams.get('departure')).toBe(connection().departure)
		expect(url.searchParams.get('book')).toBe(HREF)
		expect(target.text).not.toContain(HREF)
		expect(target.title).toContain('Berlin Hbf')
	})

	it('is plain text that survives a paste into a chat', () => {
		const { text } = shareConnection(connection(), ROUTE, '2026-08-09', HREF, 66)
		expect(text).not.toMatch(/[*_`<>]/)
		expect(text.split('\n').every(line => line.trim().length > 0)).toBe(true)
	})
})

describe('sharing a day', () => {
	it('quotes the cheapest fare and no departure time', () => {
		// Someone forwarding a day is answering "when should we go" - a departure
		// time narrows that back down to one answer.
		const { text, url } = shareDay(ROUTE, '2026-08-09', 27.99, 'https://www.bahn.de/day')
		expect(text).toContain('27,99')
		expect(text).not.toMatch(/\d{2}:\d{2}/)
		expect(new URL(url).searchParams.get('priceKind')).toBe('from')
	})

	it('omits the price line when the day has none', () => {
		const { text } = shareDay(ROUTE, '2026-08-09', null, 'https://www.bahn.de/day')
		expect(text).not.toMatch(/ab .*€/)
		expect(text).toMatch(/ohne Gewähr/)
	})
})

describe('sharing Bahnsparer itself', () => {
	it('uses the same time-and-money promise and journey arc as the stores', () => {
		const target = shareApp()
		expect(target.title).toBe('Bahnsparer: Zeit & Geld sparen')
		expect(target.text).toContain('Zeit und Geld')
		expect(target.text).toContain('von der Suche bis zur Ankunft')
		expect(target.text).toMatch(/Preis, Fahrzeit und bisherige P.nktlichkeit/i)
		expect(target.text).toMatch(/Preisalarme/)
		expect(target.text).toMatch(/live/)
		expect(target.text).not.toMatch(/garantiert|immer|billigster/i)
		expect(target.url).toBe('https://bahnsparer.de/#laden')
	})

	it('offers the recommendation on the big social networks with the full payload', () => {
		const target = shareApp()
		const links = socialShareLinks(target)
		expect(links.map(link => link.id)).toEqual(['whatsapp', 'telegram', 'x', 'facebook'])
		for (const link of links) {
			const url = new URL(link.href)
			expect(url.protocol).toBe('https:')
			// Every network carries at least the app link; most also carry the text.
			expect(decodeURIComponent(link.href)).toContain(target.url)
			expect(link.label.length).toBeGreaterThan(0)
		}
		const whatsapp = new URL(links[0].href)
		expect(whatsapp.hostname).toBe('wa.me')
		expect(decodeURIComponent(whatsapp.search)).toContain('Zeit und Geld')
	})
})

describe('opening the platform share sheet', () => {
	it('distinguishes a completed share from a cancelled one', async () => {
		expect(await openShareSheet(shareApp())).toBe('shared')

		nativeShare.mockRejectedValueOnce(new Error('cancelled'))
		expect(await openShareSheet(shareApp())).toBe('cancelled')
		expect(clipboardWrite).not.toHaveBeenCalled()
	})

	it('copies the complete payload when native sharing fails', async () => {
		nativeShare.mockRejectedValueOnce(new Error('not available'))
		const target = shareApp()
		expect(await openShareSheet(target)).toBe('copied')
		expect(clipboardWrite).toHaveBeenCalledWith(`${target.text}\n${target.url}`)
	})

	it('reports an unavailable share only after the clipboard also fails', async () => {
		nativeShare.mockRejectedValueOnce(new Error('not available'))
		clipboardWrite.mockRejectedValueOnce(new Error('blocked'))
		expect(await openShareSheet(shareApp())).toBe('unavailable')
	})

	it('provides one consistent visible label for every caller', () => {
		expect(shareButtonLabel(null, 'Teilen', 'Kopiert')).toBe('Teilen')
		expect(shareButtonLabel('copied', 'Teilen', 'Kopiert')).toBe('Kopiert')
		expect(shareButtonLabel('unavailable', 'Teilen', 'Kopiert')).toBe('Teilen nicht möglich')
		expect(shareButtonLabel('cancelled', 'Teilen', 'Kopiert')).toBe('Teilen')
	})
})

describe('sharing a live arrival', () => {
	it('sends the current arrival rather than the planned one', () => {
		const target = shareArrival('Berlin Hbf', 'München Hbf', '2026-08-09T10:48:00+02:00', 'ICE 1003')
		expect(target.text).toContain('München Hbf')
		expect(target.text).toContain('10:48')
		expect(target.text).toContain('ICE 1003')
		expect(target.url).toBe('https://bahnsparer.de')
	})
})

describe('sharing facts for a passenger-rights claim', () => {
	const tracked = (fare: number | null): TrackedJourney => ({
		id: 'j1',
		createdAt: 0,
		farePaidEur: fare,
		lastCheckedAt: 1,
		legs: [{
			line: 'ICE 691', category: 'ICE', number: '691',
			from: 'Berlin Hbf', to: 'M\u00fcnchen Hbf', fromExtId: '8011160', toExtId: '8000261',
			departure: '2026-08-12T08:00:00+02:00', arrival: '2026-08-12T12:00:00+02:00',
			actualArrival: '2026-08-12T13:13:00+02:00', cancelled: false,
		}],
	})

	it('contains every fact needed to find and describe the journey', () => {
		const target = shareClaimFacts(tracked(89.9))
		expect(target.text).toContain('Berlin Hbf \u2192 M\u00fcnchen Hbf')
		expect(target.text).toContain('ICE 691')
		expect(target.text).toMatch(/Planm\u00e4\u00dfige Ankunft: 12:00 Uhr/)
		expect(target.text).toMatch(/Tats\u00e4chliche Ankunft: 13:13 Uhr/)
		expect(target.text).toMatch(/1 h 13 min Versp\u00e4tung/)
		expect(target.text).toMatch(/Fahrpreis: 89,90 \u20ac/)
		expect(target.url).toBe('https://www.bahn.de/buchung/reiseuebersicht/vergangene')
	})

	it('names an unknown fare instead of turning it into zero', () => {
		expect(shareClaimFacts(tracked(null)).text).toContain('Fahrpreis: nicht eingetragen')
	})
})

describe('opening a shared search in the app', () => {
	it('reconstructs the stations and day from a Bahnsparer deep link', () => {
		const url = new URL('bahnsparer://search')
		url.searchParams.set('from', ROUTE.from.name)
		url.searchParams.set('fromId', ROUTE.from.id)
		url.searchParams.set('fromExtId', ROUTE.from.extId)
		url.searchParams.set('to', ROUTE.to.name)
		url.searchParams.set('toId', ROUTE.to.id)
		url.searchParams.set('toExtId', ROUTE.to.extId)
		url.searchParams.set('day', '2026-08-09')

		expect(sharedSearchFromUrl(url.toString())).toEqual({
			origin: ROUTE.from,
			destination: ROUTE.to,
			isoDay: '2026-08-09',
		})
	})

	it('rejects unrelated, incomplete and impossible links', () => {
		expect(sharedSearchFromUrl('https://bahnsparer.de/teilen?from=Berlin')).toBeNull()
		expect(sharedSearchFromUrl('bahnsparer://search?from=Berlin')).toBeNull()
		expect(sharedSearchFromUrl(
			'bahnsparer://search?from=A&fromId=1&fromExtId=2&to=B&toId=3&toExtId=4&day=2026-02-30',
		)).toBeNull()
	})
})
