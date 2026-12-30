// Live journey companion: the whole chosen multi-leg trip on one screen, with
// the transfer windows between trains and how at risk each one is. It shows the
// planned journey always, and - when the trip is near-term enough for its trains
// to be on the departure board - enhances each leg with live delays, so a
// tightening transfer turns amber before it is missed. The maths is in
// journey-track.ts / journey-resolve.ts; this is the screen and the poll loop.
//
// The screen follows the Ankunfts-Kachel principle (2026-08 design): the
// destination time is the largest number on it, everything else hangs below.

import { useEffect, useState, type ReactNode } from 'react'
import type { TrainRun, VendoApi } from '../lib/db-vendo.js'
import type { DbApi } from '../lib/db-api.js'
import type { Connection, FareOptions, Leg } from '../lib/types.js'
import type { WagenreihungApi } from '../lib/wagenreihung.js'
import { arrivalAlarmAt } from '../lib/live-trip.js'
import type { JourneyTransfer } from '../lib/journey-track.js'
import { isPaidLongDistanceLeg, missedChangeTicket, type MissedChangeTicket } from '../lib/separate-tickets.js'
import { shareButtonLabel } from '../lib/share.js'
import { useAppLocale } from '../lib/i18n.js'
import { ArrivalTile } from './JourneyCompanionArrival.js'
import { useArrivalShare, useCompanionBack, useLegsReset, useLiveArrivalReport } from './JourneyCompanionEffects.js'
import { useCoachSequence, useJourneyLive, useScoreSource, useTrainMapPreload } from './JourneyCompanionHooks.js'
import {
	activeTrainOf, headOf, locationOf, mapRunOf, missedRescueOf, progressStripOf, reminderDescriptionOf, showsAutoNoteFor,
	showsReminderControl, staleLiveOf, useLiveArrivalBound, useScorer, useTransfers,
} from './JourneyCompanionJourney.js'
import { CompanionTransferCard, LegsDisclosure } from './JourneyCompanionLegs.js'
import {
	alarmBodyOf, arrivalOutlookOf, arrivalSourceOf, finalFactsOf, stopOf,
} from './JourneyCompanionModel.js'
import { AutoNote, DelayNotice, LiveNote, ProgressStrip, showsDelayNotice, ZugbindungNotice } from './JourneyCompanionNotes.js'
import { useArrivalReminder } from './JourneyCompanionReminder.js'
import { RescueSection, useRescues } from './JourneyCompanionRescue.js'
import {
	companionStatusOf, followedOptionOf, listingOf, reachableOptionOf, rerouteOf,
} from './JourneyCompanionRoute.js'
import {
	nextStopsOf, reservationLabelOf, type Reservation,
} from './JourneyCompanionStops.js'
import {
	CompanionHeader, LocationRow, NextStopsCard, ReminderControl, ReminderSheet, RouteDisclosure, SeatDisclosure,
	ToolActions,
} from './JourneyCompanionTools.js'
import { JourneyTrainMapView } from './JourneyTrainMapView.js'

/** Inside this horizon the departure board can still carry the train. */
const NEAR_TERM_MS = 3 * 60 * 60_000
/**
 * Beyond the board, the connection search still answers "when do I arrive".
 * Measured 2026-09-01: realtime is published several hours ahead, so the whole
 * travel day is worth polling - slowly.
 */
const LIVE_TERM_MS = 14 * 60 * 60_000

type MapSelection = { index: number, run: TrainRun, receivedAt: number | null }

const msUntilDeparture = (legs: Leg[]): number =>
	legs.length > 0 ? new Date(legs[0].departure).getTime() - Date.now() : Number.POSITIVE_INFINITY

