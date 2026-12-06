import { createContext, runInContext } from 'node:vm'
import { describe, expect, it } from 'vitest'
import {
	createMavReservationBookingResolver, createMavReservationCheckoutFlow,
	createMavReservationCheckoutStore,
} from '../../src/lib/mav-reservation-checkout.js'
import {
	parseAutomatedSellerCheckoutLink, type AutomatedSellerCheckoutState,
} from '../../src/lib/seller-checkout-link.js'
import type { MavReservationBookingContext } from '../../src/lib/mav-reservation-provider.js'

const MAV_OFFERS = 'https://jegy.mav.hu/jegy/ajanlatok?step=5'
const MAV_LOGIN = 'https://jegy.mav.hu/bejelentkezes?ticketPurchaseInProgress=true&redirect=' +
	encodeURIComponent('/jegy/ajanlatok?step=5')

const context = (): MavReservationBookingContext => ({
	sessionId: '7ced8f41-e278-44d6-a209-7f0626d46f69',
	request: {
		train: {
			line: 'RJX 60', product: 'EC_IC', category: 'RJX', number: '60', from: 'Budapest-Keleti', to: 'Wien Hbf',
			fromExtId: '5500003', toExtId: '8103000', fromUic: null, toUic: null,
			departure: '2026-09-07T07:30:00+02:00', arrival: '2026-09-07T10:20:00+02:00',
			fromPlatform: null, toPlatform: null, fromPlatformActual: null, toPlatformActual: null,
			departureRealtime: null, arrivalRealtime: null, samePlatformAfter: false,
			direction: null, amenities: [], occupancy: null, cancelled: false,
		},
		firstClass: false, seats: 1,
	},
	origin: { code: '005510017', name: 'Budapest-Keleti' },
	destination: { code: '008101003', name: 'Wien Hbf' },
	departure: '2026-09-07T07:30:00+02:00', arrival: '2026-09-07T10:20:00+02:00',
	trainId: 'rjx-60-live', offerIdentity: 'offer', serializedOfferData: 'serialized',
	fareId: 'ULO_2EUR_IK_2026', fareName: 'HELYJEGY / RESERVATION',
	bookingFareName: 'Seat reservation', checkoutHuf: 740, nativeEur: 2,
	rawRoute: { offerIdentity: 'offer' },
})

interface PostedMessage {
	detail: { kind: string, message?: string }
}

const preparedScript = async (url: string): Promise<{ script: string, state: AutomatedSellerCheckoutState }> => {
	const store = createMavReservationCheckoutStore({
		randomBytes: () => new Uint8Array(32).fill(7),
	})
	const booking = await createMavReservationBookingResolver(store)(context())
	const state = parseAutomatedSellerCheckoutLink(booking?.url ?? '')
	if (!state) {
		throw new Error('state missing')
	}
	return { script: createMavReservationCheckoutFlow(store).scriptFor(url, state) ?? '', state }
}

interface FakeButton {
	label: string
	clicks: number
}

const button = (label: string): FakeButton => ({ label, clicks: 0 })

interface StageRun {
	posted: PostedMessage[]
	stored: string[]
}

/** Runs one stage script against a page with visible text bodyText and aria-label buttons. */
const runStageWithButtons = (
	script: string,
	state: AutomatedSellerCheckoutState,
	stage: 'seeded' | 'fare-selected',
	bodyText: string,
	buttons: FakeButton[] = [],
): StageRun => {
	const posted: PostedMessage[] = []
	const stored: string[] = []
	const proof = JSON.stringify({ token: state.handoffToken, fareId: 'ULO_2EUR_IK_2026', checkoutHuf: 740, stage })
	const page = createContext({
		Date: { now: () => 0 },
		setTimeout: () => 0,
		sessionStorage: {
			getItem: () => proof,
			setItem: (_key: string, value: string) => {
				stored.push(value)
			},
		},
		document: {
			body: { innerText: bodyText },
			querySelectorAll: (selector: string) => {
				if (selector === 'input[type="email"]') {
					return [{}]
				}
				if (selector === 'button[aria-label]') {
					return buttons.map(item => ({
						getAttribute: () => item.label,
						click: () => {
							item.clicks += 1
						},
					}))
				}
				return []
			},
		},
		mobileApp: {
			postMessage: (message: PostedMessage) => {
				posted.push(message)
			},
		},
	})
	page.window = page
	runInContext(script, page)
	return { posted, stored }
}

/** Runs one stage script against a page whose visible text is bodyText and returns what it posted. */
const runStage = (
	script: string,
	state: AutomatedSellerCheckoutState,
	stage: 'seeded' | 'fare-selected',
	bodyText: string,
): PostedMessage[] => runStageWithButtons(script, state, stage, bodyText).posted

describe('MAV reservation page text matching', () => {
	it.each([
		['offers', MAV_OFFERS],
		['login', MAV_LOGIN],
	])('emits a parseable script with a real whitespace class on the %s page', async (_stage, url) => {
		const { script } = await preparedScript(url)
		expect(() => new Function(script)).not.toThrow()
		expect(script).toContain(String.raw`const normalized=value=>String(value||'').replace(/\s+/g,' ').trim().toLowerCase();`)
	})

	it('clicks only the second class offer button whose label has irregular whitespace', async () => {
		const { script, state } = await preparedScript(MAV_OFFERS)
		const target = button('Select  the\n offer having   second\tclass,\n price 2 EUR  (740 HUF)')
		const others = [
			button('Select the offer having first class, price 2 EUR (740 HUF)'),
			button('Select the offer having second class, price 3 EUR (1110 HUF)'),
			button('Close'),
		]
		const { posted, stored } = runStageWithButtons(script, state, 'seeded', 'Select the\n  offers\n for your trip', [
			others[0] as FakeButton, target, others[1] as FakeButton, others[2] as FakeButton,
		])
		expect(target.clicks).toBe(1)
		expect(others.map(item => item.clicks)).toEqual([0, 0, 0])
		expect(posted).toEqual([])
		expect(stored).toHaveLength(1)
		expect(JSON.parse(stored[0] ?? '{}')).toMatchObject({ stage: 'fare-selected' })
	})

	it('clicks nothing when two buttons carry the same offer label', async () => {
		const { script, state } = await preparedScript(MAV_OFFERS)
		const label = 'Select the offer having second class, price 2 EUR (740 HUF)'
		const buttons = [button(label), button(label.replace(' the ', ' \n the '))]
		const { posted, stored } = runStageWithButtons(script, state, 'seeded', 'Offers', buttons)
		expect(buttons.map(item => item.clicks)).toEqual([0, 0])
		expect(posted).toEqual([])
		expect(stored).toEqual([])
	})

	it('recognises the guest login across line breaks and words containing s', async () => {
		const { script, state } = await preparedScript(MAV_LOGIN)
		const posted = runStage(script, state, 'fare-selected', 'Log\n in\n\nContinue \t without   signing in')
		expect(posted.map(message => message.detail.kind)).toEqual(['bahnsparer-seller-ready'])
	})

	it('recognises expired offers across line breaks and words containing s', async () => {
		const { script, state } = await preparedScript(MAV_OFFERS)
		const posted = runStage(script, state, 'seeded', 'An error\noccurred  while loading\tthe offers')
		expect(posted).toEqual([{ detail: { kind: 'bahnsparer-seller-error', providerId: 'mav-reservation',
			message: 'Der MAV-Preis ist abgelaufen' } }])
	})
})
