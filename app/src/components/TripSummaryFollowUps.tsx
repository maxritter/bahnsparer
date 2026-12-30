import { useState, type ReactNode, type SubmitEvent } from 'react'
import { parseFareDraft, searchFareOf, trackingKey } from '../lib/journeys.js'
import { shortDate } from '../lib/labels.js'
import type { Connection } from '../lib/types.js'
import { NamedDayWatchSwitch } from './WatchCta.js'
import { LABELS, type SummaryLeg } from './TripSummaryShared.js'

export interface TrackingChoice {
	leg: SummaryLeg
	connection: Connection
}

export interface TrackingCallbacks {
	onTrackJourney?: (connection: Connection) => void
	onUntrackJourney?: (connection: Connection) => void
	onTrackedFare?: (connection: Connection, fare: number) => void
	trackedKeys: string[]
}

const validFare = (parsed: number | null): parsed is number =>
	parsed !== null && Number.isFinite(parsed) && parsed > 0

// The quiet fare questions for just-tracked connections without a usable
// price, asked one at a time and set ONLY by the switch, so a summary
// reopened later never asks again - "einmal und leise" is the contract.
const useFareAsks = (onTrackedFare: TrackingCallbacks['onTrackedFare']) => {
	const [fareAsks, setFareAsks] = useState<TrackingChoice[]>([])
	const [fareDraft, setFareDraft] = useState('')
	const [fareError, setFareError] = useState<string | null>(null)
	const fareAsk = fareAsks[0] ?? null
	const askFares = (asks: TrackingChoice[]): void => {
		setFareDraft('')
		setFareError(null)
		setFareAsks(asks)
	}
	const nextFareAsk = (): void => {
		setFareAsks(current => current.slice(1))
		setFareDraft('')
		setFareError(null)
	}
	const submitFare = (event: SubmitEvent<HTMLFormElement>): void => {
		event.preventDefault()
		const parsed = parseFareDraft(fareDraft)
		if (!validFare(parsed)) {
			setFareError('Gib einen Fahrpreis gr\u00f6\u00dfer als 0 Euro ein.')
			return
		}
		if (fareAsk && onTrackedFare) {
			onTrackedFare(fareAsk.connection, parsed)
		}
		nextFareAsk()
	}
	return { fareAsk, fareDraft, setFareDraft, fareError, askFares, nextFareAsk, submitFare }
}

/**
 * Track every choice not tracked yet, and return the ones whose fare the
 * search did not know. The one quiet moment to ask: the price just left the
 * traveller's hand, and trackJourney stored null for it.
 */
const trackChoices = (
	choices: TrackingChoice[],
	isTracked: (connection: Connection) => boolean,
	{ onTrackJourney, onTrackedFare }: TrackingCallbacks,
): TrackingChoice[] => {
	const fresh = choices.filter(choice => !isTracked(choice.connection))
	for (const choice of fresh) {
		onTrackJourney?.(choice.connection)
	}
	return onTrackedFare ? fresh.filter(choice => searchFareOf(choice.connection) === null) : []
}

/**
 * The one switch that starts recording (2026-09 design, 2b): every chosen
 * connection at once, each asked for its fare afterwards when the search
 * knew none. A journey recorded HERE, in this session, comes back off with
 * the switch (Entwurf E2, 2026-09-07); one that existed before the summary
 * opened stays on and is removed under Fahrten, where its record lives.
 */
const useTripTracking = (choices: TrackingChoice[], callbacks: TrackingCallbacks) => {
	const { onUntrackJourney, trackedKeys } = callbacks
	/** Set the moment the switch tracks, so it reads on before `trackedKeys` catches up. */
	const [trackedNow, setTrackedNow] = useState(false)
	const fares = useFareAsks(callbacks.onTrackedFare)

	const isTracked = (connection: Connection): boolean =>
		trackedKeys.includes(trackingKey(connection) ?? '')
	const allTracked = trackedNow ||
		(choices.length > 0 && choices.every(choice => isTracked(choice.connection)))
	const undoableTracking = trackedNow && onUntrackJourney !== undefined
	const untrackAll = (): void => {
		if (!undoableTracking) {
			return
		}
		for (const choice of choices) {
			onUntrackJourney(choice.connection)
		}
		fares.askFares([])
		setTrackedNow(false)
	}
	const trackAll = (): void => {
		if (allTracked) {
			return
		}
		fares.askFares(trackChoices(choices, isTracked, callbacks))
		setTrackedNow(true)
	}
	return { ...fares, allTracked, undoableTracking, trackAll, untrackAll }
}

