import { useId, useState, type ReactNode } from 'react'
import { ConfirmationDialog } from './ConfirmationDialog.js'
import { BahnBonusPanel, type BahnBonusAccess } from './BahnBonusPanel.js'

export type SyncPlatform = 'ios' | 'android' | 'web'
export type ICloudSyncPhase = 'idle' | 'checking' | 'merging' | 'syncing' | 'unavailable' | 'error'

export interface ICloudSyncStatus {
	enabled: boolean
	phase: ICloudSyncPhase
	lastSyncedAt: number | null
	/** User-safe status detail. Falls back to the fixed interface copy when absent. */
	message: string | null
}

export interface DbImportSummary {
	imported: number
	total: number
	failed: number
	completedAt: number
}

export type DbImportPhase = 'signedOut' | 'authenticating' | 'signedIn' | 'importing' | 'error'

export interface DbImportStatus {
	phase: DbImportPhase
	identity: string | null
	summary: DbImportSummary | null
	/** User-safe result detail, for example the number of newly imported journeys. */
	message: string | null
}

export interface SyncSettingsProps {
	platform: SyncPlatform
	iCloud: ICloudSyncStatus
	db: DbImportStatus
	onEnableICloud: () => void
	onRetryICloud: () => void
	onDbLogin: () => void
	onDbRefresh: () => void
	onDbLogout: () => void
	bahnBonus?: BahnBonusAccess
	/** Local account-related controls remain usable even while signed out. */
	accountContent?: ReactNode
}

export const syncTime = (at: number): string => new Intl.DateTimeFormat('de-DE', {
	timeZone: 'Europe/Berlin',
	day: '2-digit',
	month: '2-digit',
	year: 'numeric',
	hour: '2-digit',
	minute: '2-digit',
}).format(new Date(at))

/** True while the account is usable, whatever the current operation. */
export const dbConnected = (status: DbImportStatus): boolean =>
	status.identity !== null || status.phase === 'signedIn' || status.phase === 'importing'

/** "max@example.com \u00b7 verbunden" - the DB row's value on the overview and the card. */
export const dbStatusLine = (status: DbImportStatus): string => {
	if (!dbConnected(status)) {
		return 'nicht verbunden'
	}
	return status.identity ? `${status.identity} \u00b7 verbunden` : 'verbunden'
}

/** "an \u00b7 zuletzt 18.08.2026, 09:12" / "aus" - the iCloud row's value. */
export const iCloudStatusLine = (status: ICloudSyncStatus): string => {
	if (!status.enabled) {
		return 'aus'
	}
	return status.lastSyncedAt === null ? 'an' : `an \u00b7 zuletzt ${syncTime(status.lastSyncedAt)}`
}

const I_CLOUD_PHASE_TEXT: Partial<Record<ICloudSyncPhase, string>> = {
	checking: 'iCloud wird gepr\u00fcft \u2026',
	merging: 'Daten werden zusammengef\u00fchrt \u2026',
	syncing: 'Wird synchronisiert \u2026',
	unavailable: 'iCloud ist auf diesem Ger\u00e4t nicht verf\u00fcgbar. Pr\u00fcfe iCloud in den Systemeinstellungen.',
	error: 'Gerade nicht synchronisiert. \u00c4nderungen bleiben auf diesem Ger\u00e4t und werden sp\u00e4ter erneut versucht.',
}

const iCloudStateText = (status: ICloudSyncStatus): string | null => {
	if (status.message) {
		return status.message
	}
	const phaseText = I_CLOUD_PHASE_TEXT[status.phase]
	if (phaseText) {
		return phaseText
	}
	if (status.enabled && status.lastSyncedAt !== null) {
		return `Synchronisiert \u00b7 zuletzt ${syncTime(status.lastSyncedAt)}`
	}
	return null
}

const fahrten = (count: number): string => (count === 1 ? '1 Fahrt' : `${count} Fahrten`)

