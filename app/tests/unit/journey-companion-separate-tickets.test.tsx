import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { JourneyCompanionView } from '../../src/components/JourneyCompanionView.js'
import { defaultFareOptions, type Connection, type Leg, type Station } from '../../src/lib/types.js'
import { isDeutschlandTicketLeg, isPaidLongDistanceLeg, missedChangeTicket } from '../../src/lib/separate-tickets.js'

const { resolveJourneyLive } = vi.hoisted(() => ({ resolveJourneyLive: vi.fn() }))

vi.mock('../../src/lib/journey-resolve.js', () => ({ resolveJourneyLive }))
vi.mock('../../src/components/TrainMapCanvas.js', () => ({
	TrainMapCanvas: () => <div role="img" aria-label="Zugkarte" />,
	preloadTrainMapResources: async () => undefined,
}))

const iso = (minutes: number): string => new Date(Date.now() + minutes * 60_000).toISOString()

const train = (line: string, category: string, product: string, overrides: Partial<Leg> = {}): Leg => ({
	line, product, category, number: line.split(' ')[1] ?? null,
	from: 'Bamberg', to: 'Nürnberg Hbf', fromExtId: '8000025', toExtId: '8000284',
	fromUic: null, toUic: null, departure: iso(10), arrival: iso(30),
	fromPlatform: '5', toPlatform: '5', fromPlatformActual: null, toPlatformActual: null,
	departureRealtime: null, arrivalRealtime: null, samePlatformAfter: false, direction: null,
	amenities: [], occupancy: null, cancelled: false, ...overrides,
})

// Bamberg -> Muenchen Hbf: RE 4 to Nuernberg Hbf, then ICE 1601. The RE is 10
// minutes late and arrives five minutes after the ICE leaves.
const feeder = (category = 'RE', product = 'REGIONAL'): Leg =>
	train(category === 'RE' ? 'RE 4' : 'ICE 703', category, product)
const ice = train('ICE 1601', 'ICE', 'ICE', {
	from: 'Nürnberg Hbf', to: 'München Hbf', fromExtId: '8000284', toExtId: '8000261',
	departure: iso(35), arrival: iso(95),
})
const later: Connection = {
	departure: iso(60), arrival: iso(131), durationMs: 71 * 60_000, changes: 0, price: 49.99,
	legs: [{ ...ice, line: 'ICE 605', number: '605', departure: iso(60), arrival: iso(131) }],
	stopovers: [], occupancy: null, departureRealtime: null, arrivalRealtime: null, disruption: null,
	notices: [], hasPartialPrice: false, cancelled: false, runsOn: null,
}
const EVA: Record<string, string> = { 'Nürnberg Hbf': '8000284', 'München Hbf': '8000261' }
const station = (name: string): Station => ({ id: `A=1@O=${name}@`, extId: EVA[name] ?? name, name })

const renderTrip = (first: Leg, deutschlandTicketForAll: boolean) => {
	resolveJourneyLive.mockResolvedValue({
		delays: [{ arrivalDelayMin: 10 }, {}], runs: [null, null], hasCoachSequence: [false, false],
	})
	const api = { locations: vi.fn(async (name: string) => [station(name)]), journeysAt: vi.fn(async () => [later]) }
	return render(
		<JourneyCompanionView
			legs={[first, ice]}
			vendoApi={{} as never}
			api={api as never}
			options={defaultFareOptions()}
			deutschlandTicketForAll={deutschlandTicketForAll}
			title="Live-Begleitung"
			onClose={vi.fn()}
			onTakeAlternative={vi.fn()}
		/>,
	)
}

afterEach(() => {
	localStorage.clear()
	vi.clearAllMocks()
})

