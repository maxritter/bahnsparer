import { useCallback, useEffect, useRef, useState } from 'react'
import markLight from '../assets/mark.png'
import markDark from '../assets/mark-dark.png'
import { BellIcon, InboundIcon, OutboundIcon } from './Icons.js'
import { MAX_RANGE_DAYS } from '../lib/calendar.js'
import type { PermissionState } from '../lib/notifications.js'
import type { BackgroundStatus } from '../lib/background-settings.js'
import { BackgroundSetup } from './BackgroundSetup.js'

/**
 * The introduction, shown once on a fresh install.
 *
 * It exists because the things that make this app worth having are invisible on
 * the first screen: that two weeks of fares can be shown at once, that a
 * train's record of arriving on time sits next to its fare, that a round trip
 * is priced and booked as one, and that the checking continues while the app is
 * closed. People were finding the calendar and nothing else.
 *
 * Every panel shows the real thing rather than describing it - the grid panel
 * is built from the same tokens the fare grid uses, so it cannot drift into
 * illustrating a product we do not ship. Nothing here is a screenshot: a
 * screenshot goes stale, is wrong in the other theme, and cannot be read out.
 */

interface Step {
	key: string
	title: string
	/** One sentence, or nothing when the panel's own content carries it. */
	body?: string
	art: React.ReactNode
}

/**
 * A miniature of the fare grid, with its fares.
 *
 * The prices are the point. An empty colour grid says "we colour things in";
 * the same grid with figures in it says "a month of fares, and the cheap block
 * is here" - which is the one thing a person should remember about this app.
 *
 * The sample is fixed rather than random: it is shaped so a cheap run reads
 * mid-month, and a random one is as likely to show noise as a pattern.
 */
const GridArt = () => {
	// Exactly MAX_RANGE_DAYS cells: the panel above claims 14 days, so the
	// miniature may not draw a third week the real grid cannot fetch.
	const cells: Array<[number, 'cheap' | 'mid' | 'dear' | 'best']> = [
		[69, 'dear'], [64, 'dear'], [54, 'mid'], [49, 'mid'], [39, 'cheap'], [37, 'cheap'], [44, 'mid'],
		[47, 'mid'], [36, 'cheap'], [29, 'best'], [34, 'cheap'], [38, 'cheap'], [52, 'mid'], [66, 'dear'],
	]
	return (
		<div className="onb-grid" aria-hidden="true">
			{cells.map(([price, tier], index) => (
				<span key={index} className={`onb-cell is-${tier}`}>
					<span className="num">{price}</span>
				</span>
			))}
		</div>
	)
}

/**
 * A day's connections with price and historical reliability side by side.
 * The sample shows a real trade-off: the cheapest connection is not the most
 * reliable one.
 */
const DayArt = () => (
	<div className="onb-day" aria-hidden="true">
		{[
			{ time: '08:34', line: 'ICE 1601', price: '37,90', punctual: 39 },
			{ time: '12:04', line: 'ICE 693', price: '41,90', punctual: 78 },
			{ time: '17:34', line: 'IC 2049', price: '69,90', punctual: 81 },
		].map(row => (
			<div key={row.time} className="onb-day-row">
				<span className="onb-day-time num">{row.time}</span>
				<span className="onb-day-line">{row.line}</span>
				<span className="onb-day-punct">
					<span className="punct-bars">
						{[0, 1, 2, 3, 4].map(segment => (
							<span key={segment} className={segment < Math.round(row.punctual / 20) ? 'is-on' : ''} />
						))}
					</span>
					<span className="num">{row.punctual}&nbsp;%</span>
				</span>
				<span className="onb-day-price num">{row.price} &euro;</span>
			</div>
		))}
	</div>
)

/**
 * A round trip as the app prices it: two Sparpreise, one sum.
 *
 * The two fares and the total are the whole idea, so they are what the panel
 * draws. It mirrors the real trip panel's shape - outbound above return, total
 * to the right - so the screen the traveller reaches later is one they have
 * already seen.
 */
