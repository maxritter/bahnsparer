import { useState } from 'react'
import type { Settings } from '../lib/settings.js'
import type { ThemePreference } from '../lib/theme.js'
import type { PermissionState } from '../lib/notifications.js'
import type { BackgroundStatus } from '../lib/background-settings.js'
import { executionState, executionTitle, notificationState } from './BackgroundSetup.js'
import { dbConnected, dbStatusLine, iCloudStatusLine, type SyncSettingsProps } from './SyncSettings.js'
import { ChevronIcon } from './Icons.js'
import { Group, Row, StaticRow, StatusDot } from './SettingsViewParts.js'
import { anbieterValue, DOT, filterValue, lastCheckLabel, reisendeValue, sortChoices, themeValue, voucherCountValue } from './SettingsViewValues.js'
import { presetOf, zugartenValue } from './SettingsViewProducts.js'
import type { Panel } from './SettingsView.js'

type OpenPanel = (panel: Panel) => void

/** The installed build as information, never as an update gate or action. */
export const VersionSetting = ({ build }: { build: string | null }) => (
	<div className="setting-row">
		<span className="disclosure-row-copy">
			<strong>Version</strong>
			<span className="caption num">{build ?? 'Entwicklungsbuild'}</span>
		</span>
	</div>
)

export const SearchGroup = ({ settings, activeProviders, allProviders, onOpen }: {
	settings: Settings
	activeProviders: number
	allProviders: number
	onOpen: OpenPanel
}) => {
	const defaults = settings.defaults
	const sortValue = sortChoices().all.find(choice => choice.value === defaults.sort)?.label ?? 'Empfohlen'
	return (
		<Group title="Suchstandards" area="search">
			<Row label={<>Reisende &amp; Klasse</>} value={reisendeValue(defaults)} opens onClick={() => onOpen('travellers')} />
			<Row label="Standardfilter" value={filterValue(defaults.filters)} opens onClick={() => onOpen('filters')} />
			{/* A soft hyphen: at 200 % text the one long word cannot wrap and
			    would run under the chevron (visual guard, 2026-09-08). */}
			<Row label={'Standard\u00adsortierung'} value={sortValue} opens onClick={() => onOpen('sort')} />
			<Row label="Weitere Anbieter" value={anbieterValue(activeProviders, allProviders)} opens onClick={() => onOpen('providers')} />
			<Row label={'Z\u00fcge & Umstiege'} value={zugartenValue(defaults, presetOf(defaults.products))} opens onClick={() => onOpen('products')} />
			{/*
			  * There is deliberately no "load every fare tier automatically"
			  * switch. It would ask the traveller to decide something whose
			  * only difference is a DB request per opened connection, and
			  * "Alle Tarife" already loads them the moment anyone wants them.
			  */}
		</Group>
	)
}

export const LookGroup = ({ settings, themePreference, onOpen }: {
	settings: Settings
	themePreference: ThemePreference
	onOpen: OpenPanel
}) => (
	<Group title="Darstellung" area="look">
		<Row
			label="Farbschema"
			value={themeValue(themePreference)}
			opens
			onClick={() => onOpen('theme')}
		/>
		<Row
			label="Tagesansicht"
			value={settings.dayView === 'list' ? 'Liste' : 'Kalender'}
			opens
			onClick={() => onOpen('dayView')}
		/>
		<Row
			label="Sprache"
			value={settings.language === 'en' ? 'English' : 'Deutsch'}
			opens
			onClick={() => onOpen('language')}
		/>
	</Group>
)

const NativeNotificationRows = ({ background, permission, lastCheck, onOpen }: {
	background: BackgroundStatus
	permission: PermissionState
	lastCheck: string
	onOpen: OpenPanel
}) => {
	const notification = notificationState(permission)
	const execution = executionState(background)
	return (
		<>
			<Row
				label="Mitteilungen"
				value={notification.word}
				trailing={<StatusDot ok={notification.tone === 'ready'} />}
				opens
				onClick={() => onOpen('notifications')}
			/>
			<Row
				label={executionTitle(background)}
				value={`${execution.word}${DOT}${lastCheck}`}
				trailing={<StatusDot ok={execution.tone === 'ready'} />}
				opens
				onClick={() => onOpen('notifications')}
			/>
		</>
	)
}

export const NotificationGroup = ({ background, permission, lastCheckedAt, now, onOpen }: {
	background: BackgroundStatus
	permission: PermissionState
	lastCheckedAt: number | null
	now: number
	onOpen: OpenPanel
}) => (
	<Group title="Benachrichtigungen" area={background.platform === 'unsupported' ? 'system-static' : 'system'}>
		{background.platform === 'unsupported'
			? (
				<StaticRow
					label={<>Mitteilungen &amp; Hintergrund</>}
					value={<>gibt es auf Android und iOS &ndash; dieser Desktop pr&uuml;ft beim &Ouml;ffnen</>}
				/>
			)
			: (
				<NativeNotificationRows
					background={background}
					permission={permission}
					lastCheck={lastCheckLabel(lastCheckedAt, now)}
					onOpen={onOpen}
				/>
			)}
	</Group>
)

