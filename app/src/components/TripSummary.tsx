import {
	useEffect, useId, useMemo, useRef, useState, type MouseEvent, type ReactNode,
} from 'react'
import type { DbApi } from '../lib/db-api.js'
import type { VendoApi } from '../lib/db-vendo.js'
import { trainLegs } from '../lib/journey-track.js'
import type { OperatorProvider } from '../lib/operators.js'
import type { ReservationProviderRegistry } from '../lib/reservation-provider-registry.js'
import type { SellerQuoteRegistry } from '../lib/seller-registry.js'
import { foregroundPool } from '../lib/throttle.js'
import { allTravellersHaveDeutschlandTicket, type Connection, type FareOptions } from '../lib/types.js'
import { AlertIcon } from './Icons.js'
import { JourneyCompanionView } from './JourneyCompanionView.js'
import { RegionalTicketPanel, createSummaryFareApi, regionalSelectionKey } from './RegionalTicketPanel.js'
import { useVouchers } from './VoucherContext.js'
import { TripBooking, TripSummaryNote } from './TripSummaryBooking.js'
import { hasFlixLeg } from '../lib/flix-db-fares.js'
import { FlixDirectionBooking } from './FlixDirectionBooking.js'
import {
	ChecksCounter, ChecksProgressBar, TripLegChecks, useCheckProgress, useTripAnswers,
} from './TripSummaryChecksCard.js'
import { deutschlandTicketHolders, tripFacts } from './TripSummaryFacts.js'
import { TripFollowUps, type TrackingChoice } from './TripSummaryFollowUps.js'
import { LegCard } from './TripSummaryLegCard.js'
import { PayNotes, TripTotal } from './TripSummaryPay.js'
import { useRegionalFareLoader, useSellerBookingRefresh } from './TripSummarySellerRefresh.js'
import {
	EMPTY_RESERVATION_REGISTRY, EMPTY_SELLER_REGISTRY, LABELS, trackingConnection,
	type SummaryLeg,
} from './TripSummaryShared.js'
import { sellerChoice, sellerStateKey } from './TripSummaryTotals.js'

export { CHECK_DEADLINE_MS, type SummaryLeg } from './TripSummaryShared.js'
export { SellerCheckout, SellerPanel } from './TripSummarySeller.js'
export { mixedBookingClass, mixedBookingStations, returnsTooEarly } from './TripSummaryLinks.js'

/**
 * What the trip is, and the one place it is booked.
 *
 * Every step before this one narrows something: a day, then a train. This step
 * narrows nothing - it restates both decisions in full, with the facts a
 * traveller checks before paying (changes and how long each one leaves, how
 * often these trains are on time, how full they are expected to be), and hands
 * the whole trip over.
 *
 * Both hand-offs are offered when one round-trip link can represent the chosen
 * stations and class. If either differs between the directions, only the two
 * accurate leg links remain. DB sells a return as two independent Sparpreise,
 * so those links are also useful when somebody wants to buy the directions apart.
 *
 * The Deutschlandticket and split-ticket checks live here rather than in the
 * list, because both cost requests - a split check up to twelve - and spending
 * them on a train the traveller may not take is waste.
 */

/**
 * Back from a provider (2b, 2026-09-18). A tap on any booking link in the
 * foot marks the departure; the next time the page is visible again the
 * follow-ups move up and ask. The app never learns whether a booking
 * happened or at which shop, so it asks and claims nothing.
 */
const useReturnedFromBooking = () => {
	const leftForBooking = useRef(false)
	const [returnedFromBooking, setReturnedFromBooking] = useState(false)
	useEffect(() => {
		const onVisibility = (): void => {
			if (document.visibilityState !== 'visible' || !leftForBooking.current) {
				return
			}
			leftForBooking.current = false
			setReturnedFromBooking(true)
		}
		document.addEventListener('visibilitychange', onVisibility)
		return () => document.removeEventListener('visibilitychange', onVisibility)
	}, [])
	const markBookingTap = (event: MouseEvent<HTMLDivElement>): void => {
		if (event.target instanceof Element && event.target.closest('a[href]')) {
			leftForBooking.current = true
		}
	}
	return { returnedFromBooking, markBookingTap }
}