const TripArt = () => (
	<div className="onb-trip" aria-hidden="true">
		<div className="onb-trip-legs">
			<div className="onb-trip-leg">
				<OutboundIcon />
				<span>Fr, 11. Sep.</span>
				<span className="num">39,99 &euro;</span>
			</div>
			<div className="onb-trip-leg">
				<InboundIcon />
				<span>So, 13. Sep.</span>
				<span className="num">29,99 &euro;</span>
			</div>
		</div>
		<div className="onb-trip-total">
			<span className="onb-trip-label">Gesamt</span>
			<span className="onb-trip-value num">69,98 &euro;</span>
		</div>
	</div>
)

/**
 * A running journey as the Fahrten tab shows it: the next stop, its platform,
 * and the live delay - the three answers a person on a train actually needs.
 */
const LiveArt = () => (
	<div className="onb-live" aria-hidden="true">
		<div className="onb-live-head">
			<span className="onb-live-dot" />
			<span className="onb-live-route">Hamburg &rarr; Berlin</span>
			<strong className="onb-live-delay num">+6&nbsp;min</strong>
		</div>
		<div className="onb-live-next">
			<span className="onb-live-label">N&auml;chster Halt</span>
			<strong>Wittenberge</strong>
			<span className="num">09:58 &middot; Gleis 3</span>
		</div>
	</div>
)

/** One compact alert: route, condition and new fare in a single surface. */
const AlertArt = () => (
	<div className="onb-alert" aria-hidden="true">
		<div className="onb-toast">
			<BellIcon />
			<span className="onb-toast-text">
				<strong>Berlin &rarr; M&uuml;nchen</strong>
				<span className="onb-toast-sub">
					14. Okt. &middot; unter 39 &euro;
				</span>
			</span>
			<strong className="onb-toast-price num">37,90 &euro;</strong>
		</div>
	</div>
)

/*
 * Short panels. Each body adds one useful detail instead of repeating its
 * heading. The order follows the trip: compare connections, compare days, plan
 * both directions, follow the journey, set up price alerts - then who built
 * this, and last the one system ask.
 */
const STEPS: Step[] = [
	{
		key: 'decision',
		title: 'Zeit und Geld sparen',
		body: 'Vergleiche Preis, Fahrzeit und bisherige Zuverl\u00e4ssigkeit, bevor du buchst.',
		art: <DayArt />,
	},
	{
		key: 'calendar',
		title: `Preise f\u00fcr bis zu ${MAX_RANGE_DAYS} Tage vergleichen`,
		body: 'Jeder Tag zeigt den g\u00fcnstigsten gefundenen Sparpreis.',
		art: <GridArt />,
	},
	{
		key: 'trip',
		title: 'Hin- und R\u00fcckfahrt zusammen planen',
		body: 'Die App zeigt beide Verbindungen und ihren Gesamtpreis.',
		art: <TripArt />,
	},
	{
		key: 'journey',
		title: 'Fahrten begleiten',
		// "von selbst" answers the tester question the 2026-09 Begleitung design
		// is built around; "sch\u00e4tzt" and "m\u00f6gliche", because the DB entscheidet.
		body: 'Die App begleitet den Reisetag von selbst. Ab 60 Minuten sch\u00e4tzt sie die m\u00f6gliche Entsch\u00e4digung.',
		art: <LiveArt />,
	},
	{
		key: 'alert',
		// "jeder Preisrueckgang" would be a lie: watch-check.ts only alerts on a
		// new low, so a fare that falls 55 -> 52 after 50 was already announced
		// stays silent. "Neuer Tiefstpreis" is what the code actually does.
		title: 'Preisalarme einrichten',
		body: 'Neue Tiefstpreise erreichen dich per Mitteilung. Wann die App pr\u00fcft, bestimmt das System.',
		art: <AlertArt />,
	},
	{
		key: 'person',
		// Who built this is its own page: named person, no account, reachable by
		// mail - the expectation the Profil tab repeats. The system
		// setup no longer rides on it; that is the next page's one job.
		title: 'Von Max Ritter entwickelt',
		body: 'Bahnsparer braucht kein Konto. Dein Feedback erreicht mich direkt:',
		art: (
			<div className="onboarding-mark">
				<img className="wordmark-mark" src={markLight} alt="" aria-hidden="true" />
				<img className="wordmark-mark is-dark" src={markDark} alt="" aria-hidden="true" />
			</div>
		),
	},
	{
		key: 'setup',
		// The one step that asks for something. Its art slot carries the live
		// system rows rather than a drawing - real permission state, not a promise.
		title: 'Mitteilungen einrichten',
		// The timing rule ("Wann die App pr\u00fcft, bestimmt das System.") already
		// stands on the alert panel; repeating it here would cost the 100-character
		// body its one new fact.
		body: 'Preisalarme erreichen dich nur mit erlaubten Mitteilungen.',
		art: null,
	},
]

