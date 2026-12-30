// The companion's head, its tools (map, share, reminder, seat, route) and the
// stops still ahead.

import { ARRIVAL_REMINDER_MINUTES, type ArrivalReminderMinutes } from '../lib/arrival-reminder.js'
import type { TrainRun } from '../lib/db-vendo.js'
import { arrivalAlarmAt } from '../lib/live-trip.js'
import type { Leg } from '../lib/types.js'
import type { CoachSequence } from '../lib/wagenreihung.js'
import { clockWithDelay, hhmm } from './JourneyCompanionClock.js'
import type { NextStop } from './JourneyCompanionStops.js'
import { WagonCard } from './JourneyCompanionWagons.js'
import { BellIcon, ChevronIcon, CloseIcon, MapIcon, SeatIcon, ShareIcon } from './Icons.js'
import { RouteMap } from './RouteMap.js'
import { Sheet } from './Sheet.js'

const ARROW = ' \u2192 '

const HeadMeta = ({ firstLeg, finalLeg, lines, adoptedLeg }: {
	firstLeg: Leg
	finalLeg: Leg
	lines: string[]
	adoptedLeg: Leg | null
}) => (
	<p className="caption jc-head-meta">
		{adoptedLeg
			? (
				<>
					jetzt &uuml;ber {lines.map((line, index) => (
						<span key={line}>
							{index > 0 && ARROW}
							{line === adoptedLeg.line ? <strong>{line}</strong> : line}
						</span>
					))}
				</>
			)
			: (
				<>
					<span className="num">{hhmm(firstLeg.departure)}&ndash;{hhmm(finalLeg.arrival)}</span> Uhr
					{lines.length > 0 && <> &middot; {lines.join(ARROW)}</>}
				</>
			)}
	</p>
)

export const CompanionHeader = ({ status, rerouted, route, firstLeg, finalLeg, lines, adoptedLeg, inline, onClose }: {
	status: string
	rerouted: boolean
	route: string
	firstLeg: Leg | null
	finalLeg: Leg | undefined
	lines: string[]
	adoptedLeg: Leg | null
	/** Inline in Fahrten the head collapses the card (chevron); in an overlay it closes it (cross). */
	inline: boolean
	onClose: () => void
}) => (
	<header className="run-head">
		<div className="jc-head-copy">
			<p className="journey-live-label caption">
				<span className="journey-live-dot" aria-hidden="true" />
				{status}
				{rerouted && <> {'\u00b7'} Alternative aktiv</>}
			</p>
			<h2>{route}</h2>
			{firstLeg && finalLeg && (
				<HeadMeta firstLeg={firstLeg} finalLeg={finalLeg} lines={lines} adoptedLeg={rerouted ? adoptedLeg : null} />
			)}
		</div>
		<button
			type="button"
			className="icon-button"
			aria-label={inline ? 'Zuklappen' : 'Schlie\u00dfen'}
			onClick={onClose}
		>
			{inline ? <ChevronIcon up /> : <CloseIcon />}
		</button>
	</header>
)

export const ReminderControl = ({ description, onOpen }: { description: string, onOpen: () => void }) => (
	<button className="jc-reminder-control" type="button" aria-label={`Ausstiegserinnerung ${description}`} onClick={onOpen}>
		<BellIcon /><span><strong>{'Ausstiegs\u00aderinnerung'}</strong>{' '}<span className="caption" aria-live="polite">
			{description}
		</span></span><ChevronIcon />
	</button>
)

