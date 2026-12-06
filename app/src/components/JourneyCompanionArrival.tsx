// The destination tile (Ankunfts-Kachel, 2026-08 design): the arrival time is
// the largest number on the companion screen, everything else hangs below.

import type { ReactNode } from 'react'
import type { RunStop } from '../lib/db-vendo.js'
import { DELAY_25_MIN } from '../lib/fahrgastrechte.js'
import { delayLabel, formatClock } from '../lib/filters.js'
import type { JourneyProgress, JourneyTransfer, LegDelays } from '../lib/journey-track.js'
import type { Leg } from '../lib/types.js'
import { clockWithDelay } from './JourneyCompanionClock.js'
import {
	arrivalDelayLabel, DOT, type FinalFacts, isLate, platformOf,
} from './JourneyCompanionModel.js'
import type { Reroute } from './JourneyCompanionRoute.js'
import type { Reservation } from './JourneyCompanionStops.js'

/**
 * From this expected delay the arrival tile names the passenger-rights
 * threshold (8a, 2026-09-18). Below it the row would be noise on a journey
 * that is merely a little late.
 */
const RIGHTS_ROW_FROM_MIN = 30

export type ArrivalTileModel = {
	facts: FinalFacts
	/** The booked final train, the baseline for passenger rights. */
	bookedFinalLeg: Leg | undefined
	reachableArrival: string | null
	reachableDelayMin: number | null
	reroute: Reroute
	arrivalSource: string
	staleLive: boolean
	updatedAt: string | null
	liveArrivalBound: string | null
	progress: JourneyProgress
	delays: LegDelays[]
	urgentTransfer: JourneyTransfer | null
	boardingStop: RunStop | null
	firstLeg: Leg | null
	activeStop: RunStop | null
	activeReservation: Reservation | null
	rightsDelayMin: number | null
	riding: boolean
	/** The reachable connection has a long-distance train the bound Sparpreis does not cover. */
	reachableNeedsNewTicket?: boolean
}

/** The first time a stop has, in the order given, as HH:MM. */
const clockOf = (...isos: Array<string | null | undefined>): string | undefined =>
	isos.find(iso => iso !== null && iso !== undefined)?.slice(11, 16)

const ArrivalRow = ({ label, children }: { label: string, children: ReactNode }) => (
	<span className="jc-arrival-row">
		<span>{label}</span>
		<strong>{children}</strong>
	</span>
)

const StopRow = ({ label, name, time, delayMinutes, platform }: {
	label: string
	name: string
	time: string | undefined
	delayMinutes: number | null
	platform: string | null
}) => (
	<ArrivalRow label={label}>
		{name}
		{DOT}
		<span className="num">{time}</span>
		{isLate(delayMinutes) && <> (+{delayMinutes})</>}
		{platform ? <> {'\u00b7'} Gl. {platform}</> : null}
	</ArrivalRow>
)

/*
 * Before boarding the useful fact is YOUR stop - station, time
 * and platform. The device showed the train's own next stop
 * (10:09, somewhere up the line) while the traveller was waiting
 * in Ulm for 10:47. Riding, it is the next stop ahead.
 */
const CurrentStopRow = ({ model }: { model: ArrivalTileModel }) => {
	const { progress, boardingStop, firstLeg, activeStop } = model
	if (progress.phase === 'before') {
		if (!boardingStop || !firstLeg) {
			return null
		}
		return (
			<StopRow
				label="Dein erster Zug"
				name={firstLeg.from}
				time={clockOf(boardingStop.departureActual, boardingStop.departure, firstLeg.departure)}
				delayMinutes={boardingStop.delayMinutes}
				platform={platformOf(boardingStop) ?? firstLeg.fromPlatform}
			/>
		)
	}
	if (!activeStop) {
		return null
	}
	return (
		<StopRow
			label={'N\u00e4chster Halt'}
			name={activeStop.name}
			time={clockOf(activeStop.arrivalActual, activeStop.departureActual, activeStop.arrival, activeStop.departure)}
			delayMinutes={activeStop.delayMinutes}
			platform={platformOf(activeStop)}
		/>
	)
}

