import { cleanup, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { page } from 'vitest/browser'
import { afterEach, expect, it, vi } from 'vitest'
import { SplitPanel } from '../../src/components/TripPanels.js'
import { TripSummary } from '../../src/components/TripSummary.js'
import type { DbApi } from '../../src/lib/db-api.js'
import type { SplitOption } from '../../src/lib/split-ticket.js'
import type { SplitSellerOffer } from '../../src/lib/split-seller.js'
import type { ReservationProviderRegistry } from '../../src/lib/reservation-provider-registry.js'
import { defaultFareOptions, type Connection, type Leg } from '../../src/lib/types.js'
import '../../src/styles.css'
import { makeDbApi, makeLeg, makeSellerQuoteRequest, makeVendoApi, required } from '../support/factories.js'

afterEach(() => {
	cleanup()
	document.documentElement.style.fontSize = ''
	document.documentElement.removeAttribute('data-theme')
})

const variants = [
	{ width: 390, theme: 'light', fontSize: '16px' },
	{ width: 390, theme: 'dark', fontSize: '16px' },
	{ width: 320, theme: 'light', fontSize: '32px' },
	{ width: 834, theme: 'light', fontSize: '16px' },
]

it.each(variants)('renders compact exact seller split at $width/$theme/$fontSize', async ({ width, theme, fontSize }) => {
	await page.viewport(width, 1100)
	document.documentElement.dataset.theme = theme
	document.documentElement.style.fontSize = fontSize
	const origin = { identifiers: ['8011160'], displayName: 'Berlin Hbf' }
	const destination = { identifiers: ['breclav'], displayName: 'B\u0159eclav' }
	const request = makeSellerQuoteRequest({
		origin, destination, isoDay: '2026-09-17',
		itinerary: { legs: [{
			mode: 'rail', origin, destination,
			departure: '2026-09-17T11:28:00+02:00', arrival: '2026-09-17T18:47:00+02:00',
			trainCategory: 'EC', trainNumber: '173',
		}] },
	})
	const quote: SplitSellerOffer['quote'] = {
		id: 'cd-1', providerId: 'cd', seller: { id: 'cd', name: '\u010cD' }, operators: [],
		fareName: 'Vnitrost\u00e1tn\u00ed', total: { amount: 1722, currency: 'CZK' },
		quotedFor: { origin, destination, isoDay: request.isoDay, travelClass: request.travelClass },
		itinerary: request.itinerary,
		completeness: { partyTotal: 'complete', itinerary: 'complete', requiredFees: 'included', requiredAddOns: 'none' },
		booking: { href: 'bahnsparer-seller://open?state=first', precision: 'fare' },
		terms: {
			trainBinding: 'bound', validity: { kind: 'itinerary' }, refund: 'not-permitted', exchange: 'not-permitted',
			seatReservation: 'not-included', localTransit: 'not-included',
		},
		discounts: { bahnCard: 'not-applicable', deutschlandTicket: 'not-applicable' },
	}
	const seller: SplitSellerOffer = { price: 71.75, approximate: true, request, quote }
	const option: SplitOption = {
		vias: ['B\u0159eclav'], total: 84.05, saving: 35.94, allTransfers: true,
		segments: [{
			from: 'Berlin Hbf', to: 'B\u0159eclav', fromId: 'berlin', toId: 'breclav',
			departure: '2026-09-17T11:28:00+02:00', arrival: '2026-09-17T18:47:00+02:00',
			regularPrice: 71.75, price: 71.75, deutschlandTicketCoveredTravellers: 0, seller,
		}, {
			from: 'B\u0159eclav', to: 'Wien Hbf', fromId: 'breclav', toId: 'wien',
			departure: '2026-09-17T18:55:00+02:00', arrival: '2026-09-17T19:49:00+02:00',
			regularPrice: 12.30, price: 12.30, deutschlandTicketCoveredTravellers: 0,
		}],
	}
	const open = vi.fn(async () => undefined)
	const refresh = vi.fn(async () => 'bahnsparer-seller://open?state=refreshed')
	render(<div className="check-panel"><SplitPanel
		state={{ kind: 'ready', value: { options: [option], originalPrice: 119.99, candidatesChecked: 1, stopsTotal: 1 } }}
		options={defaultFareOptions()} ownsDeutschlandTicket={false} checkout={{ open }} refreshSeller={refresh}
	/></div>)
	expect(screen.getByText(/ca\. 84,05/)).toBeTruthy()
	expect(screen.getByText(/1722,00 CZK/)).toBeTruthy()
	expect(screen.getByText(/kein Storno/)).toBeTruthy()
	const links = screen.getAllByRole('link')
	expect(links).toHaveLength(1)
	expect(links[0].textContent).toContain('Bei DB buchen')
	expect(links[0].getAttribute('aria-label')).toContain('Ticket 2')
	await userEvent.click(screen.getByRole('button', { name: /Bei \u010cD buchen: Ticket 1/ }))
	await waitFor(() => expect(open).toHaveBeenCalledWith('bahnsparer-seller://open?state=refreshed'))
	expect(refresh).toHaveBeenCalledWith(seller)
	for (const action of document.querySelectorAll<HTMLElement>('.split-book')) {
		const bounds = action.getBoundingClientRect()
		expect(bounds.left).toBeGreaterThanOrEqual(0)
		expect(bounds.right).toBeLessThanOrEqual(width)
		const purchase = required(action.closest('.split-purchase'), 'split purchase')
		const price = required(purchase.querySelector('.split-purchase-price'), 'split price').getBoundingClientRect()
		expect(bounds.top - price.bottom).toBeLessThanOrEqual(12)
	}
	await document.fonts.ready
	await page.screenshot({ path: `../../tmp/feedback/2026-09-10/split-${width}-${theme}-${fontSize}.png` })
})

it.each(variants)('re-quotes every mixed seat with its own provider at $width/$theme/$fontSize', async ({ width, theme, fontSize }) => {
	await page.viewport(width, 1200)
	document.documentElement.dataset.theme = theme
	document.documentElement.style.fontSize = fontSize
	const legs = [0, 1, 2].map((index): Leg => makeLeg({
		line: `ICE ${index + 1}`, category: 'ICE', number: String(index + 1), product: 'ICE',
		from: `Station ${index}`, to: `Station ${index + 1}`, fromExtId: `800000${index}`, toExtId: `800000${index + 1}`,
		departure: `2026-09-17T${String(8 + index).padStart(2, '0')}:00:00+02:00`,
		arrival: `2026-09-17T${String(8 + index).padStart(2, '0')}:45:00+02:00`,
	}))
	const connection: Connection = {
		departure: legs[0].departure, arrival: legs[2].arrival, durationMs: 165 * 60_000, price: 119.99, changes: 2,
		legs, stopovers: [], occupancy: null, departureRealtime: null, arrivalRealtime: null,
		disruption: null, notices: [], hasPartialPrice: false, cancelled: false, runsOn: null,
	}
	const open = vi.fn(async () => undefined)
	const names = ['\u010cD', 'M\u00c1V', '\u00d6BB']
	const providers = ['cd', 'mav-reservation', 'oebb-reservation'].map((id, index) => ({
		id, name: names[index], experimental: false,
		supports: (request: { train: Leg }) => request.train.number === String(index + 1),
		quote: vi.fn(async () => ({
			kind: 'available' as const, price: { amount: index === 0 ? 24 : index + 1, currency: index === 0 ? 'CZK' : 'EUR' },
			booking: { url: `bahnsparer-seller://open?state=${id}`, precision: 'fare' as const, automation: 'same-origin-webview' as const },
		})),
	}))
	const registry: ReservationProviderRegistry = {
		providers: [...providers, {
			id: 'alternative', name: 'Alternative', experimental: false, supports: () => true,
			quote: async request => ({ kind: 'available', price: { amount: 3, currency: 'EUR' },
				booking: { url: `https://www.oebb.at/exact-${request.train.number}`, precision: 'fare', automation: 'direct-link' } }),
		}], checkout: { open }, currencyConverter: {
			toEuro: async money => ({ amount: money.amount / (money.currency === 'CZK' ? 24 : 1), rate: money.currency === 'CZK'
				? { currency: 'CZK', unitsPerEuro: 24, observedOn: '2026-09-17' } : null }),
		},
	}
	render(<div className="page"><main><TripSummary legs={[{
		key: 'outbound', origin: { id: 'a', extId: '8000000', name: 'Station 0' },
		destination: { id: 'b', extId: '8000003', name: 'Station 3' }, isoDay: '2026-09-17', connection, dayPrice: 119.99,
	}]} api={makeDbApi({
			reservationPrice: vi.fn<NonNullable<DbApi['reservationPrice']>>(async () => 10.5),
			fareLadder: vi.fn<DbApi['fareLadder']>(async () => []),
		})}
		vendoApi={makeVendoApi()} hiddenOperators={[]}
		operators={[]} reservationRegistry={registry} options={defaultFareOptions()} ownsDeutschlandTicket={false} nights={null} onEdit={() => undefined}
	/></main></div>)
	await screen.findByRole('button', { name: /Bei \u010cD reservieren.*ICE 1/ })
	expect(document.querySelector('.check-line.is-hit .check-note')?.textContent).toContain('\u010cD + M\u00c1V + \u00d6BB')
	expect(document.querySelector('.check-line.is-hit .check-note')?.textContent).toContain('ca. 6,00')
	for (let index = 0; index < providers.length; index++) {
		await userEvent.click(screen.getByRole('button', { name: new RegExp(`Bei ${names[index]} reservieren.*ICE ${index + 1}`) }))
		await waitFor(() => expect(open).toHaveBeenCalledWith(`bahnsparer-seller://open?state=${providers[index].id}`))
		expect(providers[index].quote).toHaveBeenCalledTimes(2)
	}
	const disclosure = required(screen.getByText('Weitere Reservierungsangebote (1)').closest('details'), 'disclosure')
	expect(disclosure.open).toBe(false)
	await userEvent.click(screen.getByText('Weitere Reservierungsangebote (1)'))
	const alternatives = screen.getAllByRole('link', { name: /Bei Alternative reservieren/ })
	expect(alternatives).toHaveLength(3)
	for (let index = 0; index < alternatives.length; index++) {
		expect(alternatives[index].getAttribute('href')).toBe(`https://www.oebb.at/exact-${index + 1}`)
		expect(alternatives[index].textContent).toContain(`ICE ${index + 1} (${index + 1}/3)`)
		const bounds = alternatives[index].getBoundingClientRect()
		expect(bounds.left).toBeGreaterThanOrEqual(0)
		expect(bounds.right).toBeLessThanOrEqual(width)
	}
	const lastAlternative = required(alternatives.at(-1), 'last alternative')
	lastAlternative.scrollIntoView({ block: 'start' })
	window.scrollBy(0, -16)
	await new Promise(requestAnimationFrame)
	const finalAction = lastAlternative.getBoundingClientRect()
	const pay = required(document.querySelector('.trip-pay'), 'trip pay').getBoundingClientRect()
	expect(finalAction.top).toBeGreaterThanOrEqual(0)
	expect(finalAction.bottom).toBeLessThanOrEqual(pay.top - 16)
	await document.fonts.ready
	await page.screenshot({ path: `../../tmp/feedback/2026-09-10/seats-${width}-${theme}-${fontSize}.png` })
})