export const JourneyCompanionView = ({
	legs, bookedLegs, vendoApi, wagenreihungApi, api, options, title, native = false, notificationsBlocked = false,
	onClose, onTakeAlternative, inline = false, onLiveArrival, reservations, onRegisterBack, journeyId,
	deutschlandTicketForAll = false,
}: {
	legs: Leg[]
	/** The route as booked, once `legs` follows an adopted alternative (F10). */
	bookedLegs?: Leg[]
	vendoApi: VendoApi
	/** Carriage order for the train the traveller is about to board. */
	wagenreihungApi?: WagenreihungApi
	/** Fare API, for the connection-rescue search from an at-risk transfer. */
	api: DbApi
	options: FareOptions
	title: string
	/** Android or iOS: the only platforms with local notifications. */
	native?: boolean
	/** True when OS notification permission is not granted on native, so no background alert may be promised. */
	notificationsBlocked?: boolean
	onClose: () => void
	/** Hosted in the Fahrten list card, not in an overlay: the head collapses with a chevron, not a cross. */
	inline?: boolean
	onTakeAlternative?: (transferIndex: number, connection: Connection) => void
	/** Reports the current live arrival, so the collapsed card can keep it (3a). */
	onLiveArrival?: (arrival: string, delayMin: number | null) => void
	/**
	 * Reserved coach and seat per leg, from the traveller's own DB order.
	 * Aligned to `legs`; a missing entry means unknown, not "no reservation".
	 */
	reservations?: ReadonlyArray<Reservation | null | undefined>
	/** Let Android Back leave the map/settings before collapsing the journey. */
	onRegisterBack?: (handler: (() => boolean) | null) => void
	/** The lead-time choice belongs to the trip, including an adopted train. */
	journeyId?: string
	/**
	 * Every traveller saved this trip with a Deutschlandticket. Proof for the
	 * "Sparpreis bleibt gebunden" verdict after a late feeder; the current
	 * profile is not proof for a trip booked earlier.
	 */
	deutschlandTicketForAll?: boolean
}) => {
	const locale = useAppLocale()
	const canNotify = native && !notificationsBlocked
	const msToDeparture = msUntilDeparture(legs)
	const nearTerm = msToDeparture < NEAR_TERM_MS
	/** Worth asking at all - by board when near, by search when further out. */
	const liveTerm = msToDeparture < LIVE_TERM_MS
	const [mapSelection, setMapSelection] = useState<MapSelection | null>(null)
	const [alarmSheetOpen, setAlarmSheetOpen] = useState(false)
	const source = useScoreSource()
	const live = useJourneyLive({ vendoApi, legs, api, options, nearTerm, liveTerm })
	const { delays, runs, runReceivedAt } = live
	const { rescues, runRescue, reset: resetRescues } = useRescues({ legs, delays, api, options })
	useLegsReset(legs, () => {
		live.reset()
		setMapSelection(null)
		resetRescues()
	})

	const {
		transfers, progress, urgentTransferIndex, urgentTransfer, currentTransferIndex, currentTransfer,
	} = useTransfers(legs, live, source)
	const scoreOf = useScorer(source)
	const reroute = rerouteOf(legs, bookedLegs)
	const reachableOption = reachableOptionOf(missedRescueOf(urgentTransfer, rescues))
	const ticketOf = (transfer: JourneyTransfer | null): MissedChangeTicket | null =>
		transfer?.tier === 'missed' && legs[transfer.fromLegIndex] && legs[transfer.fromLegIndex + 1]
			? missedChangeTicket(legs[transfer.fromLegIndex], legs[transfer.fromLegIndex + 1], deutschlandTicketForAll)
			: null
	const urgentTicket = ticketOf(urgentTransfer)
	const separateTickets = transfers.some(transfer => {
		const ticket = ticketOf(transfer)
		return ticket !== null && ticket !== 'lifted'
	})
	const reachableNeedsNewTicket = urgentTicket === 'bound' &&
		(reachableOption?.connection.legs.some(isPaidLongDistanceLeg) ?? false)

	const train = activeTrainOf({ legs, progress, live, nearTerm })
	const { activeLegIndex, boardingLeg, activeRun, activeStopIndex } = train
	const sequence = useCoachSequence(wagenreihungApi, train.boardingHasSequence, boardingLeg)
	useTrainMapPreload(activeRun)
	const facts = finalFactsOf(legs, runs, delays)
	const { finalLeg, finalRun, finalArrival, finalCancelled, destinationDelay, hasLiveArrival } = facts
	const staleLive = staleLiveOf(live)
	const bookedFinalLeg = bookedLegs?.at(-1) ?? finalLeg
	const liveArrivalBound = useLiveArrivalBound(source, facts)
	useLiveArrivalReport(onLiveArrival, facts)
	const reminder = useArrivalReminder({
		native,
		finalLeg,
		journeyId,
		finalArrival,
		finalCancelled,
		alarmTitle: `Bald in ${facts.finalDestination}`,
		alarmBody: alarmBodyOf(finalRun?.line ?? finalLeg?.line ?? 'Dein Zug', finalArrival, facts.finalPlatform),
		locale,
	})
	const share = useArrivalShare(legs, facts)
	useEffect(() => {
		if (mapSelection && mapSelection.index !== activeLegIndex) {
			setMapSelection(null)
		}
	}, [mapSelection, activeLegIndex])
	useCompanionBack({
		onRegisterBack,
		sheetOpen: alarmSheetOpen,
		closeSheet: () => setAlarmSheetOpen(false),
		mapOpen: mapSelection !== null,
		closeMap: () => setMapSelection(null),
	})

	const renderTransfer = (index: number, urgent: boolean): ReactNode => {
		const transfer = transfers[index]
		return (
			<CompanionTransferCard
				transfer={transfer}
				urgent={urgent}
				legs={legs}
				runs={runs}
				delays={delays}
				state={rescues[transfer.fromLegIndex]}
				deutschlandTicketForAll={deutschlandTicketForAll}
				onSearch={() => {
					void runRescue(transfer.fromLegIndex)
				}}
			/>
		)
	}

	// The urgent transfer card already carries the delay, so the generic notice would say it twice.
	const urgentTransferShown = currentTransfer !== null && currentTransferIndex === urgentTransferIndex
	const alarmDue = arrivalAlarmAt(finalArrival, reminder.alarmLead, Date.now()) !== null
	const reminderControl = showsReminderControl(native, facts, alarmDue)
		? <ReminderControl description={reminderDescriptionOf(reminder)} onOpen={() => setAlarmSheetOpen(true)} />
		: null
	const reminderSheet = (
		<ReminderSheet
			open={alarmSheetOpen}
			lead={reminder.alarmLead}
			finalArrival={finalArrival}
			alarmOn={reminder.alarmOn}
			hint={reminder.alarmHint}
			onChoose={reminder.chooseLead}
			onToggle={reminder.toggleAlarm}
			onClose={() => setAlarmSheetOpen(false)}
		/>
	)
	const shareLabel = shareButtonLabel(share.outcome, 'Ankunft teilen', 'Ankunft kopiert')
	if (mapSelection) {
		const { run, receivedAt } = mapRunOf(mapSelection, live)
		return <>
				<JourneyTrainMapView run={run} receivedAt={receivedAt}
					destination={facts.finalDestination} arrival={finalCancelled ? null : finalArrival}
					reminder={reminderControl} onShare={() => void share.sendArrival()} shareLabel={shareLabel}
					onBack={() => setMapSelection(null)} />
			{reminderSheet}
		</>
	}

	const head = headOf(legs, finalLeg, title)
	const listing = listingOf({ legs, bookedLegs, finalCancelled, reroute, currentTransfer, rescues })

	return (
		<>
		<section className="jc" aria-label={`Reise ${title}`}>
			<CompanionHeader
				status={companionStatusOf(progress.phase, head.travelDayToday)}
				rerouted={reroute.rerouted}
				route={head.route}
				firstLeg={head.firstLeg}
				finalLeg={finalLeg}
				lines={head.lines}
				adoptedLeg={reroute.adoptedLeg}
				inline={inline}
				onClose={onClose}
			/>

			<div className="jc-body">
				<ArrivalTile
					model={{
						facts,
						bookedFinalLeg,
						...arrivalOutlookOf(facts, reachableOption, bookedFinalLeg),
						reroute,
						arrivalSource: arrivalSourceOf(hasLiveArrival, staleLive),
						staleLive,
						updatedAt: live.updatedAt,
						liveArrivalBound,
						progress,
						delays,
						urgentTransfer,
						/** The traveller's own boarding stop, for the row shown before departure. */
						boardingStop: stopOf(runs[0], legs[0]?.from ?? ''),
						firstLeg: head.firstLeg,
						activeStop: train.activeStop,
						/** The seat booked for the train currently being ridden or boarded. */
						activeReservation: reservations?.[activeLegIndex] ?? null,
						riding: train.riding,
						reachableNeedsNewTicket,
					}}
				/>

				{showsAutoNoteFor(progress.phase, facts, canNotify) && <AutoNote canNotify={canNotify} />}

				<ProgressStrip stops={progressStripOf(train, legs)} />

				<RescueSection
					legs={legs}
					bookedLegs={bookedLegs}
					facts={facts}
					reroute={reroute}
					listing={listing}
					currentTransfer={currentTransfer !== null && renderTransfer(currentTransferIndex, urgentTransferShown)}
					followed={followedOptionOf(listing.rescue, reroute.adoptedLeg, reachableOption)}
					scoreDelays={source?.table ?? null}
					scoreOf={scoreOf}
					firstClass={options.firstClass}
					runRescue={runRescue}
					onTakeAlternative={onTakeAlternative}
					separateTickets={urgentTicket === 'bound'}
				/>

				{!urgentTransferShown && showsDelayNotice(destinationDelay, finalCancelled, progress.phase === 'arrived') && (
					<DelayNotice canNotify={canNotify} />
				)}

				<ZugbindungNotice
					destinationDelay={destinationDelay}
					missedTransfer={urgentTransfer?.tier === 'missed'}
					separateTickets={separateTickets}
				/>

				<LocationRow
					run={activeRun}
					label={locationOf(train, live, locale)}
					onOpenMap={run => setMapSelection({ index: activeLegIndex, run, receivedAt: runReceivedAt[activeLegIndex] ?? null })}
				/>

				{reminderControl}

				<ToolActions
					canShare={Boolean(finalArrival) && !finalCancelled}
					shareLabel={shareLabel}
					onShare={() => void share.sendArrival()}
					onClose={onClose}
				/>

				<NextStopsCard stops={nextStopsOf({ activeRun, activeStopIndex, legs, progress, facts })} />

				<div className="jc-tools">
				<SeatDisclosure
					reservationLabel={reservationLabelOf(reservations?.[activeLegIndex], locale)}
					sequence={sequence}
					boardingLeg={boardingLeg}
					firstClass={options.firstClass}
				/>

				<LegsDisclosure
					legs={legs}
					delays={delays}
					runs={runs}
					progress={progress}
					transfers={transfers}
					currentTransferIndex={currentTransferIndex}
					renderTransfer={index => renderTransfer(index, false)}
				/>

				<RouteDisclosure run={activeRun} currentIndex={activeStopIndex} />

				</div>

				{liveTerm && (
					<LiveNote
						updatedAt={live.updatedAt}
						liveAnswered={live.liveAnswered}
						refreshed={live.refreshed}
						nearTerm={nearTerm}
					/>
				)}
			</div>
		</section>
		{reminderSheet}
		</>
	)
}