/*
 * A shop checkout that the tap's refresh could not prepare. The button that
 * held its own error unmounts with the offer, so the footer keeps the notice.
 */
const useSellerCheckoutFailure = (legs: SummaryLeg[]) => {
	const [sellerCheckoutFailed, setSellerCheckoutFailed] = useState(false)
	const sellerKeys = legs.map(sellerStateKey).join('|')
	useEffect(() => {
		setSellerCheckoutFailed(false)
	}, [sellerKeys])
	return [sellerCheckoutFailed, setSellerCheckoutFailed] as const
}

interface TripSummaryProps {
	legs: SummaryLeg[]
	api: DbApi
	/** Vendo client, for the journey companion's live-delay resolution. */
	vendoApi: VendoApi
	operators: OperatorProvider[]
	reservationRegistry?: ReservationProviderRegistry
	sellerRegistry?: SellerQuoteRegistry
	hiddenOperators: string[]
	options: FareOptions
	ownsDeutschlandTicket: boolean
	/** Nights away, for a round trip. Null for a one-way. */
	nights: number | null
	onEdit: (index: number) => void
	/**
	 * Start recording this leg's chosen connection, so the app can say afterwards
	 * what it actually cost in time - and file the claim when that is enough to
	 * earn one.
	 *
	 * Optional so every existing caller and test keeps working; without it the
	 * button is simply not offered.
	 */
	onTrackJourney?: (connection: Connection) => void
	/**
	 * Stores a fare the traveller states right after tracking.
	 *
	 * Asked only when the tracked connection carried no usable price
	 * (`searchFareOf` null - covered, unpriced or partial), because that is the
	 * one journey whose claim estimate would otherwise stay blank until someone
	 * finds the editor under Fahrten. Never pre-filled from an observed price:
	 * the Fahrgastrechte figure needs a STATED amount.
	 */
	onTrackedFare?: (connection: Connection, fare: number) => void
	/**
	 * Takes back a journey the switch recorded in this session (Entwurf E2,
	 * 2026-09-07). Absent, the switch stays on once set, as it did before.
	 */
	onUntrackJourney?: (connection: Connection) => void
	/** Departure instants already being tracked, so the switch can read on. */
	trackedKeys?: string[]
	/**
	 * The price-watch offer for the chosen days - a `NamedDayWatch`, which this
	 * step shows as the "Preise beobachten" switch row (2026-09 design, 2b).
	 */
	watchOffer?: ReactNode
	/**
	 * The round trip's other day pairs ("Andere Reisetage"), placed by this
	 * step between the follow-ups and the foot: after the summary it sat under
	 * the sticky pay bar, which is the one place it does not belong (Pixel
	 * review, 2026-09-08).
	 */
	pairs?: ReactNode
	/**
	 * Android or iOS. Still accepted from the flow; the step itself no longer
	 * reads it since the platform footnote left the follow-up card (2b).
	 */
	native?: boolean
}

