import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import {
	SyncSettings, type DbImportStatus, type ICloudSyncStatus,
} from '../../src/components/SyncSettings.js'

const idleICloud = (over: Partial<ICloudSyncStatus> = {}): ICloudSyncStatus => ({
	enabled: false,
	phase: 'idle',
	lastSyncedAt: null,
	message: null,
	...over,
})

const signedOutDb = (over: Partial<DbImportStatus> = {}): DbImportStatus => ({
	phase: 'signedOut',
	identity: null,
	summary: null,
	message: null,
	...over,
})

const renderSync = ({
	platform = 'ios',
	iCloud = idleICloud(),
	db = signedOutDb(),
}: {
	platform?: 'ios' | 'android' | 'web'
	iCloud?: ICloudSyncStatus
	db?: DbImportStatus
} = {}) => {
	const actions = {
		onEnableICloud: vi.fn(),
		onRetryICloud: vi.fn(),
		onDbLogin: vi.fn(),
		onDbRefresh: vi.fn(),
		onDbLogout: vi.fn(),
	}
	const view = render(
		<SyncSettings platform={platform} iCloud={iCloud} db={db} {...actions} />,
	)
	return { ...view, ...actions }
}

const iCloudSwitch = (): HTMLInputElement =>
	screen.getByRole('checkbox', { name: /^iCloud-Sync/ }) as HTMLInputElement

describe('iCloud settings', () => {
	it('offers the explicit opt-in on iOS and names what stays local', async () => {
		const user = userEvent.setup()
		const { onEnableICloud } = renderSync()

		expect(iCloudSwitch().checked).toBe(false)
		expect(screen.getByText(/Preisalarme, Fahrten, Routen und Sucheinstellungen/)).toBeTruthy()
		expect(screen.getByText(/Preishistorie, Mitteilungen und DB-Zugang bleiben auf diesem Gerät/)).toBeTruthy()
		expect(screen.getByText(/Lokale und iCloud-Daten werden beim Einschalten zusammengeführt/)).toBeTruthy()

		await user.click(iCloudSwitch())
		expect(onEnableICloud).toHaveBeenCalledOnce()
	})

	it('announces work and offers an accessible recovery from an error', async () => {
		const user = userEvent.setup()
		const { onEnableICloud, onRetryICloud } = renderSync({
			iCloud: idleICloud({ enabled: true, phase: 'error' }),
		})

		const error = screen.getByRole('alert')
		expect(error.textContent).toMatch(/Gerade nicht synchronisiert/)
		await user.click(screen.getByRole('button', { name: 'Jetzt erneut versuchen' }))
		expect(onRetryICloud).toHaveBeenCalledOnce()
		expect(iCloudSwitch().checked).toBe(true)
		await user.click(iCloudSwitch())
		expect(onEnableICloud).toHaveBeenCalledOnce()
	})

	it('can turn an enabled sync back off and says when it last ran', async () => {
		const user = userEvent.setup()
		const { onEnableICloud } = renderSync({
			iCloud: idleICloud({ enabled: true, lastSyncedAt: 1_787_000_000_000 }),
		})

		expect(screen.getByText(/Synchronisiert · zuletzt/)).toBeTruthy()
		await user.click(iCloudSwitch())
		expect(onEnableICloud).toHaveBeenCalledOnce()
	})

	it('waits while a sync is running instead of toggling underneath it', () => {
		renderSync({ iCloud: idleICloud({ enabled: true, phase: 'syncing' }) })
		expect(iCloudSwitch().disabled).toBe(true)
		expect(screen.getByText(/Wird synchronisiert/)).toBeTruthy()
	})

	it('never offers iCloud outside iOS', () => {
		renderSync({ platform: 'android' })
		expect(screen.queryByRole('checkbox', { name: /iCloud-Sync/ })).toBeNull()
	})
})

