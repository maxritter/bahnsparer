import { describe, expect, it, vi } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { TripSummary, type SummaryLeg } from '../../src/components/TripSummary.js'
import type { RunStop, TrainRun } from '../../src/lib/db-vendo.js'
import { AppLanguageProvider } from '../../src/lib/i18n.js'
import {
	makeConnection, makeDbApi, makeFareOptions, makeLeg, makeStation, makeVendoApi,
} from '../support/factories.js'

const FRANKFURT = makeStation({
	id: 'A=1@O=Frankfurt(Main)Hbf@L=8000105@',
	extId: '8000105',
	name: 'Frankfurt(Main)Hbf',
})
const MUENCHEN = makeStation({
	id: 'A=1@O=M\u00fcnchen Hbf@L=8000261@',
	extId: '8000261',
	name: 'M\u00fcnchen Hbf',
})
const SALZBURG = {
	id: 'A=1@O=Salzburg Hbf@X=13045820@Y=47813048@U=80@L=8100002@',
	extId: '8100002',
	name: 'Salzburg Hbf',
}

const ice117JourneyId = '2|#VN#1#ST#1798478651#DA#140127#1S#8000105#1T#811#LS#8100173#LT#1801#CA#ICE#ZE#117#'

const stop = (over: Partial<RunStop>): RunStop => ({
	name: 'Stop',
	evaNr: null,
	locationId: null,
	mainMastEvaNr: null,
	arrival: null,
	arrivalActual: null,
	departure: null,
	departureActual: null,
	platform: null,
	platformActual: null,
	cancelled: false,
	additional: false,
	occupancy: null,
	delayMinutes: null,
	lat: null,
	lon: null,
	...over,
})

const salzburgRun: TrainRun = {
	line: 'ICE 117',
	number: '117',
	category: 'ICE',
	destination: 'Graz Hbf',
	stops: [
		stop({ name: 'Frankfurt(Main)Hbf', evaNr: '8000105' }),
		stop({ name: 'M\u00fcnchen Hbf', evaNr: '8000261' }),
		stop({ name: 'Salzburg Hbf', evaNr: '8100002', locationId: SALZBURG.id }),
	],
	notices: [],
	polyline: [],
}

const bookedConnection = makeConnection({
	departure: '2027-01-14T08:11:00',
	arrival: '2027-01-14T12:10:00',
	price: 69.99,
	legs: [makeLeg({
		line: 'ICE 117',
		product: 'ICE',
		category: 'ICE',
		number: '117',
		from: 'Frankfurt(Main)Hbf',
		to: 'M\u00fcnchen Hbf',
		fromExtId: '8000105',
		toExtId: '8000261',
		departure: '2027-01-14T08:11:00',
		arrival: '2027-01-14T12:10:00',
		direction: 'Graz Hbf',
		journeyId: ice117JourneyId,
	})],
})

const beyondConnection = (price: number) => makeConnection({
	departure: '2027-01-14T08:11:00',
	arrival: '2027-01-14T13:59:00',
	price,
	firstClass: false,
	legs: [makeLeg({
		line: 'ICE 117',
		product: 'ICE',
		category: 'ICE',
		number: '117',
		from: 'Frankfurt(Main)Hbf',
		to: 'Salzburg Hbf',
		fromExtId: '8000105',
		toExtId: '8100002',
		departure: '2027-01-14T08:11:00',
		arrival: '2027-01-14T13:59:00',
		direction: 'Graz Hbf',
	})],
	stopovers: [
		{ id: MUENCHEN.id, extId: '8000261', name: 'M\u00fcnchen Hbf', departure: '2027-01-14T12:16:00', arrival: '2027-01-14T12:10:00' },
	],
})

const oneWayLeg: SummaryLeg = {
	key: 'outbound',
	origin: FRANKFURT,
	destination: MUENCHEN,
	isoDay: '2027-01-14',
	connection: bookedConnection,
	dayPrice: 69.99,
}