export const TripSummary = ({
	legs, api, vendoApi, operators, hiddenOperators, options, nights, onEdit,
	reservationRegistry = EMPTY_RESERVATION_REGISTRY, sellerRegistry = EMPTY_SELLER_REGISTRY,
	onTrackJourney, onUntrackJourney, onTrackedFare, trackedKeys = [], watchOffer, pairs,
}: TripSummaryProps) => {
	const roundTrip = legs.length > 1
	const ids = useId()
	const regionalLegs = legs.filter(leg => !leg.operatorTrip).map(leg => ({
		direction: leg.key, connection: leg.connection, origin: leg.origin, destination: leg.destination,
	}))
	const regionalKey = regionalSelectionKey(regionalLegs, options)
	const summaryFareClient = useMemo(() => createSummaryFareApi(api), [api, regionalKey])
	// The directory is useful even when this trip has no comparable DB regional fare.
	const hasRegionalDirectory = legs.length > 0
	const progress = useCheckProgress(regionalKey, hasRegionalDirectory)
	const trackingChoices = useMemo(() => legs
		.map(leg => ({ leg, connection: trackingConnection(leg) }))
		.filter((choice): choice is TrackingChoice => choice.connection !== null),
	[legs])
	const [tracked, setTracked] = useState<{ connection: Connection, title: string } | null>(null)
	const { returnedFromBooking, markBookingTap } = useReturnedFromBooking()
	const answers = useTripAnswers()
	const [sellerCheckoutFailed, setSellerCheckoutFailed] = useSellerCheckoutFailure(legs)
	const allDeutschlandTicket = deutschlandTicketHolders(options).all
	// Split, Deutschlandticket and connector fares are all foreground DB work, and
	// they share the session's one budget with the calendar scan and the day
	// detail rather than keeping a second one. A split check is up to fourteen
	// requests; spending them outside the pool that carries the 429 backoff is how
	// a search that already backed off gets undone by the screen after it.
	// `concurrency: 2` still caps this screen's own share of the pool.
	const savingsPool = foregroundPool()
	const loadRegionalFares = useRegionalFareLoader(summaryFareClient.api, savingsPool)
	const sellerChoices = legs.map(leg => sellerChoice(answers.sellerAudits[sellerStateKey(leg)]))
	const vouchers = useVouchers()
	const refreshSellerBooking = useSellerBookingRefresh({
		legs, options, api: summaryFareClient.api, pool: savingsPool, sellerRegistry,
		ownsDeutschlandTicket: allDeutschlandTicket,
		onAudit: (leg, state) => answers.setSellerAudit(sellerStateKey(leg), state),
		onFailed: setSellerCheckoutFailed,
	})
	const facts = tripFacts({ legs, options, answers: answers.answers, sellerChoices, vouchers, nights })
	const hasFlixBooking = legs.some(leg => leg.connection && hasFlixLeg(leg.connection))

	return (
		<div className="trip-summary">
			<div className="trip-summary-main">
			<section className="trip-journeys" aria-label={roundTrip ? 'Deine Fahrten' : 'Deine Fahrt'}>
				{facts.tooEarly && (
					<p className="notice is-warn">
						<AlertIcon />
						Die R&uuml;ckfahrt f&auml;hrt ab, bevor die Hinfahrt ankommt. W&auml;hle im
						Schritt R&uuml;ckfahrt einen sp&auml;teren Zug.
					</p>
				)}
				{roundTrip && <h2 className="sr-only">Deine Fahrten</h2>}
				<div className="trip-summary-legs">
					{legs.map((leg, index) => {
						const trackable = trackingConnection(leg)
						return (
							<LegCard
								key={leg.key}
								leg={leg}
								roundTrip={roundTrip}
								operators={operators}
								hiddenOperators={hiddenOperators}
								options={options}
								ownsDeutschlandTicket={allDeutschlandTicket}
								sellerRegistry={sellerRegistry}
								searchFirstClass={options.firstClass}
								onEdit={() => onEdit(index)}
								onTrack={trackable
									? () => setTracked({ connection: trackable, title: LABELS[leg.key] })
									: undefined}
							/>
						)
					})}
				</div>
			</section>

			{pairs && <div className="trip-pairs-slot">{pairs}</div>}

			{hasFlixBooking ? <div onClickCapture={markBookingTap} className="flix-directions">
				{legs.map((leg, index) => leg.connection && hasFlixLeg(leg.connection)
					? <FlixDirectionBooking key={leg.key} leg={leg} api={api} options={options}
						pool={savingsPool} provider={operators.find(p => p.id === 'flix' && !hiddenOperators.includes(p.id))}
						roundTrip={roundTrip} />
					: <section className="card" key={leg.key} aria-label={LABELS[leg.key]}>
						<h3>{LABELS[leg.key]}</h3>
						<TripBooking combined={false} props={{
							legs: [leg], options, ownsDeutschlandTicket: allDeutschlandTicket, roundTrip: false,
							sellerChoices: [sellerChoices[index]], sellerRegistry, refreshSellerBooking: (_, id) => refreshSellerBooking(index, id),
							mixedStations: false, mixedClasses: false, operatorNeedsConnectors: facts.operatorNeedsConnectors,
							sellerCheckoutFailed,
						}} />
					</section>)}
			</div> : <>
			<PayNotes facts={facts.pay} />

			{/*
			  * The total, the one primary and the truth line as the step's foot
			  * (2026-09 design, 2b): sticky above the tab bar like the Zug step's
			  * Weiter bar, so the decision stays in reach however far the legs,
			  * checks and follow-ups scroll.
			  */}
			<div className="trip-pay" onClickCapture={markBookingTap}>
				{facts.total !== null && (
					<TripTotal total={facts.total} facts={facts.pay} roundTrip={roundTrip} party={facts.party} />
				)}
				{facts.total !== null && facts.voucherApplied && (
					<p className="caption trip-total-note">
						mit DB-Gutschein &middot; den Code gibst du beim Bezahlen bei bahn.de ein
					</p>
				)}

				<TripBooking
					combined={facts.combinedDbBooking}
					props={{
						legs, options, ownsDeutschlandTicket: allDeutschlandTicket, roundTrip, sellerChoices, sellerRegistry,
						refreshSellerBooking, mixedStations: facts.mixedStations, mixedClasses: facts.mixedClasses,
						operatorNeedsConnectors: facts.operatorNeedsConnectors, sellerCheckoutFailed,
					}}
				/>

				<TripSummaryNote
					legs={legs}
					options={options}
					ownsDeutschlandTicket={allDeutschlandTicket}
					combined={facts.combinedDbBooking}
					bookedElsewhere={facts.bookedElsewhere}
				/>
			</div>
			</>}
			</div>

			<div className="trip-summary-aside">
			{/*
			  * One card of checks for the whole trip (2026-09 design, 2b): each leg
			  * contributes its rows and stays mounted for their requests; the card
			  * hides while no leg has a row.
			  */}
			<section className="card trip-checks" hidden={!progress.hasChecks} aria-labelledby={`${ids}-checks`}>
				<div className="trip-checks-head">
					<h2 id={`${ids}-checks`} className="trip-checks-title">Sparchecks</h2>
					<ChecksCounter done={progress.checksDone} total={progress.checksTotal} />
				</div>
				<ChecksProgressBar done={progress.checksDone} total={progress.checksTotal} />
				<TripLegChecks
					legs={legs}
					shared={{
						roundTrip, api: summaryFareClient.api, vendoApi, pool: savingsPool, operators, reservationRegistry,
						sellerRegistry, hiddenOperators, options, ownsDeutschlandTicket: allDeutschlandTicket,
					}}
					answers={answers}
					progress={progress}
				/>
				{hasRegionalDirectory && <RegionalTicketPanel
					legs={regionalLegs}
					options={options}
					loadFares={loadRegionalFares}
					refreshFares={summaryFareClient.refresh}
					onProgress={progress.reportRegionalProgress}
				/>}
			</section>

			<TripFollowUps
				id={ids}
				choices={trackingChoices}
				callbacks={{ onTrackJourney, onUntrackJourney, onTrackedFare, trackedKeys }}
				roundTrip={roundTrip}
				returnedFromBooking={returnedFromBooking}
				watchOffer={watchOffer}
			/>
			</div>

			{tracked && (
				<div className="jc-overlay" role="dialog" aria-label="Live ansehen">
					<JourneyCompanionView
						legs={trainLegs(tracked.connection)}
						vendoApi={vendoApi}
						api={api}
						options={options}
						deutschlandTicketForAll={allTravellersHaveDeutschlandTicket(options.travellers)}
						title={tracked.title}
						onClose={() => setTracked(null)}
					/>
				</div>
			)}
		</div>
	)
}
