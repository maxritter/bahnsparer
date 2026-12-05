import { describe, expect, it, vi } from 'vitest'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { DbImportSheet } from '../../src/components/DbAccountImport.js'
import type { DbImportStatus } from '../../src/components/SyncSettings.js'
import type { PreparedDbAccountJourneyImport } from '../../src/lib/db-account-import.js'
import type { TrackedJourney, TrackedLeg } from '../../src/lib/journeys.js'

const NOW = Date.parse('2026-08-20T09:00:00+02:00')

const leg = (over: Partial<TrackedLeg> = {}): TrackedLeg => ({
	line: 'ICE 1002', category: 'ICE', number: '1002',
	from: 'München Hbf', to: 'Berlin Hbf', fromExtId: '8000261', toExtId: '8011160',
	departure: '2026-09-15T09:28:00+02:00', arrival: '2026-09-15T13:26:00+02:00',
	actualArrival: null, cancelled: false, ...over,
})

const booking = (ref: string, over: Partial<TrackedJourney> = {}): TrackedJourney => ({
	id: ref, createdAt: NOW, legs: [leg()], farePaidEur: null, lastCheckedAt: null,
	source: { kind: 'db-account', externalRef: ref, fingerprint: `fp:${ref}`, externalRefs: [ref] },
	...over,
})

const summary = () => ({ orders: 3, saved: 0, added: 0, updated: 0, unchanged: 0, duplicates: 0, skipped: 0, failed: 0 })

const upcoming = booking('db-account:order:A:1', {
	booking: { offerName: 'Flexpreis', travellerCount: 1, seatReservation: true },
})
const second = booking('db-account:order:A:2', {
	legs: [leg({ line: 'ICE 802', number: '802', from: 'Berlin Hbf', to: 'Hamburg Hbf',
		fromExtId: '8011160', toExtId: '8002549',
		departure: '2026-09-25T10:00:00+02:00', arrival: '2026-09-25T12:00:00+02:00' })],
	booking: { offerName: 'Sparpreis', travelClass: 'second' },
})
const past = booking('db-account:order:A:3', {
	legs: [leg({ line: 'ICE 123', number: '123', from: 'Köln Hbf', to: 'München Hbf',
		fromExtId: '8000207', toExtId: '8000261',
		departure: '2026-08-07T08:00:00+02:00', arrival: '2026-08-07T12:30:00+02:00' })],
})

const signedIn: DbImportStatus = { phase: 'signedIn', identity: 'max@example.org', summary: null, message: null }

const show = (over: Partial<Parameters<typeof DbImportSheet>[0]> = {}) => {
	const prepared: PreparedDbAccountJourneyImport = { imported: [upcoming, second, past], summary: summary() }
	const props = {
		open: true,
		status: signedIn,
		existing: [{ ...past, id: 'local-copy' }],
		now: NOW,
		prepare: vi.fn(async () => prepared),
		onCommit: vi.fn(),
		onOpenProfile: vi.fn(),
		onClose: vi.fn(),
		...over,
	}
	render(<DbImportSheet {...props} />)
	return { ...props, prepared }
}

describe('the DB-account import sheet (F9)', () => {
	it('lists every booking with its facts, unchecks the ones already in the list and counts the choice', async () => {
		const user = userEvent.setup()
		const { onCommit, prepared } = show()

		expect(screen.getByText('max@example.org')).toBeTruthy()
		expect(await screen.findByText('3 Buchungen gefunden')).toBeTruthy()
		const rows = screen.getAllByRole('checkbox')
		expect(rows.map(row => (row as HTMLInputElement).checked)).toEqual([true, true, false])
		expect(screen.getByText('Di, 15. Sep. · ICE 1002 · Flexpreis · 1 Reisender · Sitzplatz')).toBeTruthy()
		expect(screen.getByText('Fr, 25. Sep. · ICE 802 · Sparpreis · 2. Klasse')).toBeTruthy()
		expect(screen.getByText('vergangen · Fr, 7. Aug. · ICE 123 · bereits in deiner Liste')).toBeTruthy()
		expect(screen.getByRole('button', { name: '2 Fahrten übernehmen' })).toBeTruthy()
		expect(screen.getByText(/DB nennt keinen Fahrpreis/)).toBeTruthy()

		await user.click(rows[1])
		await user.click(screen.getByRole('button', { name: '1 Fahrt übernehmen' }))
		expect(onCommit).toHaveBeenCalledWith(prepared, ['db-account:order:A:1'])
	})

	it('blocks the commit once nothing is chosen', async () => {
		const user = userEvent.setup()
		show()
		const rows = await screen.findAllByRole('checkbox')
		await user.click(rows[0])
		await user.click(rows[1])
		expect((screen.getByRole('button', { name: '0 Fahrten übernehmen' }) as HTMLButtonElement).disabled).toBe(true)
	})

	it('sends a signed-out traveller to Profil instead of signing in here', async () => {
		const user = userEvent.setup()
		const { onOpenProfile, prepare } = show({
			status: { phase: 'signedOut', identity: null, summary: null, message: null },
		})

		expect(screen.getByText(/Verbinde dein DB-Konto im Profil/)).toBeTruthy()
		await user.click(screen.getByRole('button', { name: 'Im Profil verbinden' }))
		expect(onOpenProfile).toHaveBeenCalledOnce()
		expect(prepare).not.toHaveBeenCalled()
	})

	it('says so when the bookings could not be loaded', async () => {
		show({ prepare: vi.fn(async () => { throw new Error('offline') }) })
		const alert = await screen.findByRole('alert')
		expect(within(alert).getByText(/Buchungen konnten nicht geladen werden/)).toBeTruthy()
		await waitFor(() => expect(screen.queryByRole('checkbox')).toBeNull())
	})
})