export const ReminderSheet = ({ open, lead, finalArrival, alarmOn, hint, onChoose, onToggle, onClose }: {
	open: boolean
	lead: ArrivalReminderMinutes
	finalArrival: string | null
	alarmOn: boolean
	hint: string | null
	onChoose: (minutes: ArrivalReminderMinutes) => void
	onToggle: () => void
	onClose: () => void
}) => {
	const toggleLabel = alarmOn ? 'Erinnerung ausschalten' : 'Erinnerung einschalten'
	return (
		<Sheet open={open} title="Erinnerung vor Ankunft" close="done" onClose={onClose}>
			<div className="jc-reminder-settings">
				{ARRIVAL_REMINDER_MINUTES.map(minutes => (
					<button
						type="button"
						key={minutes}
						className={`jc-reminder-choice${lead === minutes ? ' is-selected' : ''}`}
						aria-pressed={lead === minutes}
						disabled={arrivalAlarmAt(finalArrival, minutes, Date.now()) === null}
						onClick={() => onChoose(minutes)}
					>
						{minutes} Minuten vor Ankunft
					</button>
				))}
				<button type="button" aria-label={toggleLabel} onClick={onToggle}>
					{toggleLabel}
				</button>
				{hint && <p className="notice">{hint}</p>}
			</div>
		</Sheet>
	)
}

export const LocationRow = ({ run, label, onOpenMap }: {
	run: TrainRun | null
	label: string | null
	onOpenMap: (run: TrainRun) => void
}) => {
	if (!run) {
		return null
	}
	return (
		<div className="jc-location">
			{label && <strong>{label}</strong>}
			<button type="button" className="jc-tool-button" onClick={() => onOpenMap(run)}>
				<MapIcon />Meinen Zug auf der Karte ansehen
			</button>
		</div>
	)
}

export const ToolActions = ({ canShare, shareLabel, onShare, onClose }: {
	canShare: boolean
	shareLabel: string
	onShare: () => void
	onClose: () => void
}) => (
	<div className="jc-tool-actions">
		{canShare && <button type="button" className="jc-tool-button" aria-live="polite" onClick={onShare}>
			<ShareIcon />{shareLabel}
		</button>}
		<button type="button" className="jc-tool-button" onClick={onClose}><ChevronIcon up />Einklappen</button>
	</div>
)

export const NextStopsCard = ({ stops }: { stops: NextStop[] }) => {
	if (stops.length === 0) {
		return null
	}
	return (
		<section className="card jc-stops" aria-label="N&auml;chste Halte">
			<strong>N&auml;chste Halte</strong>
			<ul>
				{stops.map((stop, index) => (
					<li key={`${stop.name}-${index}`}>
						<span>{stop.name}</span>
						<span className="caption">
							{stop.iso ? clockWithDelay(stop.iso, stop.delay) : null}
							{stop.platform && <> {'\u00b7'} Gl. {stop.platform}</>}
						</span>
					</li>
				))}
			</ul>
		</section>
	)
}

export const SeatDisclosure = ({ reservationLabel, sequence, boardingLeg, firstClass }: {
	reservationLabel: string | null
	sequence: CoachSequence | null
	boardingLeg: Leg | null
	firstClass: boolean
}) => {
	const wagons = sequence && boardingLeg ? { sequence, line: boardingLeg.line } : null
	if (!wagons && !reservationLabel) {
		return null
	}
	return (
		<details className="jc-tool-disclosure">
			<summary><SeatIcon /><strong>Wagenreihung und Platz</strong><ChevronIcon /></summary>
			{reservationLabel && <p className="jc-tool-content">{reservationLabel}</p>}
			{wagons && <WagonCard sequence={wagons.sequence} line={wagons.line} firstClass={firstClass} />}
		</details>
	)
}

export const RouteDisclosure = ({ run, currentIndex }: { run: TrainRun | null, currentIndex: number | undefined }) => run && (
	<details className="jc-tool-disclosure jc-route-disclosure">
		<summary>
			<MapIcon /><strong className="is-closed">{'Strecken\u00adverlauf anzeigen'}</strong>
			<strong className="is-open">{'Strecken\u00adverlauf ausblenden'}</strong><ChevronIcon />
		</summary>
		<RouteMap run={run} currentIndex={currentIndex} />
	</details>
)
