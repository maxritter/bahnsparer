import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { OperatorJourneyPanel } from '../../src/components/TripSummaryOperatorJourney.js'
import type { CompletedOperatorJourney } from '../../src/lib/completed-operator-journey.js'
import { defaultFareOptions, type Station } from '../../src/lib/types.js'

const station = (name: string, extId: string): Station => ({ id: `lid-${extId}`, extId, name, products: ['REGIONAL'] })

const BERLIN = station('Berlin Hbf', '8011160')
const KOELN = station('Koeln Hbf', '8000207')

const journey = (id: string, total: number): CompletedOperatorJourney => ({
	id,
	operatorTrip: {
		id: `flix-${id}`,
		providerId: 'flix',
		operator: 'FlixTrain',
		departure: '2026-08-20T08:00:00.000Z',
		arrival: '2026-08-20T12:00:00.000Z',
		durationMs: 4 * 3600_000,
		price: total,
		changes: 0,
		departureStation: 'Berlin Hbf',
		arrivalStation: 'Koeln Hbf',
		departureStopId: 'flix-berlin',
		arrivalStopId: 'flix-koeln',
	},
	origin: BERLIN,
	destination: KOELN,
	departureEndpoint: { kind: 'exact', stop: { providerId: 'flix', stopId: 'flix-berlin', name: 'Berlin Hbf' }, station: BERLIN },
	arrivalEndpoint: { kind: 'exact', stop: { providerId: 'flix', stopId: 'flix-koeln', name: 'Koeln Hbf' }, station: KOELN },
	access: null,
	egress: null,
	departure: '2026-08-20T08:00:00.000Z',
	arrival: '2026-08-20T12:00:00.000Z',
	durationMs: 4 * 3600_000,
	changes: 0,
	fare: { kind: 'complete', operatorPrice: total, connectorPrice: 0, total },
})

const headings = (journeys: CompletedOperatorJourney[]): string[] => {
	const html = renderToStaticMarkup(
		<OperatorJourneyPanel
			state={{ kind: 'ready', value: journeys }}
			selectedId={null}
			operatorBookHref={null}
			options={defaultFareOptions()}
			ownsDeutschlandTicket={false}
			onSelect={() => undefined}
			onRetry={() => undefined}
		/>,
	)
	return [...html.matchAll(/<h6>([^<]*)<\/h6>/g)].map(match => match[1])
}

describe('operator journey panel titles', () => {
	// The titles used to be plain strings spelled with HTML entities, which React
	// prints literally: German travellers read "G&uuml;nstigste Gesamtreise".
	it('names the only complete journey with real umlauts', () => {
		expect(headings([journey('a', 30)])).toEqual(['G\u00fcnstigste und schnellste Gesamtreise'])
	})

	it('names the cheapest and the fastest journey with real umlauts', () => {
		expect(headings([journey('a', 30), journey('b', 40)])).toEqual([
			'G\u00fcnstigste Gesamtreise',
			'Schnellste Gesamtreise',
		])
	})
})
