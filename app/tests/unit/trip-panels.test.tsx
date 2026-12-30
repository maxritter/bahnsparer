import { render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { FareLadder, OperatorPanel, SplitPanel } from '../../src/components/TripPanels.js'
import { emptyOperatorDay } from '../../src/lib/operator-compare.js'
import { defaultFareOptions, type FareOffer } from '../../src/lib/types.js'
import { makeFareOffer } from '../support/factories.js'

const fareOffer = (over: Partial<FareOffer>): FareOffer => makeFareOffer({
	name: 'Super Sparpreis',
	price: 75.99,
	...over,
})

describe('FareLadder', () => {
	it('keeps the other-class comparison for the card holder after the discount is recognized', () => {
		render(<FareLadder state={{ kind: 'ready', value: [
			fareOffer({ price: 50.24, bahncardSaving: 16.75, bahncardRequirement: 'BahnCard 25' }),
			fareOffer({ price: 98.99, firstClass: true }),
		] }} hasBahnCard firstClass={false} />)
		expect(screen.getByText(/1\. Klasse ab/).textContent).toContain('98,99 \u20ac')
		expect(screen.getByText(/1\. Klasse ab/).textContent).toContain('+48,75 \u20ac')
	})

	it('labels the two discounted tariffs without labelling or reordering the regular alternatives', () => {
		const { container } = render(<FareLadder state={{ kind: 'ready', value: [
			fareOffer({ price: 19.99 }),
			fareOffer({ name: 'Sparpreis', price: 24.99 }),
			fareOffer({ price: 14.99, bahncardSaving: 5, bahncardRequirement: 'BahnCard 25' }),
			fareOffer({ name: 'Sparpreis', price: 18.74, bahncardSaving: 6.25, bahncardRequirement: 'BahnCard 25' }),
		] }} hasBahnCard firstClass={false} />)
		const rows = [...container.querySelectorAll('.ladder li')]
		expect(rows.map(row => row.querySelector('.ladder-price')?.textContent?.trim())).toEqual([
			'14,99 \u20ac', '18,74 \u20ac', '19,99 \u20ac', '24,99 \u20ac',
		])
		expect(rows.map(row => row.querySelector('.ladder-requirement')?.textContent ?? null)).toEqual([
			'mit BahnCard 25', 'mit BahnCard 25', null, null,
		])
	})

	const offers = [
		fareOffer({}),
		fareOffer({ price: 56.99, bahncardSaving: 19 }),
		fareOffer({ name: 'Probe BahnCard 25', price: 19.9, isBahnCardOffer: true }),
	]

	it('incorporates an active verified campaign into the break-even recommendation', () => {
		render(<FareLadder
			state={{ kind: 'ready', value: offers }}
			hasBahnCard={false}
			firstClass={false}
			now={new Date('2026-09-10T10:00:00+02:00')}
		/>)

		expect(screen.getByText(/29,99 \u20ac f\u00fcr 12 Monate/).textContent)
			.toContain('Start bis 30.09.2026')
		expect(screen.getByText(/Bei 19,00 \u20ac weniger pro Fahrt/).textContent)
			.toContain('ab Fahrt 2')
		expect(screen.getByText(/4 Wochen K\u00fcndigungsfrist/).textContent)
			.toContain('bestehende Karte nicht anrechenbar')
		expect(screen.getByRole('link', { name: 'DB-Details' }).getAttribute('href'))
			.toBe('https://www.bahn.de/angebot/bahncard/bahncard25/bahncard25aktion')
	})

	it('falls back to DBs live card offer after the campaign ends', () => {
		render(<FareLadder
			state={{ kind: 'ready', value: offers }}
			hasBahnCard={false}
			firstClass={false}
			now={new Date('2026-10-01T00:00:00+02:00')}
		/>)

		expect(screen.getByText(/Mit Probe BahnCard 25/).textContent).toContain('19,90 \u20ac')
		expect(screen.queryByText(/DB-Details/)).toBeNull()
	})

	it('surfaces included seat, mandatory reservation and sold-out reservation flags cleanly', () => {
		render(<FareLadder
			state={{
				kind: 'ready',
				value: [
					fareOffer({ name: 'Flexpreis', price: 180, firstClass: true, reservationIncluded: true }),
					fareOffer({ name: 'Sparpreis', price: 79.99, reservationRequired: true }),
					fareOffer({ name: 'Super Sparpreis', price: 59.99, reservationSoldOut: true }),
				],
			}}
			hasBahnCard={false}
			firstClass={false}
		/>)

		expect(screen.getByText('Sitzplatz inkl.')).toBeTruthy()
		expect(screen.getByText('Reservierungspflicht')).toBeTruthy()
		expect(screen.getByText(/Ausreserviert/)).toBeTruthy()
	})
})

describe('SplitPanel', () => {
	it('shows total, regular fare, actual share, covered travellers and separate rights', () => {
		const { container } = render(<SplitPanel
			state={{
				kind: 'ready',
				value: {
					originalPrice: 80,
					candidatesChecked: 1,
					stopsTotal: 1,
					options: [{
						vias: ['Halle'],
						total: 50,
						saving: 30,
						allTransfers: true,
						segments: [{
							from: 'Berlin Hbf', to: 'Halle', fromId: 'berlin', toId: 'halle',
							departure: '2026-08-22T08:00:00+02:00',
							arrival: '2026-08-22T09:00:00+02:00',
							regularPrice: 20, price: 10, deutschlandTicketCoveredTravellers: 1,
						}, {
							from: 'Halle', to: 'Muenchen Hbf', fromId: 'halle', toId: 'muenchen',
							departure: '2026-08-22T09:05:00+02:00',
							arrival: '2026-08-22T12:00:00+02:00',
							regularPrice: 40, price: 40, deutschlandTicketCoveredTravellers: 0,
						}],
					}],
				},
			}}
			options={defaultFareOptions()}
			ownsDeutschlandTicket
		/>)

		expect(screen.getByText(/50,00.*Halle/)).toBeTruthy()
		expect(container.querySelector('.split-head')?.textContent).not.toContain('spart')
		expect(container.textContent).not.toContain('Alle 1 Halte')
		expect(container.querySelector('.split-segment-facts')?.textContent).toContain('regul\u00e4r 20,00 \u20ac')
		expect(container.querySelector('.split-purchase')?.textContent).toContain('Eigenanteil10,00 \u20ac')
		expect(screen.getByText(/1 Person mit D-Ticket/)).toBeTruthy()
		expect(screen.getAllByRole('link', { name: /Bei DB buchen: Ticket \d/ })).toHaveLength(2)
		expect(container.querySelectorAll('.split .book')).toHaveLength(0)
		expect(container.textContent).toContain('Getrennt buchen')
		expect(screen.getByText(/Fahrgastrechte pro Ticket/)).toBeTruthy()
	})
})

describe('OperatorPanel', () => {
	it('keeps an imprecise handoff and a skipped provider explicit', () => {
		render(<OperatorPanel
			state={{
				kind: 'ready',
				value: {
					kind: 'cheaper',
					operator: {
						...emptyOperatorDay(), price: 20,
						departure: '2026-08-22T08:00:00+02:00',
						arrival: '2026-08-22T12:00:00+02:00',
						durationMs: 4 * 3600_000, changes: 0,
						operators: ['Leo Express'], departureStation: 'Frankfurt (Main) Sued',
					},
					operatorPrice: 20, dbPrice: 35, saving: 15, caveats: [],
				},
			}}
			bookHref={() => 'https://example.invalid/book'}
			bookingHint="Waehle dort Frankfurt, den Reisetag und die Abfahrt 08:00."
			omitted={['FlixTrain ausgelassen: Diese Reisegruppe kann dort nicht vollstaendig bepreist werden.']}
		/>)

		expect(screen.getByText(/Leo Express/)).toBeTruthy()
		expect(screen.getByText(/Waehle dort Frankfurt/)).toBeTruthy()
		expect(screen.getByText(/FlixTrain ausgelassen/)).toBeTruthy()
		expect(screen.getByRole('link', { name: /beim Anbieter buchen/ }).getAttribute('href'))
			.toBe('https://example.invalid/book')
	})

	it('shows Sitzplatz inkl. when the operator fare includes a seat reservation', () => {
		render(<OperatorPanel
			state={{
				kind: 'ready',
				value: {
					kind: 'cheaper',
					operator: {
						...emptyOperatorDay(), price: 16.38,
						departure: '2027-01-14T08:00:00+01:00',
						arrival: '2027-01-14T12:30:00+01:00',
						durationMs: 4.5 * 3600_000, changes: 0,
						operators: ['FlixTrain'], departureStation: 'Berlin Hbf',
						seatIncluded: true,
					},
					operatorPrice: 16.38, dbPrice: 49.99, saving: 33.61, caveats: [],
				},
			}}
			bookHref={() => 'https://example.invalid/flix'}
		/>)

		expect(screen.getByText(/Sitzplatz inkl\./)).toBeTruthy()
	})
})
