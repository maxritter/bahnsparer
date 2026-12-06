import { useId, useState } from 'react'
import { AlertIcon, BellIcon, ClockIcon } from './Icons.js'
import type { PermissionState } from '../lib/notifications.js'
import type { BackgroundStatus } from '../lib/background-settings.js'
import type { RunReport } from './WatchList.js'

export interface SetupState {
	/** The status as one lowercase word, for a caption: "erlaubt", "eingeschr\u00e4nkt". */
	word: string
	compactLabel: string
	tone: 'ready' | 'attention' | 'neutral'
	detail: string
}

/** The Profil test button: runs the same background check Preise offers, and says what happened. */
export interface BackgroundTest {
	run: () => void
	busy: boolean
	report: RunReport | null
}

export const notificationState = (permission: PermissionState): SetupState => {
	if (permission === 'granted') {
		return {
			word: 'erlaubt', compactLabel: 'Erlaubt', tone: 'ready',
			detail: 'Preis- und Versp\u00e4tungsmitteilungen erlaubt.',
		}
	}
	if (permission === 'denied') {
		return {
			word: 'abgelehnt', compactLabel: 'Blockiert', tone: 'attention',
			detail: 'Keine Preis- oder Versp\u00e4tungsmitteilungen.',
		}
	}
	if (permission === 'prompt') {
		return {
			word: 'noch offen', compactLabel: 'Noch offen', tone: 'neutral',
			detail: 'Du entscheidest gleich im Systemdialog.',
		}
	}
	return {
		word: 'nicht verf\u00fcgbar', compactLabel: 'Nicht verf\u00fcgbar', tone: 'neutral',
		detail: 'Nur in der installierten App.',
	}
}

const EXECUTION_STATES: Partial<Record<`${BackgroundStatus['platform']}:${BackgroundStatus['state']}`, SetupState>> = {
	'android:restricted': {
		word: 'eingeschr\u00e4nkt',
		compactLabel: 'Eingeschr\u00e4nkt',
		tone: 'attention',
		detail: 'Akku-Optimierung stoppt die Pr\u00fcfung im Hintergrund; dann pr\u00fcft die App nur beim \u00d6ffnen.',
	},
	'android:available': {
		word: 'uneingeschr\u00e4nkt',
		compactLabel: 'Nicht gesperrt',
		tone: 'ready',
		detail: 'Android meldet derzeit keine Sperre.',
	},
	'ios:denied': {
		word: 'ausgeschaltet',
		compactLabel: 'Ausgeschaltet',
		tone: 'attention',
		detail: 'Ohne Hintergrundaktualisierung laufen Pr\u00fcfungen nur beim \u00d6ffnen der App.',
	},
	'ios:restricted': {
		word: 'nicht \u00e4nderbar',
		compactLabel: 'Nicht \u00e4nderbar',
		tone: 'neutral',
		detail: 'Eine Ger\u00e4teeinschr\u00e4nkung verhindert die Aktualisierung.',
	},
	'ios:available': {
		word: 'aktiv',
		compactLabel: 'Aktiv',
		tone: 'ready',
		detail: 'Hintergrundaktualisierung ist eingeschaltet.',
	},
}

const UNKNOWN_EXECUTION: SetupState = {
	word: 'unbekannt', compactLabel: 'Unbekannt',
	tone: 'neutral',
	detail: 'Der Zustand konnte nicht gelesen werden.',
}

export const executionState = (background: BackgroundStatus): SetupState =>
	EXECUTION_STATES[`${background.platform}:${background.state}`] ?? UNKNOWN_EXECUTION

/** "Hintergrundaktualisierung" is what iOS calls the switch; Android has no such name. */
export const executionTitle = (background: BackgroundStatus): string =>
	(background.platform === 'ios' ? 'Aktualisierung im Hintergrund' : 'Pr\u00fcfung im Hintergrund')

const SETUP_LABEL = 'Einrichtung f\u00fcr Preisalarme'

const OnboardingSetup = ({ background, notification, execution }: {
	background: BackgroundStatus
	notification: SetupState
	execution: SetupState
}) => (
	<section className="background-setup is-onboarding" aria-label={SETUP_LABEL}>
		<div className="background-setup-row">
			<BellIcon />
			<span className="background-setup-copy"><strong>Mitteilungen</strong></span>
			<span className={`background-setup-state is-${notification.tone}`}>{notification.compactLabel}</span>
		</div>
		<div className="background-setup-row">
			<ClockIcon />
			<span className="background-setup-copy"><strong>{executionTitle(background)}</strong></span>
			<span className={`background-setup-state is-${execution.tone}`}>{execution.compactLabel}</span>
		</div>
		{background.platform === 'android' && background.state === 'available' && (
			<p className="background-setup-tip">
				F&uuml;r zuverl&auml;ssigere Pr&uuml;fungen: Akku &rarr; Uneingeschr&auml;nkt.
			</p>
		)}
		{background.powerSaveMode && (
			<p className="background-setup-tip">
				{background.platform === 'ios'
					? 'Der Stromsparmodus pausiert Pr\u00fcfungen im Hintergrund.'
					: 'Der Energiesparmodus kann Pr\u00fcfungen im Hintergrund verz\u00f6gern.'}
			</p>
		)}
	</section>
)