/** "Letzter Import: 18.08.2026, 09:12 \u00b7 2 Fahrten", with what could not be read. */
const DbSummary = ({ summary }: { summary: DbImportSummary }): React.JSX.Element => {
	const when = `Letzter Import: ${syncTime(summary.completedAt)}`
	if (summary.failed > 0) {
		return (
			<p className="caption">
				{when} &middot; {summary.imported} von {fahrten(summary.total)} &uuml;bernommen.
				{' '}{summary.failed} {summary.failed === 1 ? 'konnte' : 'konnten'} nicht gelesen werden.
			</p>
		)
	}
	if (summary.total === 0) {
		return <p className="caption">{when} &middot; keine Fahrten im DB-Konto gefunden</p>
	}
	return <p className="caption">{when} &middot; {fahrten(summary.imported)}</p>
}

const ICloudSettings = ({
	status, onEnable, onRetry,
}: {
	status: ICloudSyncStatus
	onEnable: () => void
	onRetry: () => void
}): React.JSX.Element => {
	const busy = status.phase === 'checking' || status.phase === 'merging' || status.phase === 'syncing'
	const failed = status.phase === 'error' || status.phase === 'unavailable'
	const stateText = iCloudStateText(status)

	return (
		<section className="card sync-card" aria-busy={busy || undefined}>
			<label className="switch option-switch">
				<input
					type="checkbox"
					checked={status.enabled}
					disabled={busy}
					onChange={onEnable}
				/>
				<span>
					{'iCloud-Sync'}
					<span className="caption">
						Preisalarme, Fahrten, Routen und Sucheinstellungen &ndash; privat in deiner iCloud
					</span>
				</span>
			</label>
			<p className="caption">
				Preishistorie, Mitteilungen und DB-Zugang bleiben auf diesem Ger&auml;t.
			</p>
			{!status.enabled && (
				<p className="caption">
					Lokale und iCloud-Daten werden beim Einschalten zusammengef&uuml;hrt.
				</p>
			)}
			{stateText && (
				<p
					className={failed ? 'caption error' : 'caption'}
					{...(failed ? { role: 'alert' as const } : { 'aria-live': 'polite' as const })}
				>
					{stateText}
				</p>
			)}
			{failed && (
				<div className="sync-card-actions">
					<button type="button" className="book is-quiet" onClick={onRetry}>Jetzt erneut versuchen</button>
				</div>
			)}
		</section>
	)
}

/**
 * The DB account lives here (PR5, 2026-08 design); the Fahrten import sheet
 * only uses the connection. One card: who is connected, what the import does,
 * where the credentials stay, and the two actions.
 */
