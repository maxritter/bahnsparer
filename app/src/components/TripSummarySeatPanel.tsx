import { useRef, useState } from 'react'
import { formatEuro } from '../lib/filters.js'
import type {
	ReservationBooking, ReservationComparison, ReservationTrainQuote,
} from '../lib/reservation-providers.js'
import type { ReservationProviderRegistry } from '../lib/reservation-provider-registry.js'
import { ExternalBookingAction } from './ExternalBookingAction.js'
import { ExternalIcon, InfoIcon } from './Icons.js'
import { SparcheckOffer } from './SparcheckOffer.js'
import type { Async } from './TripPanels.js'
import {
	availableReservations, isCdReservationProvider, providerMoney, selectedReservationOffer,
	waitForCheckoutFeedbackPaint, type AvailableReservation,
} from './TripSummarySeat.js'
import { RETRY_LABEL } from './TripSummaryShared.js'

type PrepareBooking = (providerId: string, train: ReservationTrainQuote) => Promise<ReservationBooking | null>
type ReservationCheckout = ReservationProviderRegistry['checkout']

/**
 * Which of the handoff's two real awaits is running (22a, 2026-09-18): the
 * fresh quote, then the checkout. Two steps because the code has two; a
 * third segment or a timed bar would show progress nobody measured.
 */
type OpeningStep = 'price' | 'checkout'

const trainKey = (train: ReservationTrainQuote): string => `${train.train.line}-${train.train.departure}`

const checkoutErrorText = (error: unknown, name: string): string => {
	const expired = error instanceof Error && error.message.toLowerCase().includes('abgelaufen')
	return expired
		? `Die vorbereiteten ${name}-Daten sind abgelaufen. Pr\u00fcfe den Preis erneut.`
		: `${name} konnte die Reservierung nicht \u00f6ffnen. Pr\u00fcfe den Preis erneut und versuche es noch einmal.`
}

const opensInWebView = (booking: ReservationBooking | null): booking is ReservationBooking =>
	booking?.automation === 'same-origin-webview'

/** One provider handoff at a time: the fresh quote, then its checkout. */
const useReservationCheckout = (checkout: ReservationCheckout, prepareBooking: PrepareBooking) => {
	const [openingProvider, setOpeningProvider] = useState<string | null>(null)
	const [openingTrain, setOpeningTrain] = useState<ReservationTrainQuote | null>(null)
	const [checkoutError, setCheckoutError] = useState<string | null>(null)
	const [openingStep, setOpeningStep] = useState<OpeningStep | null>(null)
	const openingRef = useRef(false)

	const openCheckout = async (offer: AvailableReservation, train: ReservationTrainQuote): Promise<void> => {
		if (openingRef.current) {
			return
		}
		openingRef.current = true
		setOpeningProvider(offer.providerId)
		setOpeningTrain(train)
		setCheckoutError(null)
		try {
			setOpeningStep('price')
			await waitForCheckoutFeedbackPaint()
			// The comparison starts when the summary opens, but its one-use provider
			// handoff expires. Refresh the exact train and price on the user's tap so
			// an otherwise valid action cannot silently age out while they review the trip.
			const booking = await prepareBooking(train.providerId ?? offer.providerId, train)
			if (!checkout || !opensInWebView(booking)) {
				throw new Error('Reservierungs-Checkout konnte nicht aktualisiert werden')
			}
			setOpeningStep('checkout')
			await checkout.open(booking.url)
		} catch (error) {
			setCheckoutError(checkoutErrorText(error, train.providerName ?? offer.providerName))
		} finally {
			openingRef.current = false
			setOpeningProvider(null)
			setOpeningTrain(null)
			setOpeningStep(null)
		}
	}

	const isOpening = (offer: AvailableReservation, train: ReservationTrainQuote): boolean =>
		openingProvider === offer.providerId && openingTrain === train

	return {
		openingProvider, openingTrain, openingStep, checkoutError, setCheckoutError, openCheckout, isOpening,
	}
}

