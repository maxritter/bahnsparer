import { describe, expect, it, vi } from 'vitest'
import { act, render } from '@testing-library/react'
import { LegCard } from '../../src/components/TripSummaryLegCard.js'
import type { SummaryLeg } from '../../src/components/TripSummaryShared.js'
import { loadArrivalWindowModel, loadScoreModel } from '../../src/lib/score.js'
import { loadDelayTable } from '../../src/lib/delay-table.js'
import type { SellerQuoteRegistry } from '../../src/lib/seller-registry.js'
import { defaultFareOptions, type Station } from '../../src/lib/types.js'
import { makeConnection, makeLeg } from '../support/factories.js'

// Same delay table and model as the picker's score tests, so the row scores.
vi.mock('../../src/data/delays.json', () => ({
	default: {
		von: '2026-01', bis: '2026-07',
		quelle: 'Deutsche Bahn, Timetables API, via piebro/deutsche-bahn-data',
		lizenz: 'CC BY 4.0', minBeobachtungen: 30, puenktlichUnterMinuten: 6,
		felder: ['ankunftPuenktlich', 'ankunftP90', 'ankunftMedian', 'abfahrtPuenktlich',
			'ausfall', 'beobachtungen'],
		zuege: { '8000261': { ICE1: '1f.o.9.1j.5.5t' } },
		basis: { '8000261': { ICE: '1a.s.b.1e.4.a9' } },
		nahverkehr: { '8000261': '1b.u.9.19.6.j4w' },
	},
}))
vi.mock('../../src/data/score-model.json', () => ({
	default: {
		von: '2026-01', bis: '2026-05', zurueckgehalten: ['2026-06', '2026-07'],
		mindestUmstiegMinuten: 5,
		umstieg: {
			merkmale: ['feederArrivalPunctual', 'feederArrivalP90', 'feederCancelled',
				'connectorDeparturePunctual', 'connectorCancelled',
				'plannedGap', 'slackAgainstFeederP90', 'logSlack', 'hourOfDay', 'isWeekend'],
			gewichte: [0, 0, 0, 0, 0, 0, 0.1, 0, 0, 0], achsenabschnitt: 0,
		},
		ankunft: {
			merkmale: ['arrivalPunctual', 'arrivalP90', 'cancelled', 'hourOfDay', 'isWeekend'],
			gewichte: [0.04, 0, 0, 0, 0], achsenabschnitt: -1,
		},
		kalibrierungsfehler: 1.97, spreizung: 59.4,
	},
}))

const station = (name: string, extId: string): Station => ({ id: `A=1@O=${name}@`, extId, name })

const sellers: SellerQuoteRegistry = {
	providers: [],
	aliases: () => [],
	rates: {
		rates: async () => ({
			kind: 'failure' as const,
			failure: { code: 'network' as const, retryable: true },
		}),
		toApproximateEur: async () => null,
		savingAgainstEuro: async () => null,
	},
	checkout: { open: async () => undefined },
}

const card = (leg: SummaryLeg) => (
	<LegCard
		leg={leg}
		roundTrip={false}
		operators={[]}
		hiddenOperators={[]}
		options={defaultFareOptions()}
		ownsDeutschlandTicket={false}
		sellerRegistry={sellers}
		searchFirstClass={false}
		onEdit={vi.fn()}
	/>
)

const shown = () => document.body.textContent ?? ''

/*
 * The card, not the DB row, reads the score source (as in v1.28.5): the row
 * unmounts while the leg shows an operator trip, and a row that reloaded the
 * source on its return would read "nicht bewertbar" until the next tick.
 */
describe('the leg card score across an operator switch', () => {
	it('keeps the loaded reliability score on the first render after an operator trip', async () => {
		const dbLeg: SummaryLeg = {
			key: 'outbound',
			origin: station('A', '8000001'),
			destination: station('M\u00fcnchen Hbf', '8000261'),
			isoDay: '2026-08-20',
			connection: makeConnection({
				legs: [makeLeg({
					from: 'A', to: 'M\u00fcnchen Hbf', toExtId: '8000261',
					departure: '2026-08-20T06:00:00Z', arrival: '2026-08-20T10:00:00Z',
				})],
			}),
			dayPrice: 40,
		}
		const operatorLeg: SummaryLeg = {
			...dbLeg,
			operatorTrip: {
				id: 'trip-1',
				providerId: 'stub',
				operator: 'FlixTrain',
				departure: '2026-08-20T08:00:00+02:00',
				arrival: '2026-08-20T13:00:00+02:00',
				durationMs: 5 * 3600_000,
				price: 22.98,
				changes: 0,
				departureStation: 'A',
				arrivalStation: 'M\u00fcnchen Hbf',
				departureStopId: 'a',
				arrivalStopId: 'muenchen-hbf',
			},
		}
		const { rerender } = render(card(dbLeg))
		await act(async () => {
			await Promise.all([loadDelayTable(), loadScoreModel(), loadArrivalWindowModel().catch(() => null)])
		})
		expect(shown()).toMatch(/\d+\s*% zuverl\u00e4ssig/)

		rerender(card(operatorLeg))
		expect(shown()).not.toMatch(/zuverl\u00e4ssig/i)

		// No act/await here: the first render after the switch back must already score.
		rerender(card(dbLeg))
		expect(shown()).not.toMatch(/nicht bewertbar/)
		expect(shown()).toMatch(/\d+\s*% zuverl\u00e4ssig/)
	})
})