const ResetConfirm = ({ sync, onConfirm, onCancel }: {
	sync?: SyncSettingsProps
	onConfirm: () => void
	onCancel: () => void
}) => (
	<fieldset className="settings-confirm" aria-label={'Alle lokalen Daten l\u00f6schen?'}>
		<p className="caption">
			Preisalarme, Fahrten, gespeicherte Routen und Einstellungen werden auf diesem
			{' '}Ger&auml;t{sync?.platform === 'ios' ? ' und in iCloud' : ''} gel&ouml;scht.
			{sync && <> Die DB-Anmeldung wird getrennt. Dein DB-Konto bleibt unver&auml;ndert.</>}
		</p>
		<div className="settings-confirm-actions">
			<button type="button" className="is-danger" onClick={onConfirm}>
				Wirklich alles l&ouml;schen
			</button>
			<button type="button" className="link-button caption" onClick={onCancel}>Abbrechen</button>
		</div>
	</fieldset>
)

/*
 * Export and import went. Nobody carried a backup file to a new phone,
 * and the two buttons plus a hidden file input were the busiest part of
 * a screen that is meant to be scanned.
 *
 * Deleting stayed. It is the only way to clear what the app stores, and
 * an app whose whole claim is "everything stays on this device" does not
 * get to hide the control that empties it.
 */
const dataRowValue = (sync: SyncSettingsProps | undefined, voucherCount: number): string => {
	const vouchers = voucherCount > 0 ? voucherCountValue(voucherCount) : null
	if (!sync) {
		return vouchers ?? 'Gutscheine verwalten'
	}
	const dbStatus = sync.db.phase === 'error'
		? (dbConnected(sync.db) ? `${dbStatusLine(sync.db)}${DOT}Aktualisierung fehlgeschlagen` : 'Anmeldung fehlgeschlagen')
		: dbStatusLine(sync.db)
	if (dbConnected(sync.db) || sync.db.phase === 'error') {
		return vouchers ? `${dbStatus}${DOT}${vouchers}` : dbStatus
	}
	return vouchers ?? dbStatus
}

export const DataGroup = ({ sync, voucherCount, onOpen, onResetAll }: {
	sync?: SyncSettingsProps
	/** Stored vouchers, shown on desktop when present and combined with connected/error DB status on mobile. */
	voucherCount: number
	onOpen: OpenPanel
	onResetAll: () => void
}) => {
	const [confirmReset, setConfirmReset] = useState(false)
	return (
		<Group title="Daten" area="data">
			<Row
				label={sync ? <>DB-Konto &amp; Gutscheine</> : 'DB-Gutscheine'}
				value={dataRowValue(sync, voucherCount)}
				trailing={sync && !dbConnected(sync.db) ? <span className="caption setting-cue">Verbinden</span> : undefined}
				opens
				onClick={() => onOpen('data')}
			/>
			{sync?.platform === 'ios' && (
				<Row label="iCloud-Sync" value={iCloudStatusLine(sync.iCloud)} opens onClick={() => onOpen('data')} />
			)}
			<Row
				label={<>Alle lokalen Daten l&ouml;schen</>}
				trailing={<span className="caption setting-cue is-danger">L&ouml;schen &hellip;</span>}
				expanded={confirmReset}
				onClick={() => setConfirmReset(current => !current)}
			/>
			{confirmReset && (
				<ResetConfirm
					sync={sync}
					onConfirm={() => {
						onResetAll()
						setConfirmReset(false)
					}}
					onCancel={() => setConfirmReset(false)}
				/>
			)}
		</Group>
	)
}

export const HelpGroup = ({ feedbackHref, build, onOpenGuide, onReplayTour }: {
	feedbackHref: string
	build: string | null
	onOpenGuide: (anchor?: string) => void
	onReplayTour: () => void
}) => (
	<Group title="Hilfe & App" area="help">
		<Row label="Handbuch" onClick={() => onOpenGuide()} />
		{/*
		  * There was no way to reach anyone from inside the app. Without a
		  * store listing there is no review thread either, so a bug someone
		  * hits on their phone had nowhere to go.
		  */}
		<a className="disclosure-row" href={feedbackHref}>
			<span className="disclosure-row-copy">
				<strong>Feedback senden</strong>
				<span className="caption">Version und Ger&auml;t sind schon eingetragen</span>
			</span>
			<ChevronIcon />
		</a>
		<Row label="Tour wiederholen" onClick={onReplayTour} />
		<Row label="Datenschutz" onClick={() => onOpenGuide('daten')} />
		<VersionSetting build={build} />
	</Group>
)
