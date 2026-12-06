import { describe, expect, it } from 'vitest'
import { render } from '@testing-library/react'
import { DTicketPanel, type Async } from '../../src/components/TripPanels.js'
import type { DTicketOffer } from '../../src/lib/dticket.js'
import { dticketTradeoff, type DticketTradeoffInput } from '../../src/lib/dticket-tradeoff.js'
import type { Traveller } from '../../src/lib/types.js'
import { makeConnection, makeLeg } from '../support/factories.js'

const NBSP = '\xa0'

// RE 4 Bamberg -> Nuernberg Hbf, then ICE 1601 on to Muenchen: the design's example.
const feeder = makeLeg({
	line: 'RE 4', product: 'REGIONAL', category: 'RE', number: '4',
	from: 'Bamberg', to: 'Nuernberg Hbf', fromExtId: '8000025', toExtId: '8000284',
	departure: '2026-08-20T10:00:00Z', arrival: '2026-08-20T10:40:00Z',
})
const ice = makeLeg({
	line: 'ICE 1601', product: 'ICE', category: 'ICE', number: '1601',
	from: 'Nuernberg Hbf', to: 'Muenchen Hbf', fromExtId: '8000284', toExtId: '8000261',
	departure: '2026-08-20T10:50:00Z', arrival: '2026-08-20T12:00:00Z',
})
const connection = makeConnection({
	legs: [feeder, ice], changes: 1,
	departure: feeder.departure, arrival: ice.arrival,
})

const holder: Traveller = { type: 'ERWACHSENER', bahncard: null, deutschlandTicket: true }
const nonHolder: Traveller = { type: 'ERWACHSENER', bahncard: null, deutschlandTicket: false }

const input = (over: Partial<DticketTradeoffInput> = {}): DticketTradeoffInput => ({
	connection,
	travellers: [holder],
	remainder: true,
	border: false,
	trainBinding: 'unknown',
	transferHolds: [0.9],
	...over,
})

describe('dticketTradeoff', () => {
	it('names the feeder, the paid train and the miss share in tenths for a holder', () => {
		expect(dticketTradeoff(input())).toEqual({
			feeder: 'RE 4', feederFeminine: false, train: 'ICE 1601', trainBound: true, missedOfTen: 1,
		})
		expect(dticketTradeoff(input({ transferHolds: [0.68] }))?.missedOfTen).toBe(3)
	})

	it('stays silent for a party in which not everyone holds the ticket', () => {
		expect(dticketTradeoff(input({ travellers: [nonHolder] }))).toBeNull()
		expect(dticketTradeoff(input({ travellers: [holder, nonHolder] }))).toBeNull()
		// A dog needs no Deutschlandticket of its own; the party still counts as holders.
		expect(dticketTradeoff(input({
			travellers: [holder, { type: 'HUND', bahncard: null, deutschlandTicket: false }],
		}))).not.toBeNull()
	})

	it('fails closed without a confirmed remainder or across a border', () => {
		expect(dticketTradeoff(input({ remainder: false }))).toBeNull()
		expect(dticketTradeoff(input({ border: true }))).toBeNull()
	})

	it('drops the Zugbindung line for a Flexpreis and keeps the share', () => {
		expect(dticketTradeoff(input({ trainBinding: 'unbound' }))).toMatchObject({
			trainBound: false, missedOfTen: 1,
		})
		// A Flexpreis with no measured share has nothing left to say.
		expect(dticketTradeoff(input({ trainBinding: 'unbound', transferHolds: [null] }))).toBeNull()
	})

	it('omits the share under one in ten or without a measurement, never reading it as all clear', () => {
		for (const transferHolds of [[0.96], [1], [null], [], null]) {
			expect(dticketTradeoff(input({ transferHolds }))).toMatchObject({
				trainBound: true, missedOfTen: null,
			})
		}
	})

	it('needs covered regional trains up to the first paid train', () => {
		// ICE first: nothing was ridden on the Deutschlandticket before it.
		expect(dticketTradeoff(input({ connection: makeConnection({ legs: [ice, feeder] }) }))).toBeNull()
		// A rail-replacement bus is not proven to sit on the ticket here.
		const replacement = { ...feeder, line: 'Bus SEV', product: 'ERSATZVERKEHR' }
		expect(dticketTradeoff(input({ connection: makeConnection({ legs: [replacement, ice] }) }))).toBeNull()
		// A walk between the trains does not shift the measured pair.
		const walk = makeLeg({ line: 'Fussweg', product: 'WALK' })
		expect(dticketTradeoff(input({ connection: makeConnection({ legs: [feeder, walk, ice] }) })))
			.toMatchObject({ feeder: 'RE 4', train: 'ICE 1601', missedOfTen: 1 })
	})

	it('declines S-Bahn and RB feeders with the feminine article', () => {
		const sbahn = { ...feeder, line: 'S 1', product: 'SBAHN', category: 'S' }
		const rb = { ...feeder, line: 'RB 16', category: 'RB' }
		expect(dticketTradeoff(input({ connection: makeConnection({ legs: [sbahn, ice] }) }))?.feederFeminine).toBe(true)
		expect(dticketTradeoff(input({ connection: makeConnection({ legs: [rb, ice] }) }))?.feederFeminine).toBe(true)
	})
})

describe('DTicketPanel trade-off lines', () => {
	const offer: Async<DTicketOffer> = {
		kind: 'ready',
		value: {
			connection, price: 17.39, reference: 28.99, saving: 11.6,
			partial: false, covered: false, purchase: null,
		},
	}
	const panel = (tradeoff: ReturnType<typeof dticketTradeoff>) => render(
		<DTicketPanel offer={offer} covered={{ kind: 'none' }} coveredHref={() => '#'} tradeoff={tradeoff} />,
	).container

	it('renders the approved two lines under the remainder, train names unbroken', () => {
		const view = panel(dticketTradeoff(input()))
		expect(view.querySelector('.dticket-fare .dticket-tradeoff')?.textContent)
			.toBe(`Zugbindung bleibt bei versp\xe4tetem RE${NBSP}4.`)
		expect(view.querySelector('.dticket-fare .dticket-miss')?.textContent)
			.toBe(`1 von 10 Fahrten verpasst den ICE${NBSP}1601.`)
		const plural = panel(dticketTradeoff(input({ transferHolds: [0.7] })))
		expect(plural.querySelector('.dticket-miss')?.textContent)
			.toBe(`3 von 10 Fahrten verpassen den ICE${NBSP}1601.`)
	})

	it('keeps the panel as before when the trade-off does not apply', () => {
		const view = panel(dticketTradeoff(input({ travellers: [nonHolder] })))
		expect(view.querySelector('.dticket-tradeoff')).toBeNull()
		expect(view.querySelector('.dticket-miss')).toBeNull()
		expect(view.textContent).toContain('weniger als regul\xe4r.')
	})
})