const DbSettings = ({
	platform, status, onLogin, onRefresh, onLogout, bahnBonus, accountContent,
}: {
	platform: Exclude<SyncPlatform, 'web'>
	status: DbImportStatus
	onLogin: () => void
	onRefresh: () => void
	onLogout: () => void
	bahnBonus?: BahnBonusAccess
	accountContent?: ReactNode
}): React.JSX.Element => {
	const id = useId()
	const [confirmLogin, setConfirmLogin] = useState(false)
	const [confirmLogout, setConfirmLogout] = useState(false)
	const connected = dbConnected(status)
	const busy = status.phase === 'authenticating' || status.phase === 'importing'
	const failed = status.phase === 'error'

	const login = (): void => {
		setConfirmLogin(false)
		onLogin()
	}
	const logout = (): void => {
		setConfirmLogout(false)
		onLogout()
	}

	return (
		<section className="card sync-card" aria-labelledby={id} aria-busy={busy || undefined}>
			<div className="settings-card-head">
				<span className="disclosure-row-copy">
					<h3 id={id} className="settings-card-title">DB-Konto</h3>
					<span className="caption">{dbStatusLine(status)}</span>
				</span>
				<span className={`status-dot${connected ? ' is-ok' : ''}`} aria-hidden="true" />
			</div>
			<p className="caption">
				{connected
					? <>Importiert Buchungen; Zugangsdaten bleiben auf diesem Ger&auml;t.</>
					: <>Gebuchte und vergangene Reisen in Fahrten &uuml;bernehmen.</>}
			</p>
			{!connected && status.phase === 'signedOut' && (
				<p className="caption">
					Passwort nur bei DB; Bahnsparer &auml;ndert nichts im Konto.
				</p>
			)}

			<div className="sync-card-actions">
				{status.phase === 'signedOut' && (
					<button type="button" className="book is-quiet" onClick={() => setConfirmLogin(true)}>Bei DB anmelden</button>
				)}
				{status.phase === 'authenticating' && (
					<button type="button" className="book is-quiet" disabled>Anmeldung l&auml;uft &hellip;</button>
				)}
				{status.phase === 'signedIn' && (
					<>
						<button type="button" className="book is-quiet" onClick={onRefresh}>Jetzt importieren</button>
						<button type="button" className="book is-quiet" onClick={() => setConfirmLogout(true)}>Abmelden</button>
					</>
				)}
				{status.phase === 'importing' && (
					<button type="button" className="book is-quiet" disabled>Import l&auml;uft &hellip;</button>
				)}
				{failed && (
					<button type="button" className="book is-quiet" onClick={connected ? onRefresh : () => setConfirmLogin(true)}>
						Erneut versuchen
					</button>
				)}
			</div>

			{status.summary && <DbSummary summary={status.summary} />}
			{status.phase === 'authenticating' && (
				<p className="caption" aria-live="polite">
					{status.message ?? 'Anmeldung l\u00e4uft \u2026'}
				</p>
			)}
			{status.phase === 'importing' && (
				<p className="caption" aria-live="polite">
					{status.message ?? 'Fahrten werden \u00fcbernommen \u2026'}
				</p>
			)}
			{status.phase === 'signedIn' && status.message && (
				<p className="caption" aria-live="polite">{status.message}</p>
			)}
			{failed && (
				<p className="caption error" role="alert">
					{status.message ?? 'Reisen konnten nicht aktualisiert werden. Bereits \u00fcbernommene Fahrten bleiben verf\u00fcgbar.'}
				</p>
			)}
			{connected && bahnBonus && <BahnBonusPanel {...bahnBonus} />}
			{accountContent}

			<ConfirmationDialog
				open={confirmLogin}
				platform={platform}
				title="DB-Konto verbinden?"
				description={'Die DB stellt diesen Reisezugriff nicht offiziell f\u00fcr andere Apps bereit. Sie kann ihn \u00e4ndern oder sperren.'}
				confirmLabel="Verstanden, bei DB anmelden"
				onClose={() => setConfirmLogin(false)}
				onConfirm={login}
			/>
			<ConfirmationDialog
				open={confirmLogout}
				platform={platform}
				title="DB-Konto trennen?"
				description={'Weitere Reisen werden nicht mehr \u00fcbernommen. Bereits \u00fcbernommene Fahrten und ihre Statistiken bleiben in Bahnsparer.'}
				confirmLabel="DB-Konto trennen"
				danger
				onClose={() => setConfirmLogout(false)}
				onConfirm={logout}
			/>
		</section>
	)
}

/** Native account and Apple-device data controls: the Daten & Sync sheet's body. */
export const SyncSettings = ({
	platform, iCloud, db, onEnableICloud, onRetryICloud, onDbLogin, onDbRefresh, onDbLogout, bahnBonus, accountContent,
}: SyncSettingsProps): React.JSX.Element | null => {
	if (platform === 'web') {
		return null
	}
	return (
		<div className="settings-panel sync-settings">
			<DbSettings
				platform={platform}
				status={db}
				onLogin={onDbLogin}
				onRefresh={onDbRefresh}
				onLogout={onDbLogout}
				bahnBonus={bahnBonus}
				accountContent={accountContent}
			/>
			{platform === 'ios' && (
				<ICloudSettings status={iCloud} onEnable={onEnableICloud} onRetry={onRetryICloud} />
			)}
		</div>
	)
}
