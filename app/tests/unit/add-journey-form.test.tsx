import { describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { AddJourneyForm } from '../../src/components/AddJourneyForm.js'
import { addDays, todayInBerlin } from '../../src/lib/calendar.js'
import { longDate } from '../../src/lib/labels.js'
import { defaultFareOptions, type Connection, type Leg, type Station } from '../../src/lib/types.js'
import type { DbApi } from '../../src/lib/db-api.js'
import type { VendoApi } from '../../src/lib/db-vendo.js'

const KOELN: Station = { id: 'A=1@O=Koeln Hbf@', extId: '8000207', name: 'Koeln Hbf' }
const HAMBURG: Station = { id: 'A=1@O=Hamburg Hbf@', extId: '8002549', name: 'Hamburg Hbf' }

const importedLeg: Leg = {
	line: 'RE 83518', product: 'RE', category: 'RE', number: '83518',
	from: 'Gifhorn', to: 'Hannover Hbf', fromExtId: null, toExtId: null,
	departure: '2026-07-17T13:31:00', arrival: '2026-07-17T14:11:00',
	fromPlatform: null, toPlatform: null, fromPlatformActual: null, toPlatformActual: null,
	departureRealtime: null, arrivalRealtime: null, samePlatformAfter: false, direction: null, amenities: [],
	occupancy: null, cancelled: false,
}

const importedConnection: Connection = {
	departure: importedLeg.departure, arrival: importedLeg.arrival, durationMs: 40 * 60_000,
	changes: 0, price: null, refreshToken: 'resolved-recon-token', legs: [importedLeg], stopovers: [],
	occupancy: null, departureRealtime: null, arrivalRealtime: null, disruption: null, notices: [],
	hasPartialPrice: false, cancelled: false, runsOn: null,
}

const api = (): DbApi => ({
	locations: vi.fn(async (query: string) =>
		(query.toLowerCase().includes('koel') ? [KOELN] : [HAMBURG])),
	bestPriceForDay: vi.fn(),
	journeysAt: vi.fn(async () => []),
	fareLadder: vi.fn(),
	journeyFromShare: vi.fn(async () => importedConnection),
})

const vendo = (): VendoApi => ({ locations: vi.fn(async () => []) } as unknown as VendoApi)

const show = (over: Partial<Parameters<typeof AddJourneyForm>[0]> = {}) => {
	const client = api()
	const onTrack = vi.fn()
	render(
		<AddJourneyForm
			api={client}
			vendoApi={vendo()}
			options={defaultFareOptions()}
			earliestDay={addDays(todayInBerlin(), 1)}
			latestDay={null}
			defaultOpen
			onTrack={onTrack}
			{...over}
		/>,
	)
	return { client, onTrack }
}

describe('AddJourneyForm', () => {
	it('tracks the exact connection from a DB Navigator share without another search', async () => {
		const user = userEvent.setup()
		const { client, onTrack } = show()

		fireEvent.change(screen.getByLabelText('Buchungs-Link einfügen'), {
			target: {
				value: 'Meine Reise: https://www.bahn.de/buchung/start?vbid=918899f1-7080-416f-895a-f336adf7295f',
			},
		})
		await user.click(screen.getByRole('button', { name: 'Übernehmen' }))

		expect(client.journeyFromShare).toHaveBeenCalled()
		expect(onTrack).toHaveBeenCalledWith(importedConnection)
		expect(screen.queryByRole('dialog')).toBeNull()
	})

	it('goes straight to the trains of the day named by a bahn.de search link', async () => {
		const user = userEvent.setup()
		const day = addDays(todayInBerlin(), 12)
		show()
		expect(screen.getByRole('dialog', { name: 'Fahrt hinzufügen' })).toBeTruthy()

		fireEvent.change(screen.getByLabelText('Buchungs-Link einfügen'), {
			target: {
				value: `https://www.bahn.de/buchung/fahrplan/suche#soid=${KOELN.id}&zoid=${HAMBURG.id}&so=Koeln Hbf&zo=Hamburg Hbf&hd=${day}T08:00:00`,
			},
		})
		await user.click(screen.getByRole('button', { name: 'Übernehmen' }))

		const sheet = screen.getByRole('dialog', { name: 'Verbindung auswählen' })
		expect(within(sheet).getByText('Koeln Hbf → Hamburg Hbf')).toBeTruthy()
		expect(within(sheet).getByText(longDate(day))).toBeTruthy()
		expect(within(sheet).getByRole('button', { name: 'Fahrt hinzufügen' })).toBeTruthy()
	})

	it('opens as a focused sheet and can be dismissed', async () => {
		const user = userEvent.setup()
		show({ defaultOpen: false })

		expect(screen.queryByRole('dialog')).toBeNull()
		await user.click(screen.getByRole('button', { name: 'Fahrt hinzufügen' }))
		expect(screen.getByRole('dialog', { name: 'Fahrt hinzufügen' })).toBeTruthy()
		await user.click(screen.getByRole('button', { name: 'Schließen' }))
		expect(screen.queryByRole('dialog')).toBeNull()
	})

	it('keeps the route form for a trip without a link and refuses a load without stations', async () => {
		const user = userEvent.setup()
		show()

		await user.click(screen.getByText('Ohne Link'))
		expect(screen.getByLabelText('Startbahnhof')).toBeTruthy()
		expect(screen.getByLabelText('Reisetag')).toBeTruthy()
		await user.click(screen.getByRole('button', { name: 'Verbindungen anzeigen' }))
		expect(screen.getByRole('alert').textContent).toMatch(/aus der Liste/)
	})

	it('says where the DB-account import lives when this platform cannot sign in', () => {
		show()

		expect(screen.queryByRole('button', { name: 'Aus DB-Konto importieren' })).toBeNull()
		expect(screen.getByText('DB-Konto-Import: nur auf Android und iOS.')).toBeTruthy()
	})

	it('hands over to the DB-account sheet where the app is signed in', async () => {
		const user = userEvent.setup()
		show({
			dbImport: {
				status: { phase: 'signedIn', identity: 'max@example.org', summary: null, message: null },
				existing: [],
				prepare: vi.fn(async () => ({
					imported: [],
					summary: { orders: 0, saved: 0, added: 0, updated: 0, unchanged: 0, duplicates: 0, skipped: 0, failed: 0 },
				})),
				onCommit: vi.fn(),
				onOpenProfile: vi.fn(),
			},
		})

		await user.click(screen.getByRole('button', { name: 'Aus DB-Konto importieren' }))
		expect(screen.getByRole('dialog', { name: 'Aus DB-Konto importieren' })).toBeTruthy()
		expect(screen.queryByRole('dialog', { name: 'Fahrt hinzufügen' })).toBeNull()
		expect(screen.getByText('max@example.org')).toBeTruthy()
	})

	it('adds a manually entered Flex ticket only after the selected train was confirmed', async () => {
		const user = userEvent.setup()
		const travelDay = addDays(todayInBerlin(), 12)
		const departure = `${travelDay}T08:00:00+02:00`
		const arrival = `${travelDay}T12:00:00+02:00`
		const ticketConnection: Connection = {
			...importedConnection,
			departure,
			arrival,
			price: 19.99,
			legs: [{ ...importedLeg, departure, arrival }],
		}
		const client = api()
		client.bestPriceForDay = vi.fn(async () => ({
			isoDay: travelDay,
			messages: [],
			lastBookableDay: null,
			intervals: [{
				from: `${travelDay}T00:00:00`,
				to: `${travelDay}T23:59:59`,
				price: 19.99,
				isBest: true,
				partial: false,
				connections: [ticketConnection],
			}],
		}))
		const { onTrack } = show({ api: client })

		await user.click(screen.getByText('Vorhandenes Ticket'))
		await user.type(screen.getByLabelText('Startbahnhof'), 'Koel')
		await user.click(await screen.findByRole('option', { name: 'Koeln Hbf' }))
		await user.type(screen.getByLabelText('Zielbahnhof'), 'Ham')
		await user.click(await screen.findByRole('option', { name: 'Hamburg Hbf' }))
		fireEvent.change(screen.getByLabelText('Reisetag für vorhandenes Ticket'), {
			target: { value: travelDay },
		})
		await user.type(screen.getByLabelText('Gezahlter Fahrpreis'), '89,90')
		await user.click(screen.getByRole('checkbox', { name: 'Bei DB gekauft' }))
		await user.click(screen.getByRole('button', { name: 'Verbindungen für Ticket anzeigen' }))

		const confirm = await screen.findByRole('checkbox', { name: /Mein Ticket gilt f.r/ })
		const add = screen.getByRole('button', { name: 'Ticket zur Fahrt hinzufügen' })
		expect((add as HTMLButtonElement).disabled).toBe(true)
		await user.click(confirm)
		await user.click(add)

		expect(onTrack).toHaveBeenCalledWith(ticketConnection, {
			farePaidEur: 89.9,
			existingTicket: {
				kind: 'flex', source: 'manual', validity: 'self-confirmed', boughtWithDb: true,
			},
		})
	})
})