describe('DB journey import', () => {
	it('does not show account access on the web', () => {
		renderSync({ platform: 'web' })
		expect(screen.queryByText('DB-Konto')).toBeNull()
	})

	it('requires the disclosure acknowledgement before opening the DB login', async () => {
		const user = userEvent.setup()
		const { onDbLogin } = renderSync({ platform: 'android' })

		expect(screen.getByText('nicht verbunden')).toBeTruthy()
		expect(screen.getByText(/Gebuchte und vergangene Reisen in Fahrten übernehmen/)).toBeTruthy()
		expect(screen.getByText(/Passwort nur bei DB/)).toBeTruthy()
		await user.click(screen.getByRole('button', { name: 'Bei DB anmelden' }))

		const dialog = screen.getByRole('dialog', { name: 'DB-Konto verbinden?' })
		expect(dialog).toBeTruthy()
		expect(document.activeElement).toBe(dialog)
		expect(screen.getByRole('heading', { name: 'DB-Konto verbinden?' })).toBeTruthy()
		expect(screen.getByText(/Die DB stellt diesen Reisezugriff nicht offiziell/)).toBeTruthy()
		const confirm = screen.getByRole('button', { name: 'Verstanden, bei DB anmelden' })
		await user.click(confirm)
		expect(onDbLogin).toHaveBeenCalledOnce()
	})

	it('uses singular wording for one imported or unreadable journey', () => {
		const { rerender, ...actions } = renderSync({
			db: signedOutDb({
				phase: 'signedIn',
				summary: { imported: 1, total: 1, failed: 0, completedAt: 1_787_000_000_000 },
			}),
		})
		expect(screen.getByText(/Letzter Import: .* · 1 Fahrt$/)).toBeTruthy()

		rerender(
			<SyncSettings
				platform="ios"
				iCloud={idleICloud()}
				db={signedOutDb({
					phase: 'signedIn',
					summary: { imported: 0, total: 1, failed: 1, completedAt: 1_787_000_000_000 },
				})}
				onEnableICloud={actions.onEnableICloud}
				onRetryICloud={actions.onRetryICloud}
				onDbLogin={actions.onDbLogin}
				onDbRefresh={actions.onDbRefresh}
				onDbLogout={actions.onDbLogout}
			/>,
		)
		expect(screen.getByText(/0 von 1 Fahrt übernommen\. 1 konnte nicht gelesen werden/)).toBeTruthy()
	})

	it('imports again from a connected account and explains the logout consequence', async () => {
		const user = userEvent.setup()
		const { onDbRefresh, onDbLogout } = renderSync({
			db: signedOutDb({
				phase: 'signedIn',
				identity: 'max@example.com',
				summary: { imported: 12, total: 12, failed: 0, completedAt: 1_787_000_000_000 },
			}),
		})

		expect(screen.getByText('max@example.com · verbunden')).toBeTruthy()
		expect(screen.getByText(/Zugangsdaten bleiben auf diesem Gerät/)).toBeTruthy()
		expect(screen.getByText(/Letzter Import: .* · 12 Fahrten/)).toBeTruthy()
		await user.click(screen.getByRole('button', { name: 'Jetzt importieren' }))
		expect(onDbRefresh).toHaveBeenCalledOnce()

		await user.click(screen.getByRole('button', { name: 'Abmelden' }))
		const dialog = screen.getByRole('dialog', { name: 'DB-Konto trennen?' })
		expect(dialog).toBeTruthy()
		expect(screen.getByRole('heading', { name: 'DB-Konto trennen?' })).toBeTruthy()
		expect(screen.getByText(/Bereits übernommene Fahrten und ihre Statistiken bleiben/)).toBeTruthy()
		await user.click(within(dialog).getByRole('button', { name: 'DB-Konto trennen' }))
		expect(onDbLogout).toHaveBeenCalledOnce()
	})

	it('uses a neutral connected label when DB provides no display identity', () => {
		renderSync({ db: signedOutDb({ phase: 'signedIn' }) })
		expect(screen.getByText('verbunden')).toBeTruthy()
	})

	it('keeps imported journeys available when an update fails', async () => {
		const user = userEvent.setup()
		const { onDbRefresh } = renderSync({
			db: signedOutDb({ phase: 'error', identity: 'max@example.com' }),
		})

		expect(screen.getByRole('alert').textContent).toMatch(/Bereits übernommene Fahrten bleiben verfügbar/)
		await user.click(screen.getByRole('button', { name: 'Erneut versuchen' }))
		expect(onDbRefresh).toHaveBeenCalledOnce()
	})
})