type SetupAction = 'done' | 'request-permission' | 'open-settings'

/** What the last page's primary button does, given the system state it shows. */
const setupAction = (setupFailed: boolean, permission: PermissionState, needsSettings: boolean): SetupAction => {
	if (setupFailed) {
		return 'done'
	}
	if (permission === 'prompt') {
		return 'request-permission'
	}
	return needsSettings ? 'open-settings' : 'done'
}

const SETUP_ACTION_LABELS: Record<SetupAction, string> = {
	'done': 'Los geht\u2019s',
	'request-permission': 'Mitteilungen erlauben',
	'open-settings': 'Systemeinstellungen \u00f6ffnen',
}

const backgroundNeedsSettings = (background: BackgroundStatus): boolean =>
	background.state === 'denied' || background.state === 'restricted'

// A desktop browser has neither the permission nor a background scheduler,
// so the setup page would show nothing and ask for nothing. The tour then
// ends on the person page rather than on a promise the platform cannot keep.
const tourSteps = (background: BackgroundStatus, permission: PermissionState): Step[] =>
	(background.platform === 'unsupported' && permission === 'unsupported'
		? STEPS.filter(one => one.key !== 'setup')
		: STEPS)

interface SetupCallbacks {
	onRequestPermission: () => Promise<PermissionState>
	onOpenSettings: () => Promise<boolean>
	onDone: () => void
}

/**
 * Runs the setup page's system action. Resolves true when the setup failed and
 * the page should offer to continue without it.
 */
const runSetupAction = async (action: SetupAction, {
	onRequestPermission, onOpenSettings, onDone,
}: SetupCallbacks): Promise<boolean> => {
	try {
		if (action === 'request-permission') {
			await onRequestPermission()
			return false
		}
		if (action === 'open-settings') {
			return !await onOpenSettings()
		}
		onDone()
		return false
	} catch {
		return true
	}
}

/** Busy and failure state of the setup page's primary action. */
const useSetupStep = (background: BackgroundStatus, permission: PermissionState, callbacks: SetupCallbacks) => {
	const { onRequestPermission, onOpenSettings, onDone } = callbacks
	const [busy, setBusy] = useState(false)
	const [failed, setFailed] = useState(false)
	const needsSettings = permission === 'denied' || backgroundNeedsSettings(background)
	const action = setupAction(failed, permission, needsSettings)

	const run = useCallback(async (): Promise<void> => {
		if (failed) {
			onDone()
			return
		}
		setBusy(true)
		const setupFailed = await runSetupAction(action, { onRequestPermission, onOpenSettings, onDone })
		if (setupFailed) {
			setFailed(true)
		}
		setBusy(false)
	}, [action, failed, onDone, onOpenSettings, onRequestPermission])

	return { busy, failed, label: SETUP_ACTION_LABELS[action], run }
}

// Escape leaves the tour the same way the skip button does. A modal that can
// only be dismissed by finding the right control is a trap on a phone with a
// hardware keyboard and for anyone using switch control.
const useEscapeToLeave = (onDone: () => void): void => {
	useEffect(() => {
		const onKey = (event: KeyboardEvent): void => {
			if (event.key === 'Escape') {
				onDone()
			}
		}
		globalThis.addEventListener('keydown', onKey)
		return () => globalThis.removeEventListener('keydown', onKey)
	}, [onDone])
}