const NotificationCard = ({ id, permission, notification, onRequestPermission, onOpenSettings }: {
	id: string
	permission: PermissionState
	notification: SetupState
	onRequestPermission: () => void
	onOpenSettings: () => void
}) => {
	const denied = permission === 'denied'
	return (
		<section className="card" aria-labelledby={`${id}-notify`}>
			<div className="settings-card-head">
				<h3 id={`${id}-notify`} className="settings-card-title">Mitteilungen</h3>
				<span className="caption is-strong">{notification.word}</span>
			</div>
			{denied
				? <p className="notice is-warn"><AlertIcon /> {notification.detail}</p>
				: <p className="caption">{notification.detail}</p>}
			{permission === 'prompt' && (
				<button type="button" className="book is-quiet" onClick={onRequestPermission}>
					Benachrichtigungen erlauben
				</button>
			)}
			{denied && (
				<button type="button" className="book is-quiet" onClick={onOpenSettings}>
					In den Systemeinstellungen erlauben
				</button>
			)}
		</section>
	)
}

const TestControls = ({ test }: { test: BackgroundTest }) => (
	<>
		<button type="button" className="book is-quiet" onClick={test.run} disabled={test.busy}>
			{test.busy ? 'Pr\u00fcfung l\u00e4uft ...' : 'Pr\u00fcfung testen'}
		</button>
		{test.report && (
			<p
				className={`caption${test.report.kind === 'warn' ? ' is-strong' : ''}`}
				aria-live="polite"
			>
				{test.report.text}
			</p>
		)}
	</>
)

const ExecutionCard = ({ id, background, execution, openFailed, onOpenGuide, onOpenSettings, test }: {
	id: string
	background: BackgroundStatus
	execution: SetupState
	openFailed: boolean
	onOpenGuide?: () => void
	onOpenSettings: () => void
	test?: BackgroundTest
}) => {
	const ios = background.platform === 'ios'
	return (
		<section className="card" aria-labelledby={`${id}-run`}>
			<div className="settings-card-head">
				<h3 id={`${id}-run`} className="settings-card-title">{executionTitle(background)}</h3>
				<span className="caption is-strong">{execution.word}</span>
			</div>
			<p className="caption">{execution.detail}</p>
			{background.powerSaveMode && (
				<p className="caption background-setup-power">
					{ios
						? 'Der Stromsparmodus schr\u00e4nkt Hintergrundaktualisierungen gerade ein.'
						: 'Der Energiesparmodus kann Hintergrundpr\u00fcfungen verz\u00f6gern.'}
				</p>
			)}
			{onOpenGuide && (
				<button type="button" className="link-button caption" onClick={onOpenGuide}>Im Handbuch nachlesen</button>
			)}
			<button type="button" className="book is-quiet" onClick={onOpenSettings}>
				{background.platform === 'android' ? 'Akku-Einstellungen \u00f6ffnen' : 'Systemeinstellungen \u00f6ffnen'}
			</button>
			{test && <TestControls test={test} />}
			{openFailed && <p className="error" role="alert">Die Systemeinstellungen konnten nicht ge&ouml;ffnet werden.</p>}
			<p className="caption">
				Mindestens alle 15 Minuten, wenn das System es zul&auml;sst; kein fester Zeitpunkt.
			</p>
		</section>
	)
}

/**
 * The two things a phone can get wrong on its own, as two status cards with
 * one repair action each (PR3, 2026-08 design). The onboarding keeps its
 * compact two-row form: there the primary action below is what changes them.
 */
export const BackgroundSetup = ({
	background, permission, onRequestPermission, onOpenSettings, onOpenGuide, mode = 'settings', test,
}: {
	background: BackgroundStatus
	permission: PermissionState
	onRequestPermission: () => void
	onOpenSettings: () => Promise<boolean>
	onOpenGuide?: () => void
	mode?: 'settings' | 'onboarding'
	test?: BackgroundTest
}) => {
	const [openFailed, setOpenFailed] = useState(false)
	const id = useId()
	if (background.platform === 'unsupported') {
		return null
	}

	const notification = notificationState(permission)
	const execution = executionState(background)
	if (mode === 'onboarding') {
		return <OnboardingSetup background={background} notification={notification} execution={execution} />
	}

	const openSettings = (): void => {
		void onOpenSettings().then(opened => setOpenFailed(!opened))
	}

	return (
		<div className="settings-panel background-cards" aria-label={SETUP_LABEL}>
			<NotificationCard
				id={id} permission={permission} notification={notification}
				onRequestPermission={onRequestPermission} onOpenSettings={openSettings}
			/>

			<ExecutionCard
				id={id} background={background} execution={execution} openFailed={openFailed}
				onOpenGuide={onOpenGuide} onOpenSettings={openSettings} test={test}
			/>
		</div>
	)
}