type CheckoutControl = ReturnType<typeof useReservationCheckout>

const TrainBookingAction = ({ offer, train, index, alternative = false, control }: {
	offer: AvailableReservation
	train: ReservationTrainQuote
	index: number
	alternative?: boolean
	control: CheckoutControl
}) => {
	const className = alternative ? 'text-action' : 'book is-quiet sparcheck-provider-action'
	const name = train.providerName ?? offer.providerName
	const label = offer.trains.length > 1
		? `Bei ${name} reservieren \u00b7 ${train.train.line} (${index + 1}/${offer.trains.length})`
		: `Bei ${name} reservieren`
	if (train.booking.automation === 'direct-link') {
		return (
			<ExternalBookingAction className={className} href={train.booking.url}>
				{label}<ExternalIcon />
			</ExternalBookingAction>
		)
	}
	const opening = control.isOpening(offer, train)
	return (
		<button
			type="button" className={className}
			disabled={control.openingProvider !== null} aria-busy={opening || undefined}
			onClick={() => void control.openCheckout(offer, train)}
		>
			{opening ? `${name} wird ge\u00f6ffnet ...` : label}
			{opening ? <span className="sparcheck-provider-spinner" aria-hidden="true" /> : <ExternalIcon />}
		</button>
	)
}

const stepClass = (current: boolean, fallback: string): string => current ? 'is-now' : fallback

const CheckoutSteps = ({ step }: { step: OpeningStep }) => (
	<ol className="check-steps" aria-label="Schritte der Reservierung">
		<li className={stepClass(step === 'price', 'is-done')} aria-current={step === 'price' ? 'step' : undefined}>
			Preis wird gepr&uuml;ft
		</li>
		<li className={stepClass(step === 'checkout', '')} aria-current={step === 'checkout' ? 'step' : undefined}>
			Checkout wird ge&ouml;ffnet
		</li>
	</ol>
)

const SelectedOfferPrice = ({ selected }: { selected: AvailableReservation }) => {
	if (selected.priceEur === null) {
		return <>{providerMoney(selected)}</>
	}
	return <>{selected.price.currency !== 'EUR' && 'ca. '}{formatEuro(selected.priceEur)} {'\u20ac'}</>
}

const OtherReservationOffers = ({ offers, control }: {
	offers: AvailableReservation[]
	control: CheckoutControl
}) => (
	<details className="reservation-other-offers">
		<summary>Weitere Reservierungsangebote ({offers.length})</summary>
		<ul>
			{offers.map(offer => (
				<li key={offer.providerId}>
					<span>
						<strong>{offer.providerName}</strong>
						<span className="caption">{providerMoney(offer)}</span>
					</span>
					<div>
						{offer.trains.map((train, index) => (
							<div key={trainKey(train)}>
								<TrainBookingAction offer={offer} train={train} index={index} alternative control={control} />
							</div>
						))}
					</div>
				</li>
			))}
		</ul>
	</details>
)

/** Offers below DB's fee, or every other offer when DB has none. */
const cheaperOtherOffers = (value: ReservationComparison, selected: AvailableReservation | null): AvailableReservation[] => {
	const { reference } = value
	return availableReservations(value.providers).filter(result => result !== selected && (
		reference.kind !== 'available' ||
		(result.priceEur !== null && result.priceEur < reference.priceEur)
	))
}

const CdSeatNote = ({ selected }: { selected: AvailableReservation }) => (
	<p className="caption">
		{selected.providerId === 'mixed' ? '\u010cD weist seine Pl\u00e4tze zu' : '\u010cD weist den Platz zu'}
	</p>
)

const CheckoutFailure = ({ message, onRetry }: { message: string, onRetry: () => void }) => (
	<>
		<p className="caption" role="alert">{message}</p>
		<button type="button" className="text-action" onClick={onRetry}>
			Preis erneut pr&uuml;fen
		</button>
	</>
)