const OnboardingFoot = ({ steps, index, busy, label, onNext }: {
	steps: Step[]
	index: number
	busy: boolean
	label: string
	onNext: () => void
}) => (
	<div className="onboarding-foot">
		<span className="onboarding-dots" aria-hidden="true">
			{steps.map((item, dot) => (
				<span key={item.key} className={dot === index ? 'is-current' : ''} />
			))}
		</span>
		<button
			type="button"
			className="is-primary"
			onClick={onNext}
			disabled={busy}
			aria-busy={busy}
		>
			{busy ? 'Wird ge\u00f6ffnet\u00a0\u2026' : label}
		</button>
	</div>
)

export const Onboarding = ({
	background, permission, onRequestPermission, onOpenSettings, onDone,
}: {
	background: BackgroundStatus
	permission: PermissionState
} & SetupCallbacks) => {
	const [index, setIndex] = useState(0)
	const panelRef = useRef<HTMLDivElement>(null)
	const steps = tourSteps(background, permission)
	const step = steps[index]
	const last = index === steps.length - 1
	const setup = useSetupStep(background, permission, { onRequestPermission, onOpenSettings, onDone })
	const runSetup = setup.run
	const setupArt = (
		<BackgroundSetup
			background={background}
			permission={permission}
			onRequestPermission={onRequestPermission}
			onOpenSettings={onOpenSettings}
			mode="onboarding"
		/>
	)

	const next = useCallback(async (): Promise<void> => {
		if (!last) {
			setIndex(current => current + 1)
			return
		}
		await runSetup()
	}, [last, runSetup])

	useEscapeToLeave(onDone)

	// Moving focus to the panel on each step is what makes a screen reader
	// announce the new heading; without it the tour is silent after the first
	// panel and the reader is left on a button labelled "Weiter".
	useEffect(() => {
		panelRef.current?.focus()
	}, [index])

	return (
		<div className="onboarding">
			<div
				className={`onboarding-panel${last ? ' is-setup' : ''}`}
				role="dialog"
				aria-modal="true"
				aria-labelledby="onb-title"
				tabIndex={-1}
				ref={panelRef}
			>
				{/*
				  * Skip sits at the top, out of the thumb's path, where every
				  * first-run flow on both platforms puts it. Underneath the primary
				  * button it was the last thing read and competed with it.
				  */}
				<div className="onboarding-top">
					<button type="button" className="link-button onboarding-skip" onClick={onDone}>
						{last ? 'Sp\u00e4ter' : <>&Uuml;berspringen</>}
					</button>
				</div>

				{/* The setup page's art is the live system state itself - the two
				  * rows the primary action below is about to change. */}
				<div className="onboarding-art">
					{step.key === 'setup' ? setupArt : step.art}
				</div>

				{/*
				  * No "Schritt 3 von 5" line above the heading. The dots below
				  * already carry progress, and an eyebrow over a heading is the
				  * one label the craft floor bans outright - it makes the heading
				  * share its moment with a number nobody needed.
				  */}
				<h2 id="onb-title" className="onboarding-title">{step.title}</h2>
				{step.body && <p className="onboarding-body">{step.body}</p>}

				{/* The body above ends on "entsteht:" - this is its answer. */}
				{step.key === 'person' && (
					<p className="onboarding-mail">
						<a href="mailto:mail@maxritter.net?subject=Bahnsparer%20Feedback">mail@maxritter.net</a>
					</p>
				)}

				{last && setup.failed && (
					<p className="onboarding-setup-error" role="alert">
						Die Einrichtung hat nicht funktioniert. Du kannst Bahnsparer trotzdem nutzen.
					</p>
				)}

				<OnboardingFoot
					steps={steps}
					index={index}
					busy={setup.busy}
					label={last ? setup.label : 'Weiter'}
					onNext={() => void next()}
				/>
			</div>
		</div>
	)
}
