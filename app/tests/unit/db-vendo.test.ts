import { describe, expect, it, vi } from 'vitest'
import { createVendoApi } from '../../src/lib/db-vendo.js'
import { fareOffersOf } from '../../src/lib/db-vendo-fares-offers.js'
import type { Transport, TransportRequest } from '../../src/lib/types.js'

/** A transport that answers every request with one canned body. */
const canned = (body: string, status = 200): Transport => async () => ({ status, body })

/** A transport that records the request it was given, for asserting the contract. */
const recording = (body: string, status = 200): { transport: Transport, last: () => TransportRequest | null } => {
	let seen: TransportRequest | null = null
	return { transport: async (req) => { seen = req; return { status, body } }, last: () => seen }
}

describe('vendo trainRun', () => {
	// Regression: a train's attributNotizen carry `priority` as a NUMBER (a display
	// order, e.g. 260), while disruption notes carry it as a string ("HOCH"). An
	// earlier priorityOf called `.toUpperCase()` unconditionally, so a real RE run
	// threw during parse and the screen read "Zuglauf nicht erreichbar". Measured
	// on Berlin Hbf -> RE5, 2026-08-12.
	it('parses a run whose attribute notes carry a numeric priority', async () => {
		const body = JSON.stringify({
			mitteltext: 'RE5',
			zugnummer: '4312',
			produktGattung: 'RE',
			attributNotizen: [{ key: 'FB', text: 'Fahrradmitnahme begrenzt moeglich', priority: 260 }],
			himNotizen: [{ text: 'Bauarbeiten zwischen Demmin und Rakow', priority: 'HOCH' }],
			halte: [
				{
					ort: { name: 'Grimmen', evaNr: '8012345', mainMastEvaNr: '8012000' },
					abgangsDatum: '2026-08-12T13:24:00+02:00',
					ezAbgangsDatum: '2026-08-12T13:30:00+02:00',
					gleis: '2',
					ezGleis: '2',
					auslastungsInfos: [{ klasse: 'KLASSE_2', stufe: 1 }],
				},
				{ ort: { name: 'Berlin Suedkreuz' }, ankunftsDatum: '2026-08-12T15:00:00+02:00', istZusatzhalt: true },
			],
			polylineGroup: { polylineDesc: [{ coordinates: [{ latitude: 54.1, longitude: 13.0 }, { latitude: 52.5, longitude: 13.3 }] }] },
		})
		const api = createVendoApi({ transport: canned(body) })
		const run = await api.trainRun('some-zuglauf-id')

		expect(run.line).toBe('RE5')
		expect(run.stops).toHaveLength(2)
		expect(run.stops[0].name).toBe('Grimmen')
		expect(run.stops[0].evaNr).toBe('8012345')
		expect(run.stops[0].mainMastEvaNr).toBe('8012000')
		expect(run.stops[0].delayMinutes).toBe(6) // 13:24 -> 13:30
		expect(run.stops[0].platform).toBe('2')
		expect(run.stops[0].platformActual).toBeNull() // gleis === ezGleis, no change
		expect(run.stops[0].occupancy).toEqual({ first: 0, second: 1 })
		expect(run.stops[1].additional).toBe(true)
		expect(run.destination).toBe('Berlin Suedkreuz')
		expect(run.polyline).toHaveLength(2)
		// The HOCH disruption is surfaced; the numeric-priority attribute note is
		// present but not HOCH, so it never shows as a major notice.
		expect(run.notices.some(note => note.priority === 'HOCH' && note.text.startsWith('Bauarbeiten'))).toBe(true)
		expect(run.notices.some(note => note.text === 'Fahrradmitnahme begrenzt moeglich')).toBe(true)
		expect(run.notices.filter(note => note.priority === 'HOCH')).toHaveLength(1)
	})
})
describe('vendo departures', () => {
	it('maps a board row with a live delay and a platform change', async () => {
		const body = JSON.stringify({
			bahnhofstafelAbfahrtPositionen: [{
				zuglaufId: 'z1',
				mitteltext: 'ICE 846',
				richtung: 'Muenchen Hbf',
				gleis: '7',
				ezGleis: '8',
				abgangsDatum: '2026-08-12T15:47:00+02:00',
				ezAbgangsDatum: '2026-08-12T16:03:00+02:00',
			}],
		})
		const api = createVendoApi({ transport: canned(body) })
		const rows = await api.departures('8011160')

		expect(rows).toHaveLength(1)
		expect(rows[0].line).toBe('ICE 846')
		expect(rows[0].towards).toBe('Muenchen Hbf')
		expect(rows[0].delayMinutes).toBe(16) // 15:47 -> 16:03
		expect(rows[0].platform).toBe('7')
		expect(rows[0].platformActual).toBe('8')
		expect(rows[0].zuglaufId).toBe('z1')
		expect(rows[0].cancelled).toBe(false)
	})

	it('flags a cancelled row from its realtime note', async () => {
		const body = JSON.stringify({
			bahnhofstafelAbfahrtPositionen: [{
				zuglaufId: 'z2',
				mitteltext: 'RE 3',
				richtung: 'Stralsund',
				abgangsDatum: '2026-08-12T15:50:00+02:00',
				echtzeitNotizen: [{ text: 'Der Zug faellt heute aus.' }],
			}],
		})
		const api = createVendoApi({ transport: canned(body) })
		const rows = await api.departures('8011160')
		expect(rows[0].cancelled).toBe(true)
	})

	it('flags a multi-word segment cancellation', async () => {
		const body = JSON.stringify({
			bahnhofstafelAbfahrtPositionen: [{
				zuglaufId: 'z3', mitteltext: 'RE 1', richtung: 'Hamburg', abgangsDatum: '2026-08-12T15:50:00+02:00',
				echtzeitNotizen: [{ text: 'Der Zug faellt zwischen Hamburg-Altona und Kiel Hbf aus.' }],
			}],
		})
		const rows = await createVendoApi({ transport: canned(body) }).departures('8011160')
		expect(rows[0].cancelled).toBe(true)
	})
})

