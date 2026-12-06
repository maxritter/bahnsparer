import { Fragment } from 'react'
import type { SellerQuoteRegistry } from '../lib/seller-registry.js'
import type { FareOptions } from '../lib/types.js'
import { ExternalBookingAction } from './ExternalBookingAction.js'
import { AlertIcon, ExternalIcon } from './Icons.js'
import { legHref } from './TripSummaryLinks.js'
import { SellerCheckout } from './TripSummarySeller.js'
import { LABELS, type SummaryLeg } from './TripSummaryShared.js'
import type { SellerLegChoice } from './TripSummaryTotals.js'

export interface TripBookingProps {
	legs: SummaryLeg[]
	options: FareOptions
	ownsDeutschlandTicket: boolean
	roundTrip: boolean
	sellerChoices: Array<SellerLegChoice | null>
	sellerRegistry: SellerQuoteRegistry
	refreshSellerBooking: (index: number, providerId: string) => Promise<string | null>
	mixedStations: boolean
	mixedClasses: boolean
	operatorNeedsConnectors: boolean
	sellerCheckoutFailed: boolean
}

/** One leg's own bahn.de link. */
const DbLegLink = ({ leg, props }: { leg: SummaryLeg, props: TripBookingProps }) => (
	<ExternalBookingAction
		className="book is-quiet"
		href={legHref(leg, props.options, props.ownsDeutschlandTicket)}
	>
		{LABELS[leg.key]} bei bahn.de buchen
	</ExternalBookingAction>
)

/** One leg's checkout: its shop when a shop sells it, with or beside its bahn.de link. */
const LegBookingAction = ({ leg, index, withDbLink, props }: {
	leg: SummaryLeg
	index: number
	withDbLink: boolean
	props: TripBookingProps
}) => {
	const choice = props.sellerChoices[index]
	if (!choice) {
		return <DbLegLink leg={leg} props={props} />
	}
	return (
		<>
			<SellerCheckout
				outcome={choice.outcome}
				checkout={props.sellerRegistry.checkout}
				prepareHref={() => props.refreshSellerBooking(index, choice.quote.providerId)}
				className="book is-quiet"
				label={`${LABELS[leg.key]} bei ${choice.quote.seller.name} buchen`}
			/>
			{withDbLink && <DbLegLink leg={leg} props={props} />}
		</>
	)
}

const RoundTripDbBooking = ({ props, combined }: { props: TripBookingProps, combined: boolean }) => {
	const { legs, options, ownsDeutschlandTicket, mixedStations, mixedClasses } = props
	return (
		<>
			{combined && (
				<ExternalBookingAction
					className="book is-block-link"
					href={legHref(legs[0], options, ownsDeutschlandTicket, legs[1])}
				>
					Bei bahn.de buchen <ExternalIcon />
				</ExternalBookingAction>
			)}
			{!mixedStations && mixedClasses && (
				<p className="notice is-warn">
					<AlertIcon />
					Hin- und R&uuml;ckfahrt haben verschiedene Klassen. Deshalb einzeln buchen.
				</p>
			)}
			{mixedStations && (
				<p className="notice is-warn">
					<AlertIcon />
					Ankunft in {legs[0].destination.name}, R&uuml;ckfahrt ab{' '}
					{legs[1].origin.name}. Beide Richtungen einzeln buchen.
				</p>
			)}
			{(mixedStations || mixedClasses) && (
				<>
					<p className="caption">Buche jede Richtung einzeln:</p>
					<div className="trip-actions">
						{legs.map(leg => (
							<ExternalBookingAction
								key={leg.key}
								className="book is-quiet"
								href={legHref(leg, options, ownsDeutschlandTicket)}
							>
								Nur {LABELS[leg.key]} buchen
							</ExternalBookingAction>
						))}
					</div>
				</>
			)}
		</>
	)
}

const RoundTripSellerBooking = ({ props }: { props: TripBookingProps }) => {
	const { legs, options, ownsDeutschlandTicket } = props
	const separate = props.mixedStations || props.mixedClasses
	return (
		<>
			<p className="caption">
				Die g&uuml;nstigsten vollst&auml;ndigen Preise werden je Richtung verwendet:
			</p>
			{!separate && (
				<ExternalBookingAction
					className="book is-quiet"
					href={legHref(legs[0], options, ownsDeutschlandTicket, legs[1])}
				>
					Hin- und R&uuml;ckfahrt bei bahn.de buchen
				</ExternalBookingAction>
			)}
			<div className="trip-actions">
				{legs.map((leg, index) => (
					<LegBookingAction key={leg.key} leg={leg} index={index} withDbLink={separate} props={props} />
				))}
			</div>
		</>
	)
}