/*
 * Where you actually sit, from your own DB order (2026-09). Only for
 * the train being ridden or boarded, so a multi-leg booking never
 * shows another leg's seat.
 */
const SeatRow = ({ reservation }: { reservation: Reservation | null }) => {
	if (!reservation || !(reservation.coach || reservation.seats)) {
		return null
	}
	const { coach, seats } = reservation
	return (
		<ArrivalRow label="Dein Platz">
			{coach && <>Wagen {coach}</>}
			{coach && seats ? DOT : null}
			{seats}
		</ArrivalRow>
	)
}

const AdoptedTrainRow = ({ model }: { model: ArrivalTileModel }) => {
	const { adoptedLeg, rerouteIndex } = model.reroute
	if (!adoptedLeg || model.progress.activeLegIndex > rerouteIndex + 1) {
		return null
	}
	const platform = adoptedLeg.fromPlatformActual ?? adoptedLeg.fromPlatform
	return (
		<ArrivalRow label="Dein Zug">
			ab {adoptedLeg.from} {clockWithDelay(adoptedLeg.departure, model.delays[rerouteIndex + 1]?.departureDelayMin ?? 0)}
			{platform && (
				<> {'\u00b7'} Gl. {platform}</>
			)}
		</ArrivalRow>
	)
}

const ArrivalTime = ({ model, finalLeg, finalArrival, bookedArrival }: {
	model: ArrivalTileModel
	finalLeg: Leg
	finalArrival: string
	bookedArrival: string
}) => {
	if (model.reachableArrival) {
		/* The booked train is unreachable - strike its planned
		   arrival and read the next reachable connection. */
		return <><s className="jc-arrival-planned">{formatClock(bookedArrival)}</s> <span>{formatClock(model.reachableArrival)}</span></>
	}
	if (isLate(model.facts.destinationDelay)) {
		return <><s className="jc-arrival-planned">{formatClock(finalLeg.arrival)}</s> <span>{formatClock(finalArrival)}</span></>
	}
	return <span>{formatClock(finalArrival)}</span>
}

const ArrivalStatusLine = ({ model }: { model: ArrivalTileModel }) => {
	const { reachableArrival, reachableDelayMin } = model
	const { adoptedLeg } = model.reroute
	if (reachableArrival) {
		return (
			<>
				{isLate(reachableDelayMin) && <>+{reachableDelayMin} min {'\u00b7'} </>}
				{model.reachableNeedsNewTicket
					? <>n&auml;chste Verbindung braucht ein neues Ticket</>
					: <>&uuml;ber die n&auml;chste erreichbare Verbindung</>}
			</>
		)
	}
	return (
		<>
			{adoptedLeg && <>{adoptedLeg.line} {'\u00b7'} </>}
			{arrivalDelayLabel(model.facts.destinationDelay, model.riding)}
		</>
	)
}