describe('vendo request contract', () => {
	it('sends the exact media type with NO charset suffix and the protocol headers', async () => {
		const rec = recording(JSON.stringify({ bahnhofstafelAbfahrtPositionen: [] }))
		await createVendoApi({ transport: rec.transport }).departures('8011160')
		const req = rec.last()!
		expect(req.method).toBe('POST')
		expect(req.url).toContain('/mob/bahnhofstafel/abfahrt')
		expect(req.headers['Accept']).toBe('application/x.db.vendo.mob.bahnhofstafeln.v2+json')
		expect(req.headers['Content-Type']).toBe('application/x.db.vendo.mob.bahnhofstafeln.v2+json')
		expect(req.headers['Content-Type']).not.toMatch(/charset/i)
		expect(req.headers['X-App-Version']).toBeTruthy()
		expect(req.headers['X-Correlation-ID']).toMatch(/.+_.+/)
		const sent = JSON.parse(req.body as string)
		expect(sent.ursprungsBahnhofId).toBe('8011160')
		expect(sent.verkehrsmittel).toEqual(['ALL'])
	})

	it('fetches a train run as a GET with the zuglauf media type and no body', async () => {
		const rec = recording(JSON.stringify({ mitteltext: 'ICE 1', halte: [] }))
		await createVendoApi({ transport: rec.transport }).trainRun('2|#ZI#1')
		const req = rec.last()!
		expect(req.method).toBe('GET')
		expect(req.url).toContain('/mob/zuglauf/')
		expect(req.headers['Accept']).toBe('application/x.db.vendo.mob.zuglauf.v2+json')
		expect(req.headers['Content-Type']).toBeUndefined() // GET carries no body, so no Content-Type
		expect(req.body).toBeNull()
	})
})