describe('TripSummary beyond-border Sparcheck UI', () => {
	it('renders a cheaper beyond-border fare with bahn.de booking link and mandatory caveat in German', async () => {
		const api = makeDbApi({
			journeysAt: vi.fn(async () => [beyondConnection(44.99)]),
			fareLadder: vi.fn(async () => []),
		})
		const vendoApi = makeVendoApi({ trainRun: vi.fn(async () => salzburgRun) })

		render(
			<TripSummary
				legs={[oneWayLeg]}
				api={api}
				vendoApi={vendoApi}
				operators={[]}
				hiddenOperators={[]}
				options={makeFareOptions()}
				ownsDeutschlandTicket={false}
				nights={null}
				onEdit={() => {}}
			/>,
		)

		await waitFor(() => {
			expect(screen.getByText(/\u221225,00 \u20ac/)).toBeTruthy()
		})
		expect(screen.getByText(/Ticket bis Salzburg Hbf \u00b7 44,99 \u20ac \(statt 69,99 \u20ac\)/)).toBeTruthy()
		const bookingLink = screen.getByRole('link', { name: /Bei bahn\.de ansehen: Ticket bis Salzburg Hbf/ })
		expect(bookingLink.getAttribute('href')).toContain(encodeURIComponent('Salzburg Hbf'))
		expect(bookingLink.getAttribute('href')).toContain(encodeURIComponent(SALZBURG.id))
		expect(screen.getByText(/du steigst schon in M\u00fcnchen Hbf aus\./)).toBeTruthy()
		expect(screen.getByText(/Unverbindlich, Tarifbedingungen und etwaige R\u00fcckfahrt vor dem Kauf pr\u00fcfen\./)).toBeTruthy()
	})

	it('renders English copy cleanly with full caveat and booking action', async () => {
		const api = makeDbApi({
			journeysAt: vi.fn(async () => [beyondConnection(44.99)]),
			fareLadder: vi.fn(async () => []),
		})
		const vendoApi = makeVendoApi({ trainRun: vi.fn(async () => salzburgRun) })

		render(
			<AppLanguageProvider locale="en">
				<TripSummary
					legs={[oneWayLeg]}
					api={api}
					vendoApi={vendoApi}
					operators={[]}
					hiddenOperators={[]}
					options={makeFareOptions()}
					ownsDeutschlandTicket={false}
					nights={null}
					onEdit={() => {}}
				/>
			</AppLanguageProvider>,
		)

		await waitFor(() => {
			expect(screen.getByRole('link', { name: /View on bahn\.de/ })).toBeTruthy()
		})
		expect(screen.getByText('Ticket past the border')).toBeTruthy()
		expect(screen.getByRole('heading', { name: 'Ticket to Salzburg Hbf' })).toBeTruthy()
		expect(screen.getByText(/you get off earlier in M\u00fcnchen Hbf/)).toBeTruthy()
		expect(screen.getByText(/Non-binding, check fare conditions and any return trip before buying\./)).toBeTruthy()
	})

	it('shows transparent checked stop when beyond-border fare is not cheaper and supports retry after failure', async () => {
		const trainRun = vi.fn<typeof salzburgRun extends infer T ? () => Promise<T> : never>()
			.mockRejectedValueOnce(new Error('network down'))
			.mockResolvedValueOnce(salzburgRun)
		const api = makeDbApi({
			journeysAt: vi.fn(async () => [beyondConnection(79.99)]),
			fareLadder: vi.fn(async () => []),
		})
		const vendoApi = makeVendoApi({ trainRun })
		const user = userEvent.setup()

		render(
			<TripSummary
				legs={[oneWayLeg]}
				api={api}
				vendoApi={vendoApi}
				operators={[]}
				hiddenOperators={[]}
				options={makeFareOptions()}
				ownsDeutschlandTicket={false}
				nights={null}
				onEdit={() => {}}
			/>,
		)

		await waitFor(() => {
			expect(screen.getByText('konnte nicht gepr\u00fcft werden')).toBeTruthy()
		})
		await user.click(screen.getByRole('button', { name: 'Erneut pr\u00fcfen' }))
		await waitFor(() => {
			expect(screen.getByText('Gepr\u00fcft bis Salzburg Hbf')).toBeTruthy()
		})
		expect(screen.getByText('kein Vorteil')).toBeTruthy()
	})

	it('suppresses the check completely for round trips so return tickets are never endangered', async () => {
		const api = makeDbApi({
			journeysAt: vi.fn(async () => [beyondConnection(44.99)]),
			fareLadder: vi.fn(async () => []),
		})
		const vendoApi = makeVendoApi({ trainRun: vi.fn(async () => salzburgRun) })
		const inboundLeg: SummaryLeg = {
			key: 'inbound',
			origin: MUENCHEN,
			destination: FRANKFURT,
			isoDay: '2027-01-18',
			connection: makeConnection({
				departure: '2027-01-18T14:00:00',
				arrival: '2027-01-18T18:00:00',
				price: 49.99,
			}),
			dayPrice: 49.99,
		}

		render(
			<TripSummary
				legs={[oneWayLeg, inboundLeg]}
				api={api}
				vendoApi={vendoApi}
				operators={[]}
				hiddenOperators={[]}
				options={makeFareOptions()}
				ownsDeutschlandTicket={false}
				nights={4}
				onEdit={() => {}}
			/>,
		)

		await waitFor(() => {
			expect(screen.queryByText('Ticket \u00fcber Grenze')).toBeNull()
		})
		expect(vendoApi.trainRun).not.toHaveBeenCalled()
	})

	it('suppresses the check when a competing operator trip is selected even if a DB comparison connection exists (M1)', async () => {
		const api = makeDbApi({
			journeysAt: vi.fn(async () => [beyondConnection(44.99)]),
			fareLadder: vi.fn(async () => []),
		})
		const vendoApi = makeVendoApi({ trainRun: vi.fn(async () => salzburgRun) })
		const operatorLeg: SummaryLeg = {
			...oneWayLeg,
			operatorTrip: {
				id: 'flix-1',
				providerId: 'flix',
				operator: 'FlixTrain',
				departure: '2027-01-14T09:00:00+01:00',
				arrival: '2027-01-14T13:00:00+01:00',
				durationMs: 4 * 3600_000,
				price: 12.99,
				changes: 0,
				departureStation: 'Frankfurt(Main)Hbf',
				arrivalStation: 'M\u00fcnchen Hbf',
				departureStopId: 'fra',
				arrivalStopId: 'muc',
			},
		}

		render(
			<TripSummary
				legs={[operatorLeg]}
				api={api}
				vendoApi={vendoApi}
				operators={[]}
				hiddenOperators={[]}
				options={makeFareOptions()}
				ownsDeutschlandTicket={false}
				nights={null}
				onEdit={() => {}}
			/>,
		)

		await waitFor(() => {
			expect(screen.queryByText('Ticket \u00fcber Grenze')).toBeNull()
		})
		expect(vendoApi.trainRun).not.toHaveBeenCalled()
	})
})