type Tracking = ReturnType<typeof useTripTracking>

const FareAsk = ({ ask, roundTrip, tracking }: { ask: TrackingChoice, roundTrip: boolean, tracking: Tracking }) => (
	<form className="journey-fare-editor trip-fare-ask" onSubmit={tracking.submitFare}>
		{roundTrip && (
			<p className="caption trip-fare-leg">
				<strong>{LABELS[ask.leg.key]}</strong> {'\u00b7'} {shortDate(ask.leg.isoDay)}
			</p>
		)}
		<label className="claim-fare">
			<span>Fahrpreis f&uuml;r diese Fahrt</span>
			<span className="claim-money">
				<input
					type="text"
					inputMode="decimal"
					value={tracking.fareDraft}
					aria-invalid={tracking.fareError !== null}
					placeholder="z. B. 89,90"
					onChange={event => tracking.setFareDraft(event.target.value)}
				/>
				<span className="claim-currency" aria-hidden="true">&euro;</span>
			</span>
		</label>
		<p className="caption claim-hint">
			F&uuml;r Fahrgastrechte. Bei Hin- und R&uuml;ckfahrt auf einem Ticket die H&auml;lfte eintragen.
		</p>
		{tracking.fareError && <p className="error" role="alert">{tracking.fareError}</p>}
		<div className="journey-fare-actions">
			<button type="submit" className="is-primary">Speichern</button>
			<button type="button" className="text-action" onClick={tracking.nextFareAsk}>
				Sp&auml;ter
			</button>
		</div>
	</form>
)

const TrackSwitch = ({ id, count, tracking }: { id: string, count: number, tracking: Tracking }) => {
	const plural = count > 1
	return (
		<div className="switch-row">
			<input
				type="checkbox"
				id={`${id}-track`}
				checked={tracking.allTracked}
				disabled={tracking.allTracked && !tracking.undoableTracking}
				aria-describedby={`${id}-track-note`}
				onChange={tracking.allTracked ? tracking.untrackAll : tracking.trackAll}
			/>
			<span className="switch-row-copy">
				<label htmlFor={`${id}-track`}>
					{plural ? 'Fahrten verfolgen' : 'Fahrt verfolgen'}
				</label>
				<span className="caption">
					<span id={`${id}-track-note`}>
						{tracking.undoableTracking
							? <>{plural ? 'Werden verfolgt' : 'Wird verfolgt'} {'\u00b7'} in Fahrten</>
							: <>Speichert unter Fahrten: Live-Zeiten, Gleise, Entsch&auml;digung</>}
					</span>
					{tracking.undoableTracking && (
						<>
							{' \u00b7 '}
							<button type="button" className="link-button caption" onClick={tracking.untrackAll}>
								R&uuml;ckg&auml;ngig
							</button>
						</>
					)}
				</span>
			</span>
		</div>
	)
}

/**
 * What happens after the booking (2026-09 design, 2b): one switch row
 * for recording the ride, one for watching the chosen days' prices,
 * each with a single line under its label. The watch row is the
 * `NamedDayWatch` the flow hands in, drawn in its switch layout.
 */
export const TripFollowUps = ({ id, choices, callbacks, roundTrip, returnedFromBooking, watchOffer }: {
	id: string
	choices: TrackingChoice[]
	callbacks: TrackingCallbacks
	roundTrip: boolean
	returnedFromBooking: boolean
	watchOffer?: ReactNode
}) => {
	const tracking = useTripTracking(choices, callbacks)
	const canTrack = callbacks.onTrackJourney !== undefined && choices.length > 0
	if (!watchOffer && !canTrack) {
		return null
	}
	return (
		<fieldset
			className={returnedFromBooking ? 'card trip-next-actions is-returned' : 'card trip-next-actions'}
			aria-labelledby={`${id}-next`}
		>
			<h3 id={`${id}-next`} className="trip-next-title">Nach dem Buchen</h3>
			{returnedFromBooking && canTrack && !tracking.allTracked && (
				<p className="caption trip-returned" role="status">
					<strong>Gebucht?</strong> Dann begleitet Bahnsparer den Reisetag von selbst.
				</p>
			)}
			{canTrack && <TrackSwitch id={id} count={choices.length} tracking={tracking} />}
			{callbacks.onTrackedFare && tracking.fareAsk && (
				<FareAsk ask={tracking.fareAsk} roundTrip={roundTrip} tracking={tracking} />
			)}
			{watchOffer && (
				<NamedDayWatchSwitch.Provider value={true}>{watchOffer}</NamedDayWatchSwitch.Provider>
			)}
		</fieldset>
	)
}