describe('vendo error paths', () => {
	it('throws BlockedError on a 403 OPS_BLOCKED or any 452 response', async () => {
		const api403 = createVendoApi({ transport: canned('{"code":"OPS_BLOCKED"}', 403) })
		await expect(api403.departures('8011160')).rejects.toThrow(/OPS_BLOCKED/)
		const api452 = createVendoApi({ transport: canned('{"code":"OPS_BLOCKED"}', 452) })
		await expect(api452.departures('8011160')).rejects.toThrow(/OPS_BLOCKED/)
		const apiBare452 = createVendoApi({ transport: canned('<html>Access Denied</html>', 452) })
		await expect(apiBare452.departures('8011160')).rejects.toMatchObject({ name: 'BlockedError' })
	})

	it.each([
		[403, '{"code":"OPS_BLOCKED"}'],
		[452, '{"code":"OPS_BLOCKED"}'],
		[452, ''],
	])('clears a stored %i block once and retries before giving up', async (status, body) => {
		let calls = 0
		const transport: Transport = async () => {
			calls++
			return calls === 1
				? { status, body }
				: { status: 200, body: '{"bahnhofstafelAbfahrtPositionen":[]}' }
		}
		let cleared = 0
		const api = createVendoApi({ transport, onBlocked: async () => { cleared++; return true } })

		await expect(api.departures('8011160')).resolves.toEqual([])
		expect(cleared).toBe(1)
		expect(calls).toBe(2)
	})

	it('throws on a non-200 response', async () => {
		const api = createVendoApi({ transport: canned('server exploded', 500) })
		await expect(api.departures('8011160')).rejects.toThrow(/HTTP 500/)
	})

	it('throws on an unparseable 200 body', async () => {
		const api = createVendoApi({ transport: canned('<html>not json</html>', 200) })
		await expect(api.departures('8011160')).rejects.toThrow(/unparseable/)
	})

	it('retries a 429 and then succeeds', async () => {
		vi.useFakeTimers()
		try {
			let calls = 0
			const transport: Transport = async () => {
				calls++
				return calls < 2
					? { status: 429, body: '{"code":"RETRY"}' }
					: { status: 200, body: JSON.stringify({ bahnhofstafelAbfahrtPositionen: [] }) }
			}
			const promise = createVendoApi({ transport }).departures('8011160')
			await vi.advanceTimersByTimeAsync(2100) // clear the first backoff
			await expect(promise).resolves.toEqual([])
			expect(calls).toBe(2)
		} finally { vi.useRealTimers() }
	})

	it('gives up with RateLimitError when the 429 never clears', async () => {
		vi.useFakeTimers()
		try {
			const transport: Transport = async () => ({ status: 429, body: '{}' })
			const promise = createVendoApi({ transport, retries: 2 }).departures('8011160').catch(e => e)
			await vi.advanceTimersByTimeAsync(2000 + 4000 + 100)
			const err = await promise
			expect((err as Error).name).toBe('RateLimitError')
		} finally { vi.useRealTimers() }
	})
})

describe('vendo fareOffersOf add-on filtering and upgrade gating', () => {
	const offerNode = (
		name: string,
		betrag: number,
		klasse: 'KLASSE_1' | 'KLASSE_2' = 'KLASSE_2',
		konditionen: Array<{ textKurz: string }> = [],
	) => ({
		reisePosition: { name, preis: { betrag, waehrung: 'EUR' }, konditionen },
		teilpreisInformationen: [],
		lupKategorien: { klasse },
	})

	it('filters out non-passenger add-ons and never marks second-class Uebergang tickets as class upgrades', () => {
		const offers = fareOffersOf({
			positions: [
				offerNode('Fahrradkarte', 3.5),
				offerNode('Fahrradtageskarte Nahverkehr', 6.5),
				offerNode('Fahrrad-Einzelfahrt', 4),
				offerNode('Fahrradmitnahme', 5),
				offerNode('Zusatzkarte', 3.8),
				offerNode('Hundekarte', 2.5),
				offerNode('Hundeticket', 2.9),
				offerNode('Einfache Fahrt \u00dcbergang', 14.2, 'KLASSE_2'),
				offerNode('Einzelfahrkarte', 15.8, 'KLASSE_2'),
				offerNode('1.Klasse-\u00dcbergang Nahverkehr', 7.5, 'KLASSE_1', [
					{ textKurz: 'Vorliegen eines 2.Klasse Tickets n\u00f6tig' },
				]),
			],
		})

		expect(offers.map(offer => ({
			name: offer.name,
			firstClass: offer.firstClass,
			price: offer.price,
			requiresSecondClassTicket: offer.requiresSecondClassTicket,
		}))).toEqual([
			{ name: 'Einfache Fahrt \u00dcbergang', firstClass: false, price: 14.2, requiresSecondClassTicket: false },
			{ name: 'Einzelfahrkarte', firstClass: false, price: 15.8, requiresSecondClassTicket: false },
			{ name: '1.Klasse-\u00dcbergang Nahverkehr', firstClass: true, price: 7.5, requiresSecondClassTicket: true },
		])
	})
})
