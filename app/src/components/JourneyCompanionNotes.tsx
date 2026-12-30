// The companion's notices and status lines: what the app does by itself, the
// progress strip, cancellations, an adopted alternative and the live footer.

import { isZugbindungLifted } from '../lib/live-trip.js'
import type { RescueResult } from '../lib/rescue.js'
import type { Leg } from '../lib/types.js'
import type { Async } from './JourneyCompanionClock.js'
import { isLate } from './JourneyCompanionModel.js'
import type { ProgressStop } from './JourneyCompanionStops.js'
import { AlertIcon, InfoIcon } from './Icons.js'

const SEARCHING = 'Suche \u2026'

const classNames = (...parts: Array<string | false>): string => parts.filter(Boolean).join(' ')

/*
 * The answer to "muss ich noch etwas tun?" said where the travel day
 * starts: nothing - the app follows by itself (2a, 2026-09 design).
 */
export const AutoNote = ({ canNotify }: { canNotify: boolean }) => (
	<p className="caption jc-auto-note">
		<span className="journey-live-dot" aria-hidden="true" />
		<span>
			{canNotify
				? 'Bahnsparer begleitet von selbst und meldet sich bei Versp\u00e4tung oder Ausfall \u2013 auch im Hintergrund.'
				: 'Bahnsparer zeigt hier Live-Zeiten, sobald DB sie liefert.'}
		</span>
	</p>
)

export const ProgressStrip = ({ stops }: { stops: ProgressStop[] }) => {
	const last = stops.at(-1)
	if (stops.length < 3 || last === undefined) {
		return null
	}
	const current = stops.find(one => one.current)
	return (
		<div
			className="jc-progress"
			role="group"
			aria-label={`Halt ${stops.findIndex(one => one.current) + 1} von ${stops.length}`}
		>
			<div className="jc-progress-track" aria-hidden="true">
				{stops.map((stop, index) => (
					<span key={`${stop.name}-${index}`} className="jc-progress-cell">
						{index > 0 && <span className={classNames('jc-progress-line', (stop.passed || stop.current) && 'is-done')} />}
						<span
							className={classNames(
								'jc-progress-dot',
								stop.passed && 'is-passed',
								stop.current && 'is-current',
								index === stops.length - 1 && 'is-last',
							)}
						/>
					</span>
				))}
			</div>
			<div className="jc-progress-labels">
				<span className="caption">{stops[0].name}</span>
				{current && (
					<strong className="caption">{current.name}</strong>
				)}
				<span className="caption">{last.name}</span>
			</div>
		</div>
	)
}

export const CancelNotice = ({ finalLeg, rescue, onSearch }: {
	finalLeg: Leg
	rescue: Async<RescueResult> | undefined
	onSearch: () => void
}) => (
	<>
		<p className="notice is-warn">
			<AlertIcon /> {finalLeg.line} f&auml;llt zwischen {finalLeg.from} und {finalLeg.to} aus.
		</p>
		{rescue?.kind !== 'done' && (
			<button
				type="button"
				className="book"
				disabled={rescue?.kind === 'loading'}
				onClick={onSearch}
			>
				{rescue?.kind === 'loading' ? SEARCHING : 'Erreichbare Alternative suchen'}
			</button>
		)}
	</>
)

export const AdoptedCard = ({ adoptedLeg, rescue, canRepick, onRepick }: {
	adoptedLeg: Leg
	rescue: Async<RescueResult> | undefined
	canRepick: boolean
	onRepick: () => void
}) => (
	<section className="card jc-adopted">
		<strong>Deine Fahrt folgt jetzt {adoptedLeg.line}</strong>
		<p className="caption">
				Zeiten, Gleise und Erinnerung folgen dieser Verbindung. Ticketg&uuml;ltigkeit entscheidet DB.
		</p>
		{canRepick && (
			<button
				type="button"
				className="book is-quiet"
				disabled={rescue?.kind === 'loading'}
				onClick={onRepick}
			>
				{rescue?.kind === 'loading' ? SEARCHING : 'Andere Alternative w\u00e4hlen'}
			</button>
		)}
	</section>
)

export const DelayNotice = ({ canNotify }: { canNotify: boolean }) => (
	<p className="notice">
		<InfoIcon />
		{canNotify
			? <>Ab +5 min meldet sich Bahnsparer von selbst &ndash; auch im Hintergrund.</>
			: <>Ab +5 min zeigt Bahnsparer die &Auml;nderung hier.</>}
	</p>
)

/*
 * The missed transfer card already answers the ticket question
 * inline, so the notice would say it twice.
 */
export const ZugbindungNotice = ({ destinationDelay, missedTransfer, separateTickets = false }: {
	destinationDelay: number | null
	missedTransfer: boolean
	/** A missed change after a feeder the late train's ticket did not cover: no lift to promise. */
	separateTickets?: boolean
}) => {
	if (!isZugbindungLifted(destinationDelay) || missedTransfer || separateTickets) {
		return null
	}
	return (
		<p className="notice is-warn">
			<AlertIcon />
			<span>
				<strong>Zugbindung voraussichtlich aufgehoben.</strong>{' '}
				Mit zuggebundenem Ticket ist dann eine andere Verbindung m&ouml;glich.
			</span>
		</p>
	)
}

/** Whether the delay notice applies: late, not cancelled, not yet there. */
export const showsDelayNotice = (destinationDelay: number | null, finalCancelled: boolean, arrived: boolean): boolean =>
	isLate(destinationDelay) && !finalCancelled && !arrived

const NoLiveYet = ({ nearTerm }: { nearTerm: boolean }) => (
	/*
	 * Never blame DB for a question the app did not ask. The
	 * departure board only reaches about an hour ahead
	 * (measured 2026-09-01), so further out the honest
	 * sentence names when live times start.
	 */
	<p className="caption jc-note">
		{nearTerm
			? <>F&uuml;r diesen Zug liegen bei DB noch keine Live-Daten vor. Die App pr&uuml;ft alle 30&#8239;s erneut.</>
			: <>Live-Zeiten erscheinen etwa eine Stunde vor der Abfahrt. Bis dahin gilt der Fahrplan.</>}
	</p>
)

/** The footer: how fresh the live data is, or why there is none yet. */
export const LiveNote = ({ updatedAt, liveAnswered, refreshed, nearTerm }: {
	updatedAt: string | null
	liveAnswered: boolean
	refreshed: boolean
	nearTerm: boolean
}) => {
	if (updatedAt && !liveAnswered) {
		return <p className="caption jc-note">Keine neuen Live-Daten &middot; letzter Stand {updatedAt}.</p>
	}
	if (updatedAt) {
		return (
			<p className="caption jc-note">
					Stand {updatedAt} &middot; {nearTerm ? <>alle 30&#8239;s</> : <>alle 5 Minuten</>}
					{' \u00b7 '}DB-Live-Zeiten ohne Gew&auml;hr {'\u00b7'} Ankunft danach erfasst
			</p>
		)
	}
	if (refreshed) {
		return <NoLiveYet nearTerm={nearTerm} />
	}
	return <p className="caption jc-note">Live-Daten werden geladen &hellip;</p>
}