const SingleTripBooking = ({ props }: { props: TripBookingProps }) => {
	const { legs, options, ownsDeutschlandTicket } = props
	const choice = props.sellerChoices[0] ?? null
	if (!choice) {
		return (
			<ExternalBookingAction
				className="book is-block-link"
				href={legHref(legs[0], options, ownsDeutschlandTicket)}
			>
				Bei bahn.de buchen <ExternalIcon />
			</ExternalBookingAction>
		)
	}
	return (
		<div className="trip-actions">
			<SellerCheckout
				outcome={choice.outcome}
				checkout={props.sellerRegistry.checkout}
				prepareHref={() => props.refreshSellerBooking(0, choice.quote.providerId)}
				className="book is-block-link"
			/>
			<ExternalBookingAction
				className="book is-quiet"
				href={legHref(legs[0], options, ownsDeutschlandTicket)}
			>
				Bei bahn.de buchen
			</ExternalBookingAction>
		</div>
	)
}

const operatorBookingNote = (legs: SummaryLeg[], operatorLegs: SummaryLeg[], needsConnectors: boolean): string => {
	if (needsConnectors) {
		return 'Anbieterfahrt und Bahnverbindungen getrennt buchen.'
	}
	if (operatorLegs.length === legs.length) {
		return 'Diese Fahrt komplett beim anderen Anbieter buchen.'
	}
	return `${operatorLegs.map(leg => LABELS[leg.key]).join(' und ')} buchst du beim anderen `
		+ 'Anbieter - der bahn.de-Link deckt sie nicht ab.'
}

const DbOnlyBooking = ({ props, combined }: { props: TripBookingProps, combined: boolean }) => {
	const hasSellerChoice = props.sellerChoices.some(choice => choice !== null)
	if (!props.roundTrip) {
		return <SingleTripBooking props={props} />
	}
	return hasSellerChoice
		? <RoundTripSellerBooking props={props} />
		: <RoundTripDbBooking props={props} combined={combined} />
}

const OperatorTripBooking = ({ props }: { props: TripBookingProps }) => {
	const { legs } = props
	const operatorLegs = legs.filter(leg => leg.operatorTrip)
	const hasDbLegs = operatorLegs.length < legs.length
	return (
		<>
			{hasDbLegs && (
				<div className="trip-actions">
					{legs.map((leg, index) => leg.operatorTrip
						? null
						: <LegBookingAction key={leg.key} leg={leg} index={index} withDbLink props={props} />)}
				</div>
			)}
			{/*
			  * A trip is not always one purchase any more.
			  *
			  * When a leg was chosen away from DB, the bahn.de link above cannot
			  * buy it - and a traveller who follows only that link travels on
			  * half a ticket. Naming both checkouts is the honest shape.
			  */}
			<p className="caption">
				{operatorBookingNote(legs, operatorLegs, props.operatorNeedsConnectors)}
			</p>
		</>
	)
}

/** The checkouts of the trip, below its total. */
export const TripBooking = ({ props, combined }: { props: TripBookingProps, combined: boolean }) => {
	const hasOperatorLeg = props.legs.some(leg => leg.operatorTrip)
	return (
		<div className="trip-booking">
			{/*
			  * Only when DB still has a leg in this trip. A journey chosen
			  * entirely at another operator has nothing to buy at bahn.de, and
			  * offering the link anyway sends the traveller to an empty basket.
			  */}
			{hasOperatorLeg ? <OperatorTripBooking props={props} /> : <DbOnlyBooking props={props} combined={combined} />}
			{props.sellerCheckoutFailed && (
				<p className="caption" role="alert">Der vorbereitete Anbieter-Checkout konnte nicht ge&ouml;ffnet werden.</p>
			)}
		</div>
	)
}

/**
 * One sentence, not two more buttons under the primary: the combined
 * booking is the decision, a single direction the exception
 * (2026-08-30 critique) - and the truth line closes it.
 */
export const TripSummaryNote = ({ legs, options, ownsDeutschlandTicket, combined, bookedElsewhere }: {
	legs: SummaryLeg[]
	options: FareOptions
	ownsDeutschlandTicket: boolean
	combined: boolean
	bookedElsewhere: boolean
}) => (
	<p className="caption trip-summary-note">
		{combined && (
			<>
				Oder nur{' '}
				{legs.map((leg, index) => (
					<Fragment key={leg.key}>
						{index > 0 && <> {'\u00b7'} </>}
						<ExternalBookingAction
							href={legHref(leg, options, ownsDeutschlandTicket)}
							aria-label={`Nur ${LABELS[leg.key]} buchen`}
						>
							{LABELS[leg.key]}
						</ExternalBookingAction>
					</Fragment>
				))}
				.{' '}
			</>
		)}
		Preise unverbindlich, gebucht wird {bookedElsewhere ? 'beim jeweiligen Anbieter' : 'bei der DB'}.
	</p>
)