const SeatReservationReady = ({ value, dbBookingHref, control, onRetry }: {
	value: ReservationComparison
	dbBookingHref: string | null
	control: CheckoutControl
	onRetry: () => void
}) => {
	const { providers } = value
	const available = availableReservations(providers)
	const hasError = providers.some(result => result.kind === 'error')
	const selected = selectedReservationOffer(value)
	const otherOffers = cheaperOtherOffers(value, selected)
	const openingOffer = available.find(result => result.providerId === control.openingProvider) ?? null
	const openingName = control.openingTrain?.providerName ?? openingOffer?.providerName
	const retryAfterCheckout = (): void => {
		control.setCheckoutError(null)
		onRetry()
	}

	return (
		<div className="seat-reservation-saving">
			{/*
			  * The check row above already carries the verdict and the price
			  * evidence; the open panel adds only the one action and one footnote
			  * with the DB alternative as its link (2026-09 design, 2b).
			  */}
			{providers.length === 0 && (
				<p className="caption">F&uuml;r diese Fahrt ist noch kein alternativer Anbieter im Live-Check.</p>
			)}
			{!selected && available.some(result => result.priceEur === null) && (
				<p className="caption">Die Euro-Umrechnung war nicht verf&uuml;gbar; deshalb nennt die App keine Ersparnis.</p>
			)}
			{/* One checkout per train: providers reserve train by train. */}
			{selected && <SparcheckOffer title={selected.providerName} price={<SelectedOfferPrice selected={selected} />}>
				{selected.trains.map((train, index) => (
					<TrainBookingAction key={trainKey(train)} offer={selected} train={train} index={index} control={control} />
				))}
			</SparcheckOffer>}
			{openingOffer && control.openingStep && <CheckoutSteps step={control.openingStep} />}
			{openingOffer && (
				<p className="notice checkout-progress" role="status">
					<InfoIcon />
					<span>{openingName} bereitet die Reservierung vor. Das kann bis zu 60 Sekunden dauern.</span>
				</p>
			)}
			{/*
			  * One line of facts, not a paragraph (Max, store review 2026-09-08):
			  * who assigns the seat and the DB
			  * seat map as the alternative. The provider's own description lives
			  * under Profil, Weitere Anbieter.
			  */}
			{selected && isCdReservationProvider(selected) && <CdSeatNote selected={selected} />}
			{dbBookingHref && <ExternalBookingAction className="book is-quiet" href={dbBookingHref}>
				{selected ? <>Oder bei DB im Sitzplan w&auml;hlen</> : <>Bei DB im Sitzplan w&auml;hlen</>}<ExternalIcon />
			</ExternalBookingAction>}
			{otherOffers.length > 0 && <OtherReservationOffers offers={otherOffers} control={control} />}
			{control.checkoutError && <CheckoutFailure message={control.checkoutError} onRetry={retryAfterCheckout} />}
			{hasError && (
				<button type="button" className="text-action" onClick={onRetry}>{RETRY_LABEL}</button>
			)}
		</div>
	)
}

export const SeatReservationPanel = ({ state, checkout, dbBookingHref, prepareBooking, onRetry }: {
	state: Async<ReservationComparison>
	checkout: ReservationCheckout
	dbBookingHref: string | null
	prepareBooking: PrepareBooking
	onRetry: () => void
}) => {
	const control = useReservationCheckout(checkout, prepareBooking)
	if (state.kind === 'idle' || state.kind === 'loading') {
		return <p className="caption">DB und Reservierungsanbieter werden live gepr&uuml;ft ...</p>
	}
	if (state.kind === 'error') {
		return (
			<>
				<p className="caption">Der Preisvergleich konnte nicht abgeschlossen werden.</p>
				<button type="button" className="text-action" onClick={onRetry}>{RETRY_LABEL}</button>
			</>
		)
	}
	if (state.kind !== 'ready') {
		return null
	}
	return <SeatReservationReady value={state.value} dbBookingHref={dbBookingHref} control={control} onRetry={onRetry} />
}