describe('a missed change after a Deutschlandticket feeder', () => {
	it('keeps the Sparpreis bound to the missed ICE and says the next ICE needs a new ticket', async () => {
		const user = userEvent.setup()
		renderTrip(feeder(), true)
		expect(await screen.findByText('Sparpreis bleibt an ICE 1601 gebunden.')).toBeTruthy()
		expect(document.querySelector('.jc-transfer-binding')?.textContent).toBe(
			'Sparpreis bleibt an ICE 1601 gebunden. Der RE 4 zählt zum Deutschlandticket, nicht zu deinem ' +
			'ICE-Ticket. Für einen späteren ICE brauchst du ein neues Ticket; ein Flexpreis gilt weiter.',
		)
		expect(document.body.textContent).not.toMatch(/aufgehoben/)
		await user.click(screen.getByRole('button', { name: 'Erreichbare Weiterfahrt suchen' }))
		await screen.findByText('Erreichbare Alternativen ab Nürnberg Hbf')
		const facts = [...document.querySelectorAll('.jc-alternatives .caption')].map(node => node.textContent)
		expect(facts).toContain('Fernzüge mit Sparpreis nur mit neuem Ticket · Nahverkehr mit Deutschlandticket')
		const live = screen.getByRole('group', { name: 'Voraussichtliche Ankunft in München Hbf' })
		expect(live.textContent).toContain('nächste Verbindung braucht ein neues Ticket')
		expect(document.body.textContent).not.toMatch(/aufgehoben/)
	})

	it('leaves the decision to DB when the trip carries no Deutschlandticket proof', async () => {
		const user = userEvent.setup()
		renderTrip(feeder(), false)
		expect(await screen.findByText(/Ob dein Ticket für einen späteren Zug gilt, entscheidet die DB\./)).toBeTruthy()
		expect(document.querySelector('.jc-transfer-binding')).toBeNull()
		expect(document.body.textContent).not.toMatch(/aufgehoben/)
		await user.click(screen.getByRole('button', { name: 'Erreichbare Weiterfahrt suchen' }))
		await screen.findByText('Erreichbare Alternativen ab Nürnberg Hbf')
		expect(screen.queryByText(/Fernzüge mit Sparpreis nur mit neuem Ticket/)).toBeNull()
		const live = screen.getByRole('group', { name: 'Voraussichtliche Ankunft in München Hbf' })
		expect(live.textContent).toContain('über die nächste erreichbare Verbindung')
	})

	it('keeps the +20 minute rule when the late train is itself an ICE', async () => {
		renderTrip(feeder('ICE', 'ICE'), true)
		await screen.findByText('Anschluss gefährdet')
		expect(document.querySelector('.jc-transfer-basis')?.textContent).toMatch(/Zugbindung ab \+20\smin voraussichtlich aufgehoben\./)
		expect(document.querySelector('.jc-transfer-binding')).toBeNull()
	})
})

describe('missedChangeTicket', () => {
	const stored = (category: string | null, fromExtId: string | null = '1', toExtId: string | null = '2') =>
		({ product: category ?? 'TRAIN', category, fromExtId, toExtId })

	it('reads stored categories and search products alike, and unknown as neither', () => {
		expect(isDeutschlandTicketLeg(stored('RB'))).toBe(true)
		expect(isDeutschlandTicketLeg({ product: 'SBAHN', category: null, fromExtId: null, toExtId: null })).toBe(true)
		expect(isDeutschlandTicketLeg(stored('DRF'))).toBe(false)
		expect(isDeutschlandTicketLeg(stored(null))).toBe(false)
		expect(isPaidLongDistanceLeg(stored('IC'))).toBe(true)
		expect(isPaidLongDistanceLeg(stored('DRF'))).toBe(false)
	})

	it('treats an ICE on the released coastal section as covered, not paid', () => {
		const coastal = stored('ICE', '8010304', '8010338')
		expect(isPaidLongDistanceLeg(coastal)).toBe(false)
		expect(isDeutschlandTicketLeg(coastal)).toBe(true)
	})

	it('needs every proof for bound and fails closed to open', () => {
		expect(missedChangeTicket(stored('RE'), stored('ICE'), true)).toBe('bound')
		expect(missedChangeTicket(stored('RE'), stored('ICE'), false)).toBe('open')
		expect(missedChangeTicket(stored(null), stored('ICE'), true)).toBe('open')
		expect(missedChangeTicket(stored('RE'), stored('RB'), true)).toBe('open')
		expect(missedChangeTicket(stored('ICE'), stored('ICE'), true)).toBe('lifted')
	})
})