/** The live tile's own content, below its label: time, status and the rows that matter now. */
const LiveArrival = ({ model, finalLeg, finalArrival, bookedArrival }: {
	model: ArrivalTileModel
	finalLeg: Leg
	finalArrival: string
	bookedArrival: string
}) => {
	const { reachableArrival, reroute, facts, urgentTransfer } = model
	const expectsAlternative = Boolean(reachableArrival) || reroute.rerouted
	return (
		<>
			<span className="jc-arrival-label">
				{expectsAlternative
					? 'Voraussichtlich am Ziel'
					: model.arrivalSource}
				{DOT}{facts.finalDestination}
			</span>
			<strong className="jc-arrival-time num">
				<ArrivalTime model={model} finalLeg={finalLeg} finalArrival={finalArrival} bookedArrival={bookedArrival} />
			</strong>
			<span className="jc-arrival-status-line">
				<ArrivalStatusLine model={model} />
			</span>
			{model.staleLive && facts.hasLiveArrival && <span className="jc-arrival-note jc-arrival-freshness">Letzter Stand {model.updatedAt} &middot; Aktualisierung fehlt</span>}
			{/* The model's planning bound as its own row (2026-08 design).
			    It is a bound around DB's time for the BOOKED train, so it
			    goes quiet while the tile reads the reachable alternative.
			    It never reaches an alarm. */}
			{model.liveArrivalBound && !reachableArrival && (
				<span className="jc-arrival-row">
					<span>Planung mit Zeitreserve</span>
					<strong>9 von 10 Fahrten bis <span className="num">{model.liveArrivalBound}</span></strong>
				</span>
			)}
			{reroute.rerouted && model.bookedFinalLeg && (
				<ArrivalRow label="Gebuchte Ankunft">
					<span className="num">{formatClock(model.bookedFinalLeg.arrival)}</span>
					{DOT}bleibt Grundlage f&uuml;r Fahrgastrechte
				</ArrivalRow>
			)}
			{reroute.rerouted && <AdoptedTrainRow model={model} />}
			{reachableArrival && urgentTransfer && (
				<ArrivalRow label={`Anschluss in ${urgentTransfer.station}`}>nach aktuellem Stand nicht erreichbar</ArrivalRow>
			)}
			{!reachableArrival && <CurrentStopRow model={model} />}
			<SeatRow reservation={model.activeReservation} />
		</>
	)
}

const CancelledArrival = ({ destination }: { destination: string }) => (
	<>
		<span className="jc-arrival-label">Am Ziel &middot; {destination}</span>
		<strong className="jc-arrival-status">Ankunft entf&auml;llt</strong>
		<span className="jc-arrival-note">Pr&uuml;fe die Hinweise und eine alternative Verbindung.</span>
	</>
)

/*
 * The question everyone on a late train asks, answered plainly
 * (8a): how late, and from when a claim becomes possible. Last in
 * the tile - the connection and the seat decide what to do now,
 * this only says what may follow. No colour and no amount: the
 * estimate belongs to the recorded arrival (F7). Quiet below half
 * an hour.
 */
const RightsRow = ({ delayMin }: { delayMin: number | null }) => {
	if (delayMin === null || delayMin < RIGHTS_ROW_FROM_MIN) {
		return null
	}
	return (
		<ArrivalRow label="Fahrgastrechte">
			<span className="num">+{delayLabel(delayMin)}</span>
			{DOT}{`ab ${DELAY_25_MIN} min am Ziel m\u00f6glich`}
		</ArrivalRow>
	)
}

const arrivalGroupLabel = (model: ArrivalTileModel): string => {
	const destination = model.facts.finalDestination
	if (model.facts.finalCancelled) {
		return `Ankunft in ${destination} entf\u00e4llt`
	}
	if (model.reachableArrival || model.reroute.rerouted) {
		return `Voraussichtliche Ankunft in ${destination}`
	}
	return `${model.arrivalSource} in ${destination}`
}

/**
 * The destination stays first so the screen answers the journey's
 * main question before the next stop and any urgent action.
 */
export const ArrivalTile = ({ model }: { model: ArrivalTileModel }) => {
	const { finalArrival, finalLeg, finalCancelled } = model.facts
	if (!finalArrival || !finalLeg) {
		return null
	}
	const bookedArrival = (model.bookedFinalLeg ?? finalLeg).arrival
	return (
		<div
			className={`jc-arrival${finalCancelled ? ' is-cancelled' : ''}`}
			role="group"
			aria-label={arrivalGroupLabel(model)}
			aria-live="polite"
		>
			{finalCancelled
				? <CancelledArrival destination={model.facts.finalDestination} />
				: <LiveArrival model={model} finalLeg={finalLeg} finalArrival={finalArrival} bookedArrival={bookedArrival} />}
			<RightsRow delayMin={model.rightsDelayMin} />
		</div>
	)
}
