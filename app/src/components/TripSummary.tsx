import {
	Fragment, useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode,
} from 'react'
import {
	formatClock, formatDuration, formatEuro, transferMinutes,
} from '../lib/filters.js'
import { longDate, shortDate, travellerSummary } from '../lib/labels.js'
import { applyVoucher } from '../lib/voucher.js'
import { useVouchers } from './VoucherContext.js'
import { connectionShopLink, dayShopLink, seatReservationShopLink } from '../lib/shop-link.js'
import { seatReservationRequests } from '../lib/seat-reservation.js'
import {
	compareReservationPrices, quoteReservationProviders,
	type DbReservationReference, type ReservationBooking, type ReservationComparison,
	type ReservationProviderResult, type ReservationTrainQuote,
} from '../lib/reservation-providers.js'
import type { ReservationProviderRegistry } from '../lib/reservation-provider-registry.js'
import { runSellerAudit, type SellerAuditOutcome } from '../lib/seller-audit.js'
import type { SellerQuoteRegistry } from '../lib/seller-registry.js'
import { sellerQuoteRequestForConnection } from '../lib/seller-request.js'
import type { SellerFareQuote, SellerFareTradeoff } from '../lib/seller-quotes.js'
import { DEFAULT_MAX_CANDIDATES, findSplit, splitCandidates, type SplitResult } from '../lib/split-ticket.js'
import {
	DEUTSCHLANDTICKET_MONTHLY_PRICE, canRetainDeutschlandTicketCoverage, deutschlandTicketOfferForConnection,
	deutschlandTicketPurchaseForConnection, leavesGermany, mixesDeutschlandTicketLegs,
	type DTicketOffer, type DTicketPurchase,
} from '../lib/dticket.js'
import { longDistancePart } from '../lib/journey-part.js'
import { openShareSheet, shareButtonLabel, shareConnection, type ShareOutcome } from '../lib/share.js'
import type { DbApi } from '../lib/db-api.js'
import type { VendoApi } from '../lib/db-vendo.js'
import { JourneyCompanionView } from './JourneyCompanionView.js'
import { parseFareDraft, searchFareOf, trackingKey } from '../lib/journeys.js'
import { trainLegs, transferAtRisk, transferTier } from '../lib/journey-track.js'
import { findRescue, rescueSearchTime, type RescueOption, type RescueResult } from '../lib/rescue.js'
import {
	compareOperatorDay, emptyOperatorDay, type OperatorComparison,
} from '../lib/operator-compare.js'
import {
	activeOperators, blockedOperators, blockedReason, cheapestPerProvider,
} from '../lib/operator-registry.js'
import {
	cheapestTrip, operatorTripEndpointMatch, type OperatorProvider, type OperatorTrip,
} from '../lib/operators.js'
import { operatorTripConnection } from '../lib/operator-trip-connection.js'
import {
	completeOperatorJourney, type CompletedOperatorJourney,
} from '../lib/completed-operator-journey.js'
import { foregroundPool, type RequestPool } from '../lib/throttle.js'
import { withDeadline } from '../lib/request-policy.js'
import {
	allTravellersHaveDeutschlandTicket, hasDeutschlandTicket,
	type Connection, type FareOptions, type Station,
} from '../lib/types.js'
import { legTransferProbabilities, scoreConnection } from '../lib/score.js'
import { ConnectionRow, weakestLeg } from './ConnectionRow.js'
import { ProviderCheckoutAction } from './ProviderCheckoutAction.js'
import { createSplitSellerResolver, refreshSplitSellerBooking } from '../lib/split-seller.js'
import {
	DTicketPanel, OperatorPanel, SplitPanel, errorOf, operatorLabel, operatorOmissionMessage,
	useScoreSource, type Async,
} from './TripPanels.js'
import { AlertIcon, ChevronIcon, ExternalIcon, InfoIcon, ShareIcon } from './Icons.js'
import { bahnCardSummary } from './SearchForm.js'
import { NamedDayWatchSwitch } from './WatchCta.js'
import { ExternalBookingAction } from './ExternalBookingAction.js'
import { RegionalTicketPanel, createSummaryFareApi, regionalSelectionKey } from './RegionalTicketPanel.js'
import { SparcheckOffer } from './SparcheckOffer.js'

const safeDeutschlandTicketConnection = (connection: Connection | null): Connection | null => {
	if (!connection?.deutschlandTicketCovered || canRetainDeutschlandTicketCoverage(connection)) {
		return connection
	}
	return {
		...connection,
		price: connection.deutschlandTicketReferencePrice ?? null,
		deutschlandTicketCovered: false,
	}
}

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

/** One leg as this step needs it: where it goes, when, and on which train. */
export interface SummaryLeg {
	key: 'outbound' | 'inbound'
	origin: Station
	destination: Station
	isoDay: string
	/** The chosen DB train, or null when none was chosen for this leg. */
	connection: Connection | null
	/**
	 * The chosen competing departure, when the traveller picked one instead.
	 *
	 * Never set alongside `connection` - a leg is bought from one vendor, and
	 * holding both would let this step show a total nobody can pay in one
	 * checkout.
	 */
	operatorTrip?: OperatorTrip
	/** The day's own price, so a leg without a chosen train still shows one. */
	dayPrice: number | null
}

const trackingConnection = (leg: SummaryLeg): Connection | null => {
	if (leg.connection) return leg.connection
	if (!leg.operatorTrip ||
		!operatorTripEndpointMatch(leg.operatorTrip, leg.origin, leg.destination).comparable) return null
	return operatorTripConnection(leg.operatorTrip)
}

const LABELS = { outbound: 'Hinfahrt', inbound: 'R\u00fcckfahrt' } as const

/*
 * The last guarantee that no Sparcheck row stays on "wird gepr\u00fcft". Every
 * request already has a deadline and paced retries (request-policy.ts), which
 * bounds one request at about 64 s; a check still open after 90 s is waiting on
 * something else and settles as "konnte nicht gepr\u00fcft werden". Split-Tickets
 * is exempt: it shows its own progress and may wait for pool tokens legitimately.
 */
export const CHECK_DEADLINE_MS = 90_000
/** DB's Deutschlandticket page: price, validity and cancellation. Checked 2026-09-29. */
const DEUTSCHLANDTICKET_URL = 'https://www.bahn.de/angebot/regio/deutschland-ticket'
const withinCheckDeadline = <T,>(work: Promise<T>): Promise<T> =>
	withDeadline(work, CHECK_DEADLINE_MS, () => new Error(`Sparcheck still open after ${CHECK_DEADLINE_MS / 1000} s`))

const EMPTY_RESERVATION_REGISTRY: ReservationProviderRegistry = {
	providers: [],
	currencyConverter: { toEuro: async () => null },
}
const EMPTY_SELLER_REGISTRY: SellerQuoteRegistry = {
	providers: [],
	aliases: () => [],
	rates: {
		rates: async () => ({ kind: 'failure', failure: { code: 'network', retryable: true } }),
		toApproximateEur: async () => null,
		savingAgainstEuro: async () => null,
	},
	checkout: null,
}

/**
 * One savings check as one row (2026-09 design, 2b): what was checked and its
 * one line of evidence on the left, the verdict on the right. A row with a
 * panel behind it opens in place; a hit starts open, every other answer stays
 * one tap away, so the facts stay and only the chrome goes.
 */
const CheckRow = ({ label, note, result, hit = false, applied = true, autoOpen = true, action, children }: {
	label: ReactNode
	/** One caption under the label: the price evidence behind the verdict. */
	note?: ReactNode
	/** The one-line answer, or the control that asks for it. */
	result: ReactNode
	/** This check found money. */
	hit?: boolean
	/**
	 * The found money is in the price the footer books at (4b, 2026-09-18).
	 * Only such a saving turns green; an alternative or a separate purchase
	 * keeps its amount in ink, so one green figure explains the total.
	 */
	applied?: boolean
	/** Keep a concise summary visible until the traveller opens the details. */
	autoOpen?: boolean
	/** A small action under the row - retry, or the manual check. */
	action?: ReactNode
	/** The full panel behind the row. Open on a hit, otherwise behind the row. */
	children?: ReactNode
}) => {
	const row = (
		<>
			<span className="check-copy">
				<strong className="check-label">{label}</strong>
				{note && <span className="caption check-note">{note}</span>}
			</span>
			<span className="check-verdict">
				<span className={hit ? `check-saving${applied ? '' : ' is-plain'} num` : 'caption check-result'}>{result}</span>
				{children && <ChevronIcon />}
			</span>
		</>
	)
	return (
		<div className={`check-line${hit ? ' is-hit' : ''}`}>
			{children
				? (
					<details className="check-more" open={hit && autoOpen}>
						<summary className="check-row">{row}</summary>
						<div className="check-panel">{children}</div>
					</details>
				)
				: <div className="check-row">{row}</div>}
			{action}
		</div>
	)
}

/**
 * One direction's checks behind one row (15a, 2026-09-18). A round trip used
 * to list eight rows of which seven said "kein Vorteil"; each direction now
 * answers in one line and opens by itself once it holds a hit. The checks keep
 * their order inside. A single journey has no group and renders as before.
 */
const CheckGroup = ({ grouped, label, caption, open, children }: {
	grouped: boolean
	label: string
	caption: ReactNode
	open: boolean
	children: ReactNode
}) => grouped
	? (
		<details className="check-group" open={open}>
			<summary className="check-row">
				<span className="check-copy">
					<strong className="check-label">{label}</strong>
					<span className="caption check-note">{caption}</span>
				</span>
				<span className="check-verdict"><ChevronIcon /></span>
			</summary>
			<div className="check-group-rows">{children}</div>
		</details>
	)
	: <>{children}</>

/** The soonest onward option after a missed change, as one readable line. */
const MissedNext = ({ option, transfer }: { option: RescueOption, transfer: string }) => {
	const later = -option.gainMinutes
	return (
		<div className="missed-next">
			<p className="hint">
				<strong>{option.line}</strong> ab {transfer} um {formatClock(option.departure)} Uhr,
				{' '}Ankunft {formatClock(option.arrival)} Uhr
				{later > 0 && <> {'\u00b7'} +{later} min sp&auml;ter</>}
			</p>
			{/* No promise about rebooking: which trains DB accepts on a delay is
			    DB's call, and this line exists so the preview cannot imply one. */}
			<p className="caption">Ob dein Ticket in diesem Zug gilt, entscheidet die DB.</p>
		</div>
	)
}

/**
 * No seat price because its sources failed, not because none exists: DB had no
 * fee and a provider answered with an error (or DB's own lookup failed). This
 * is an unchecked seat, never "kein Preis" (Pixel 7a, 2026-09-18).
 */
const seatComparisonFailed = (value: ReservationComparison): boolean =>
	value.reference.kind !== 'available' &&
	!value.providers.some(result => result.kind === 'available') &&
	(value.reference.kind === 'error' || value.providers.some(result => result.kind === 'error'))

const providerMoney = (result: Extract<ReservationProviderResult, { kind: 'available' }>): string => {
	if (result.price.currency === 'EUR') return `${formatEuro(result.price.amount)} \u20ac`
	const amount = Number.isInteger(result.price.amount)
		? String(result.price.amount)
		: result.price.amount.toFixed(2).replace('.', ',')
	return `${amount} ${result.price.currency}`
}

const operatorMoney = (trip: OperatorTrip): string => {
	const original = trip.originalPrice
		? `${Number.isInteger(trip.originalPrice.amount)
			? String(trip.originalPrice.amount)
			: trip.originalPrice.amount.toFixed(2).replace('.', ',')} ${trip.originalPrice.currency} \u00b7 `
		: ''
	return `${original}${trip.priceApproximation ? 'ca. ' : ''}${formatEuro(trip.price)} \u20ac`
}

const isCdReservationProvider = (
	result: Extract<ReservationProviderResult, { kind: 'available' }>,
): boolean => result.providerId === 'cd' || result.providerName === '\u010cD' ||
	result.price.currency === 'CZK' || result.trains.some(train => train.providerId === 'cd')

const reservationProviderNames = (result: Extract<ReservationProviderResult, { kind: 'available' }>): string =>
	result.providerId === 'mixed'
		? [...new Set(result.trains.map(train => train.providerName).filter(Boolean))].join(' + ')
		: result.providerName

/** Commit the visible loading state before native WebView work can occupy iOS. */
const waitForCheckoutFeedbackPaint = (): Promise<void> => new Promise(resolve => {
	if (typeof requestAnimationFrame !== 'function') {
		setTimeout(resolve, 0)
		return
	}
	let finished = false
	const finish = (): void => {
		if (finished) return
		finished = true
		clearTimeout(fallback)
		resolve()
	}
	const fallback = setTimeout(finish, 150)
	requestAnimationFrame(() => requestAnimationFrame(finish))
})

const SeatReservationPanel = ({ state, checkout, dbBookingHref, prepareBooking, onRetry }: {
	state: Async<ReservationComparison>
	checkout: ReservationProviderRegistry['checkout']
	dbBookingHref: string | null
	prepareBooking: (providerId: string, train: ReservationTrainQuote) => Promise<ReservationBooking | null>
	onRetry: () => void
}) => {
	const [openingProvider, setOpeningProvider] = useState<string | null>(null)
	const [openingTrain, setOpeningTrain] = useState<ReservationTrainQuote | null>(null)
	const [checkoutError, setCheckoutError] = useState<string | null>(null)
	/**
	 * Which of the handoff's two real awaits is running (22a, 2026-09-18): the
	 * fresh quote, then the checkout. Two steps because the code has two; a
	 * third segment or a timed bar would show progress nobody measured.
	 */
	const [openingStep, setOpeningStep] = useState<'price' | 'checkout' | null>(null)
	const openingRef = useRef(false)
	if (state.kind === 'idle' || state.kind === 'loading') {
		return <p className="caption">DB und Reservierungsanbieter werden live gepr&uuml;ft ...</p>
	}
	if (state.kind === 'error') {
		return (
			<>
				<p className="caption">Der Preisvergleich konnte nicht abgeschlossen werden.</p>
				<button type="button" className="text-action" onClick={onRetry}>Erneut pr&uuml;fen</button>
			</>
		)
	}
	if (state.kind !== 'ready') return null

	const { reference, providers, best } = state.value
	const available = providers.filter(
		(result): result is Extract<ReservationProviderResult, { kind: 'available' }> => result.kind === 'available',
	)
	const hasError = providers.some(result => result.kind === 'error')
	const normalized = available.filter(result => result.priceEur !== null)
		.sort((left, right) => (left.priceEur ?? Infinity) - (right.priceEur ?? Infinity))
	const coverage = reference.kind === 'unavailable' || reference.kind === 'error'
		? normalized[0] ?? (available.length === 1 ? available[0] : null)
		: null
	const selected = best ?? coverage
	const otherOffers = available.filter(result => result !== selected && (
		reference.kind !== 'available' ||
		(result.priceEur !== null && result.priceEur < reference.priceEur)
	))
	const openingOffer = available.find(result => result.providerId === openingProvider) ?? null
	const openingName = openingTrain?.providerName ?? openingOffer?.providerName
	const openCheckout = async (
		offer: Extract<ReservationProviderResult, { kind: 'available' }>,
		train: ReservationTrainQuote,
	): Promise<void> => {
		if (openingRef.current) return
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
			if (!checkout || !booking || booking.automation !== 'same-origin-webview') {
				throw new Error('Reservierungs-Checkout konnte nicht aktualisiert werden')
			}
			setOpeningStep('checkout')
			await checkout.open(booking.url)
		} catch (error) {
			const expired = error instanceof Error && error.message.toLowerCase().includes('abgelaufen')
			setCheckoutError(expired
				? `Die vorbereiteten ${train.providerName ?? offer.providerName}-Daten sind abgelaufen. Pr\u00fcfe den Preis erneut.`
				: `${train.providerName ?? offer.providerName} konnte die Reservierung nicht \u00f6ffnen. Pr\u00fcfe den Preis erneut und versuche es noch einmal.`)
		} finally {
			openingRef.current = false
			setOpeningProvider(null)
			setOpeningTrain(null)
			setOpeningStep(null)
		}
	}
	const trainBooking = (
		offer: Extract<ReservationProviderResult, { kind: 'available' }>,
		train: ReservationTrainQuote,
		index: number,
		alternative = false,
	): ReactNode => {
		const className = alternative ? 'text-action' : 'book is-quiet sparcheck-provider-action'
		const name = train.providerName ?? offer.providerName
		const label = offer.trains.length > 1
			? `Bei ${name} reservieren \u00b7 ${train.train.line} (${index + 1}/${offer.trains.length})`
			: `Bei ${name} reservieren`
		const opening = openingProvider === offer.providerId && openingTrain === train
		return train.booking.automation === 'direct-link'
			? <ExternalBookingAction key={`${train.train.line}-${train.train.departure}`} className={className} href={train.booking.url}>
				{label}<ExternalIcon />
			</ExternalBookingAction>
			: <button
				key={`${train.train.line}-${train.train.departure}`} type="button" className={className}
				disabled={openingProvider !== null} aria-busy={opening || undefined}
				onClick={() => void openCheckout(offer, train)}
			>
				{opening ? `${name} wird ge\u00f6ffnet ...` : label}
				{opening ? <span className="sparcheck-provider-spinner" aria-hidden="true" /> : <ExternalIcon />}
			</button>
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
			{selected && <SparcheckOffer title={selected.providerName}
				price={selected.priceEur === null ? providerMoney(selected)
					: <>{selected.price.currency !== 'EUR' && 'ca. '}{formatEuro(selected.priceEur)} {'\u20ac'}</>}>
				{selected.trains.map((train, index) => trainBooking(selected, train, index))}
			</SparcheckOffer>}
			{openingOffer && openingStep && (
				<ol className="check-steps" aria-label="Schritte der Reservierung">
					<li className={openingStep === 'price' ? 'is-now' : 'is-done'} aria-current={openingStep === 'price' ? 'step' : undefined}>
						Preis wird gepr&uuml;ft
					</li>
					<li className={openingStep === 'checkout' ? 'is-now' : ''} aria-current={openingStep === 'checkout' ? 'step' : undefined}>
						Checkout wird ge&ouml;ffnet
					</li>
				</ol>
			)}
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
			{selected && isCdReservationProvider(selected) && <p className="caption">
				{selected.providerId === 'mixed' ? '\u010cD weist seine Pl\u00e4tze zu' : '\u010cD weist den Platz zu'}
			</p>}
			{dbBookingHref && <ExternalBookingAction className="book is-quiet" href={dbBookingHref}>
				{selected ? <>Oder bei DB im Sitzplan w&auml;hlen</> : <>Bei DB im Sitzplan w&auml;hlen</>}<ExternalIcon />
			</ExternalBookingAction>}
			{otherOffers.length > 0 && (
				<details className="reservation-other-offers">
					<summary>Weitere Reservierungsangebote ({otherOffers.length})</summary>
					<ul>
						{otherOffers.map(offer => (
							<li key={offer.providerId}>
								<span>
									<strong>{offer.providerName}</strong>
									<span className="caption">{providerMoney(offer)}</span>
								</span>
								<div>
									{offer.trains.map((train, index) => <div key={`${train.train.line}-${train.train.departure}`}>
										{trainBooking(offer, train, index, true)}
									</div>)}
								</div>
							</li>
						))}
					</ul>
				</details>
			)}
			{checkoutError && (
				<>
					<p className="caption" role="alert">{checkoutError}</p>
					<button
						type="button"
						className="text-action"
						onClick={() => { setCheckoutError(null); onRetry() }}
					>
						Preis erneut pr&uuml;fen
					</button>
				</>
			)}
			{hasError && (
				<button type="button" className="text-action" onClick={onRetry}>Erneut pr&uuml;fen</button>
			)}
		</div>
	)
}

const sellerTradeoffText = (tradeoff: SellerFareTradeoff): string => {
	if (tradeoff.kind === 'train-binding') return 'Nur zuggebunden; das DB-Ticket ist flexibler.'
	if (tradeoff.kind === 'validity') return 'Nur auf der gew\u00e4hlten Verbindung g\u00fcltig.'
	if (tradeoff.kind === 'refund') {
		return tradeoff.candidate === 'not-permitted'
			? 'Nicht stornierbar.'
			: 'Stornierung nur gegen Geb\u00fchr.'
	}
	if (tradeoff.kind === 'exchange') {
		return tradeoff.candidate === 'not-permitted'
			? 'Nicht umbuchbar.'
			: 'Umbuchung nur gegen Geb\u00fchr.'
	}
	if (tradeoff.kind === 'seat-reservation') return 'Sitzplatz nicht enthalten.'
	return 'Nahverkehr am Start oder Ziel nicht enthalten.'
}

const sellerMoney = (amount: number, currency: string): string => {
	if (currency === 'EUR') return `${formatEuro(amount)} \u20ac`
	const value = Number.isInteger(amount) ? String(amount) : amount.toFixed(2).replace('.', ',')
	return `${value} ${currency}`
}

export const SellerCheckout = ({
	outcome, checkout, prepareHref, className = 'book', label: requestedLabel,
}: {
	outcome: SellerAuditOutcome
	checkout: SellerQuoteRegistry['checkout']
	prepareHref?: () => Promise<string | null>
	className?: string
	label?: string
}) => {
	const [opening, setOpening] = useState(false)
	const [error, setError] = useState<string | null>(null)
	const offer = outcome.bestSaving?.quote ?? outcome.coverage[0]?.quote ?? null
	if (!offer) return null
	const internal = offer.booking.href.startsWith('bahnsparer-seller:')

	const open = async (): Promise<void> => {
		if (!checkout || opening) return
		setOpening(true)
		setError(null)
		try {
			const prepared = prepareHref ? await prepareHref() : offer.booking.href
			if (!prepared?.startsWith('bahnsparer-seller:')) {
				throw new Error('Seller checkout could not be refreshed')
			}
			await checkout.open(prepared)
		} catch {
			setError('Der vorbereitete Anbieter-Checkout konnte nicht ge\u00f6ffnet werden.')
		} finally {
			setOpening(false)
		}
	}

	const label = requestedLabel ?? `Bei ${offer.seller.name} buchen`
	return (
		<>
			{internal
				? checkout && (
					<button type="button" className={className} disabled={opening} onClick={() => void open()}>
						{opening ? 'Checkout wird vorbereitet ...' : label}
					</button>
				)
				: (
					<ExternalBookingAction className={className} href={offer.booking.href}>
						{label}
					</ExternalBookingAction>
				)}
			{error && <p className="caption" role="alert">{error}</p>}
		</>
	)
}

export const SellerPanel = ({ state, onRetry }: {
	state: Async<SellerAuditOutcome>
	onRetry: () => void
}) => {
	if (state.kind === 'idle' || state.kind === 'loading') {
		return <p className="caption">Die Fahrpreise passender Bahnen werden automatisch live verglichen ...</p>
	}
	if (state.kind === 'error') {
		return (
			<>
				<p className="caption">Der Anbieter-Vergleich konnte nicht abgeschlossen werden.</p>
				<button type="button" className="text-action" onClick={onRetry}>Erneut pr&uuml;fen</button>
			</>
		)
	}
	if (state.kind === 'none') return null

	const outcome = state.value
	const best = outcome.bestSaving
	const coverage = outcome.coverage[0] ?? null
	if (best) {
		const approximatePrice = best.approximate
			? best.reference.total.amount - best.savingEur
			: null
		return (
			<SparcheckOffer className="seller-saving" title={best.quote.fareName}
				price={<span className="seller-price">{sellerMoney(best.quote.total.amount, best.quote.total.currency)}</span>}>
				<p className="caption seller-saving-verdict">
					<strong>{Math.round(best.percent)} % g&uuml;nstiger bei {best.quote.seller.name}</strong>
				</p>
				<p className="caption">
					{approximatePrice !== null && <> {'\u00b7'} ca. {formatEuro(approximatePrice)} {'\u20ac'}</>}
					{' statt '}{formatEuro(best.reference.total.amount)} {'\u20ac'} bei der DB
				</p>
				<p className="caption">
					Dieselbe Verbindung, {best.quote.fareName}; vollst&auml;ndiger Preis live gepr&uuml;ft.
				</p>
				{best.tradeoffs.length > 0
					? <p className="caption"><strong>Daf&uuml;r:</strong>{' '}
						{best.tradeoffs.map(sellerTradeoffText).join(' ')}</p>
					: <p className="caption">Tarifbedingungen gleichwertig oder besser.</p>}
				{best.rate && (
					<p className="caption">
						Euro-N&auml;herung mit EZB-Referenzkurs vom {longDate(best.rate.observedOn)}.
						{' '}Karten- oder Fremdw&auml;hrungsgeb&uuml;hren sind nicht eingerechnet.
					</p>
				)}
			</SparcheckOffer>
		)
	}

	if (coverage) {
		return (
			<SparcheckOffer className="seller-saving" title={<>Kompletter Preis bei {coverage.quote.seller.name}</>}
				price={<span className="seller-price">{sellerMoney(coverage.quote.total.amount, coverage.quote.total.currency)}</span>}>
				<p className="caption">
					{coverage.quote.total.currency !== 'EUR' && coverage.approximateEur !== null && (
						<> {'\u00b7'} ca. {formatEuro(coverage.approximateEur)} {'\u20ac'}</>
					)}
				</p>
					<p className="caption">Kein vollst&auml;ndiger DB-Preis; daher keine Ersparnis.</p>
			</SparcheckOffer>
		)
	}

	if (outcome.providerFailures.length > 0) {
		return (
			<>
				<p className="caption">Nicht alle passenden Anbieter konnten gepr&uuml;ft werden.</p>
				<button type="button" className="text-action" onClick={onRetry}>Erneut pr&uuml;fen</button>
			</>
		)
	}
	if (outcome.referenceState === 'unverified' || outcome.referenceState === 'error') {
		return <p className="caption">Die Tarifbedingungen lie&szlig;en sich nicht sicher vergleichen.</p>
	}
	return <p className="caption">Kein nachweislich g&uuml;nstigeres vergleichbares Angebot gefunden.</p>
}

const connectorFare = (journey: CompletedOperatorJourney, side: 'access' | 'egress'): string => {
	const connector = journey[side]
	if (!connector) return ''
	if (connector.fare.kind === 'deutschland-ticket') return 'mit Deutschlandticket'
	if (connector.fare.kind === 'paid') return `${formatEuro(connector.fare.amount)} \u20ac`
	return connector.fare.knownAmount === null
		? 'Preis unbekannt'
		: `mindestens ${formatEuro(connector.fare.knownAmount)} \u20ac`
}

const OperatorJourneyPanel = ({
	state, selectedId, selectable = true, operatorBookHref, options, ownsDeutschlandTicket, onSelect, onRetry,
}: {
	state: Async<CompletedOperatorJourney[]>
	selectedId: string | null
	/** False for a comparison the traveller only reads: no journey becomes the leg's total. */
	selectable?: boolean
	operatorBookHref: string | null
	options: FareOptions
	ownsDeutschlandTicket: boolean
	onSelect: (id: string) => void
	onRetry: () => void
}) => {
	if (state.kind === 'loading') {
		return <p className="caption">Die App sucht passende Bahnverbindungen vor und nach der Anbieterfahrt ...</p>
	}
	if (state.kind === 'error') {
		return (
			<>
				<p className="error">Die Gesamtreise konnte nicht gepr&uuml;ft werden. {state.message}</p>
				<button type="button" className="link" onClick={onRetry}>Gesamtreise erneut pr&uuml;fen</button>
			</>
		)
	}
	if (state.kind === 'none') {
		return <p className="caption">Keine passende Bahnverbindung zur Anbieterfahrt gefunden.</p>
	}
	if (state.kind !== 'ready') return null

	return (
		<div className="operator-journeys">
			{state.value.map((journey, index) => {
				const complete = journey.fare.kind === 'complete'
				const chosen = complete && journey.id === selectedId
				const both = state.value.length === 1
				const title = !complete
					? 'Unvollst\u00e4ndige Gesamtreise'
					: both
					? 'G&uuml;nstigste und schnellste Gesamtreise'
					: index === 0 ? 'G&uuml;nstigste Gesamtreise' : 'Schnellste Gesamtreise'
				return (
					<section className="operator-journey" key={journey.id}>
						<div className="operator-journey-head">
							<h6>{title}</h6>
							{journey.fare.kind === 'complete' && (
								<strong className="num">{formatEuro(journey.fare.total)} {'\u20ac'}</strong>
							)}
						</div>
						{complete && journey.departure && journey.arrival && journey.durationMs !== null && (
							<p className="caption">
								{formatClock(journey.departure)}{'\u2013'}{formatClock(journey.arrival)}
								{', '}{formatDuration(journey.durationMs)}
								{journey.changes !== null && <>{', '}{journey.changes === 0
									? 'direkt'
									: `${journey.changes} ${journey.changes === 1 ? 'Umstieg' : 'Umstiege'}`}</>}
							</p>
						)}
						{!complete && (
							<p className="notice is-warn">
									<AlertIcon /> Gesamtpreis unbekannt: {formatEuro(journey.fare.operatorPrice)} {'\u20ac'}
									{' '}f&uuml;r die Anbieterfahrt; Bahnverbindung fehlt oder ist nur teilweise bepreist.
							</p>
						)}
						<ul className="operator-chain">
							{journey.access && (
								<li>
									<span>Anreise mit der Bahn</span>
									<span className="caption">{connectorFare(journey, 'access')}</span>
								</li>
							)}
							<li>
								<span>{journey.operatorTrip.operator}</span>
								<span className="caption">{operatorMoney(journey.operatorTrip)}</span>
							</li>
							{journey.egress && (
								<li>
									<span>Weiterfahrt mit der Bahn</span>
									<span className="caption">{connectorFare(journey, 'egress')}</span>
								</li>
							)}
						</ul>
						{selectable && complete && !chosen && (
							<button type="button" className="link" onClick={() => onSelect(journey.id)}>
								Diese Gesamtreise verwenden
							</button>
						)}
						{selectable && chosen && <p className="caption">F&uuml;r den Gesamtpreis ausgew&auml;hlt.</p>}
						{journey.access && journey.departureEndpoint.station && (
							<ExternalBookingAction
								className="book is-quiet"
								href={connectionShopLink(
									journey.origin,
									journey.departureEndpoint.station,
									journey.access.connection.departure,
									journey.access.fare.kind === 'deutschland-ticket'
										? { ...options, deutschlandTicketOnly: true }
										: options,
									{ direct: journey.access.connection.changes === 0, ownsDeutschlandTicket },
								)}
							>
								Anreise bei bahn.de &ouml;ffnen
							</ExternalBookingAction>
						)}
						{operatorBookHref && (
							<ExternalBookingAction className="book is-quiet" href={operatorBookHref}>
								Anbieterfahrt buchen
							</ExternalBookingAction>
						)}
						{journey.egress && journey.arrivalEndpoint.station && (
							<ExternalBookingAction
								className="book is-quiet"
								href={connectionShopLink(
									journey.arrivalEndpoint.station,
									journey.destination,
									journey.egress.connection.departure,
									journey.egress.fare.kind === 'deutschland-ticket'
										? { ...options, deutschlandTicketOnly: true }
										: options,
									{ direct: journey.egress.connection.changes === 0, ownsDeutschlandTicket },
								)}
							>
								Weiterfahrt bei bahn.de &ouml;ffnen
							</ExternalBookingAction>
						)}
					</section>
				)
			})}
				<p className="caption">
					Getrennte Tickets: mindestens 30 Minuten Puffer; Fahrgastrechte je Ticket.
				</p>
		</div>
	)
}

const connectionFareOptions = (
	options: FareOptions,
	connection: Connection | null,
): FareOptions => {
	const firstClass = connection?.firstClass ?? options.firstClass
	if (firstClass === options.firstClass) return options
	return {
		...options,
		firstClass,
		deutschlandTicketOnly: firstClass ? false : options.deutschlandTicketOnly,
	}
}

/**
 * What both halves of a leg - its card and its checks - read off it: the
 * connection as it may be shown, the options in the class it was priced in,
 * and the operator that sells it when it is not DB's.
 */
const useLegContext = (
	leg: SummaryLeg,
	options: FareOptions,
	operators: OperatorProvider[],
	hiddenOperators: string[],
) => {
	const connection = safeDeutschlandTicketConnection(leg.connection)
	const effectiveOptions = useMemo(
		() => connectionFareOptions(options, connection),
		[connection?.firstClass, options],
	)
	/*
	 * Free, and the reason the whole check can exist without a request budget:
	 * `serves()` reads shipped data, so an operator that does not run this route
	 * costs nothing to rule out and renders no heading at all.
	 */
	const active = useMemo(
		() => activeOperators(
			operators, leg.origin, leg.destination, effectiveOptions, hiddenOperators, 'dayList',
		),
		[operators, leg.origin, leg.destination, effectiveOptions, hiddenOperators],
	)
	/** That operator's own checkout, for a leg chosen away from DB. */
	const operatorOwner = useMemo(() => {
		if (!leg.operatorTrip) return null
		return active.find(entry => entry.provider.id === leg.operatorTrip?.providerId) ?? null
	}, [active, leg.operatorTrip])
	const bookOperatorLink = useMemo(() => operatorOwner && leg.operatorTrip
		? operatorOwner.provider.bookingLink(
			operatorOwner.route, leg.isoDay, effectiveOptions, leg.operatorTrip,
		)
		: null, [operatorOwner, leg.operatorTrip, leg.isoDay, effectiveOptions])
	const bookOperatorHref = bookOperatorLink?.href || leg.operatorTrip?.booking?.href || null
	const refreshOperatorBooking = async (trip: OperatorTrip): Promise<string | null> => {
		const owner = active.find(entry => entry.provider.id === trip.providerId)
		if (!owner) return null
		const refreshed = await owner.provider.day(owner.route, leg.isoDay, effectiveOptions)
		const match = refreshed.find(candidate => candidate.id === trip.id) ??
			refreshed.find(candidate => candidate.providerId === trip.providerId &&
				candidate.departure === trip.departure && candidate.arrival === trip.arrival &&
				candidate.departureStation === trip.departureStation &&
				candidate.arrivalStation === trip.arrivalStation)
		if (!match) return null
		const link = owner.provider.bookingLink(owner.route, leg.isoDay, effectiveOptions, match)
		return link.precision === 'fare' && link.href.startsWith('bahnsparer-seller:')
			? link.href
			: null
	}
	return { connection, effectiveOptions, active, bookOperatorLink, bookOperatorHref, refreshOperatorBooking }
}

/**
 * One leg as a card (2026-08 design): which direction and day, the chosen
 * train as the shared row, and Aendern. The itinerary stays one tap away
 * behind the row's own details control.
 */
const LegCard = ({
	leg, roundTrip, operators, hiddenOperators, options, ownsDeutschlandTicket, sellerRegistry,
	searchFirstClass, onEdit, onTrack,
}: {
	leg: SummaryLeg
	roundTrip: boolean
	operators: OperatorProvider[]
	hiddenOperators: string[]
	options: FareOptions
	ownsDeutschlandTicket: boolean
	sellerRegistry: SellerQuoteRegistry
	/** The class the SEARCH asked for; a row in another class says its own. */
	searchFirstClass: boolean
	onEdit: () => void
	/** Opens the live journey companion, when this leg is a DB connection. */
	onTrack?: () => void
}) => {
	const { table: delays, model, arrivalWindowModel } = useScoreSource()
	const [expanded, setExpanded] = useState(false)
	const [shareOutcome, setShareOutcome] = useState<ShareOutcome | null>(null)
	const { connection, effectiveOptions, bookOperatorLink, bookOperatorHref, refreshOperatorBooking } =
		useLegContext(leg, options, operators, hiddenOperators)
	const operatorEndpoints = useMemo(
		() => leg.operatorTrip
			? operatorTripEndpointMatch(leg.operatorTrip, leg.origin, leg.destination)
			: null,
		[leg.operatorTrip, leg.origin, leg.destination],
	)
	const needsOperatorCompletion = operatorEndpoints !== null && !operatorEndpoints.comparable
	const punctual = connection ? weakestLeg(connection, delays) : null

	const share = async (): Promise<void> => {
		if (!connection) return
		const outcome = await openShareSheet(shareConnection(
			connection,
			{ from: leg.origin, to: leg.destination },
			leg.isoDay,
			connectionShopLink(leg.origin, leg.destination, connection.departure, effectiveOptions, {
				direct: connection.changes === 0,
				ownsDeutschlandTicket,
			}),
			punctual,
		))
		setShareOutcome(outcome)
	}

	return (
		<section className="card summary-leg">
			<div className="summary-leg-head">
				<span className="best-mark is-first-class summary-leg-chip">
					{roundTrip ? LABELS[leg.key] : 'Deine Fahrt'} {'\u00b7'} {shortDate(leg.isoDay)}
				</span>
				<button type="button" className="link-button caption" onClick={onEdit}>&Auml;ndern</button>
			</div>

			{/*
			  * A leg bought from another operator.
			  *
			  * Rendered instead of the DB row, not beside it - the traveller chose
			  * one train, and showing two would leave the price at the bottom
			  * ambiguous. The hand-off below goes to that operator's own checkout.
			  */}
			{leg.operatorTrip && (
				<div className="summary-alt">
					<p className="hint">
						<span className="operator-tag">{leg.operatorTrip.operator}</span>
						{' '}
						{needsOperatorCompletion && <span className="caption">Anbieterfahrt </span>}
						<strong className="num">{operatorMoney(leg.operatorTrip)}</strong>
					</p>
					<p className="caption">
						{formatClock(leg.operatorTrip.departure)}{'\u2013'}{formatClock(leg.operatorTrip.arrival)}
						{', '}{formatDuration(leg.operatorTrip.durationMs)}
						{', '}{leg.operatorTrip.changes === 0 ? 'direkt' : `${leg.operatorTrip.changes} Umstiege`}
						{leg.operatorTrip.departureStation.length > 0 && <>{' \u00b7 ab '}{leg.operatorTrip.departureStation}</>}
						{leg.operatorTrip.className && <>{' \u00b7 '}{leg.operatorTrip.className}</>}
					</p>
					{leg.operatorTrip.priceApproximation && (
						<p className="caption">
							EZB-Kurs vom {longDate(leg.operatorTrip.priceApproximation.observedOn)}.
							{' '}Karten- oder Fremdw&auml;hrungsgeb&uuml;hren sind nicht enthalten.
						</p>
					)}
					{/*
					  * Said plainly, because it is the one thing that differs from
					  * every other trip this app assembles: this leg is not bought at
					  * bahn.de, and a traveller who misses that buys the wrong ticket.
					  */}
						<p className="caption">
							{needsOperatorCompletion
								? 'Nur Anbieterfahrt; An- und Weiterfahrt fehlen.'
								: 'Buchung beim Anbieter, nicht bei bahn.de.'}
						</p>
					{bookOperatorHref && (
						<>
							<ProviderCheckoutAction
								href={bookOperatorHref}
								label={`Bei ${leg.operatorTrip.operator} buchen`}
								checkout={sellerRegistry.checkout}
								prepareHref={() => refreshOperatorBooking(leg.operatorTrip as OperatorTrip)}
								className="book"
							/>
							{/*
							  * The shop opens on the DAY, not on this departure - its
							  * public URL takes a route and a date and nothing finer
							  * (checked 2026-08-09: no ride parameter, and no booking
							  * URL in its own API response). So the departure to pick
							  * is named here rather than left to be hunted for.
							  */}
							{(bookOperatorLink?.precision ?? leg.operatorTrip.booking?.precision) !== 'fare' && <p className="caption">
								{bookOperatorLink?.precision === 'destination' && <>
									W&auml;hle dort {leg.origin.name}, {longDate(leg.isoDay)} und{' '}
								</>}
								{bookOperatorLink?.precision !== 'destination' && <>W&auml;hle dort </>}
								die Abfahrt {formatClock(leg.operatorTrip.departure)}
								{leg.operatorTrip.departureStation.length > 0 && <> ab {leg.operatorTrip.departureStation}</>}.
							</p>}
						</>
					)}
				</div>
			)}

			{!leg.operatorTrip && connection
				? (
					<ul className="connections">
						<ConnectionRow
							showArrivalSummary={false}
							connection={connection}
							expanded={expanded}
							// A second-class search can end on the first-class comparison row,
							// and `legHref` below already books that choice as `kl=1`. An
							// overview that then reads "2. Klasse" is the app disagreeing with
							// its own booking link. Same rule as the picker's rows: the fare
							// can raise the class, the query alone cannot lower it.
							firstClass={effectiveOptions.firstClass}
							showClass={effectiveOptions.firstClass !== searchFirstClass}
							{...(connection.endpoints
								? { trainNote: <>{leg.key === 'inbound' ? 'ab' : 'nach'} {leg.key === 'inbound' ? leg.origin.name : leg.destination.name}</> }
								: {})}
							delays={delays}
							score={connection && delays && model
								? scoreConnection(connection, delays, model, arrivalWindowModel ?? undefined)
								: null}
							action={(
								<>
									{onTrack && connection.changes > 0 && (
										<button type="button" className="chip-button" onClick={onTrack}>Reise verfolgen</button>
									)}
									<button
										type="button"
										className="chip-button summary-share"
										aria-label={shareOutcome === 'unavailable'
											? 'Verbindung teilen nicht m\u00f6glich'
											: 'Verbindung teilen'}
										aria-live="polite"
										onClick={() => void share()}
									>
										<ShareIcon /> {shareButtonLabel(shareOutcome, 'Teilen', 'Kopiert')}
									</button>
								</>
							)}
							onToggle={() => setExpanded(current => !current)}
						/>
					</ul>
				)
				: !leg.operatorTrip && (
					<p className="muted">
						Keine einzelne Verbindung vorhanden. Den Tagespreis buchst du &uuml;ber die Tages&uuml;bersicht bei bahn.de.
					</p>
				)}
		</section>
	)
}

/**
 * Every check that costs a request, one row each, for one leg; the summary
 * gathers both legs' rows in its one Sparchecks card (2026-09 design, 2b).
 * The savings checks start on their own the moment the summary opens; the
 * missed-connection and connector checks run automatically too. Results stay
 * independent, so one unavailable source does not turn the whole answer into
 * a generic failure.
 */
const LegChecks = ({
	leg, roundTrip, api, pool, operators, hiddenOperators, options, ownsDeutschlandTicket,
	reservationRegistry, sellerRegistry,
	operatorCompletion, selectedOperatorJourneyId, onOperatorCompletion, onSelectOperatorJourney,
	dticket, onDticket, sellerAudit, onSellerAudit, onRows, onProgress,
}: {
	leg: SummaryLeg
	roundTrip: boolean
	/** Whether this leg has any row, so the card around the rows can hide when no leg has one. */
	onRows: (key: SummaryLeg['key'], has: boolean) => void
	/**
	 * How many of this leg's automatic checks have answered (1a, 2026-09-18).
	 * Counted from the same states the rows read, never from a clock: a failed
	 * check has answered too and keeps its retry.
	 */
	onProgress: (key: SummaryLeg['key'], done: number, total: number) => void
	api: DbApi
	pool: RequestPool
	operators: OperatorProvider[]
	reservationRegistry: ReservationProviderRegistry
	sellerRegistry: SellerQuoteRegistry
	/** Provider ids the traveller switched off. */
	hiddenOperators: string[]
	options: FareOptions
	ownsDeutschlandTicket: boolean
	operatorCompletion: Async<CompletedOperatorJourney[]>
	selectedOperatorJourneyId: string | null
	dticket: Async<DTicketOffer>
	onDticket: (state: Async<DTicketOffer>) => void
	/** The parent's copy, which a booking refresh can replace after this row answered. */
	sellerAudit?: Async<SellerAuditOutcome>
	onSellerAudit: (state: Async<SellerAuditOutcome>) => void
	onOperatorCompletion: (state: Async<CompletedOperatorJourney[]>) => void
	onSelectOperatorJourney: (id: string) => void
}) => {
	const { table: delays, model } = useScoreSource()
	const [split, setSplit] = useState<Async<SplitResult>>({ kind: 'idle' })
	const [covered, setCovered] = useState<Async<Connection>>({ kind: 'idle' })
	const [operatorComparison, setOperatorComparison] = useState<Async<OperatorComparison>>({ kind: 'idle' })
	const [reservation, setReservation] = useState<Async<ReservationComparison>>({ kind: 'idle' })
	const [seller, setSeller] = useState<Async<SellerAuditOutcome>>({ kind: 'idle' })
	/*
	 * The row reports every result upward, so the two copies are the same
	 * object - until a tap on "Bei ... buchen" re-asks the shop. When that answer
	 * drops the offer, the footer stops offering it, and the row must not keep
	 * promising the saving (Pixel 7a, 2026-09-18: CD on Berlin -> Praha).
	 */
	useEffect(() => {
		if (sellerAudit && sellerAudit !== seller) setSeller(sellerAudit)
	}, [sellerAudit])
	const [missed, setMissed] = useState<Async<RescueResult>>({ kind: 'idle' })
	/** The D-Ticket purchase answer for a party without one, per connection, started with the automatic audit. */
	const [purchaseAnswer, setPurchaseAnswer] = useState<{ key: string, state: Async<DTicketPurchase> }>({
		key: '', state: { kind: 'idle' },
	})
	/** The operator's corridor completed with the DB feeder, on the traveller's tap. */
	const [partJourney, setPartJourney] = useState<Async<CompletedOperatorJourney[]>>({ kind: 'idle' })
	const [savingsStarted, setSavingsStarted] = useState(false)
	/** The trip behind the comparison, so its link can narrow to that departure. */
	const [operatorBest, setOperatorBest] = useState<OperatorTrip | null>(null)
	// Two fast taps read the same state snapshot, so a state check cannot stop
	// the second request. A ref is mutated synchronously and can.
	const inFlight = useRef<Record<string, true>>({})

	const { connection, effectiveOptions, active, bookOperatorLink, bookOperatorHref, refreshOperatorBooking } =
		useLegContext(leg, options, operators, hiddenOperators)
	const operatorEndpoints = useMemo(
		() => leg.operatorTrip
			? operatorTripEndpointMatch(leg.operatorTrip, leg.origin, leg.destination)
			: null,
		[leg.operatorTrip, leg.origin, leg.destination],
	)
	const needsOperatorCompletion = operatorEndpoints !== null && !operatorEndpoints.comparable

	/*
	 * The first at-risk change of the chosen train, read the same way the tier
	 * chips read it: the planned window against the fitted probability, worse
	 * reading wins. The FIRST one, deliberately - miss it and every later
	 * change of the journey is moot. Free to compute; the check below is what
	 * costs requests, and only on its own tap.
	 */
	const riskyTransfer = useMemo(() => {
		if (!connection || !delays || !model) return null
		const trains = connection.legs.filter(one => one.product !== 'WALK')
		if (trains.length < 2) return null
		const probabilities = legTransferProbabilities(connection.legs, delays, model)
		for (let index = 1; index < trains.length; index++) {
			const gap = transferMinutes(trains[index - 1].arrival, trains[index].departure)
			if (gap === null) continue
			const tier = transferTier(gap, probabilities[index - 1] ?? null)
			if (transferAtRisk(tier)) return { onward: trains[index], gap }
		}
		return null
	}, [connection, delays, model])

	const checkMissed = async (): Promise<void> => {
		if (!connection || !riskyTransfer || inFlight.current.missed) return
		inFlight.current.missed = true
		setMissed({ kind: 'loading' })
		try {
			// Through the shared pool like every other summary check. The two
			// calls are wrapped one by one, never nested - a pooled task that
			// re-enters the pool deadlocks (bahnsparer-db-api.md).
			const pooled: DbApi = {
				...api,
				locations: (query, opt) => pool.run(() => api.locations(query, opt)),
				journeysAt: (from, to, at, opts, extras) =>
					pool.run(() => api.journeysAt(from, to, at, opts, extras)),
			}
			const result = await withinCheckDeadline(findRescue(
				pooled,
				riskyTransfer.onward.from,
				leg.destination.name,
				// From one minute after the missed train leaves: the question is
				// "what is the NEXT one", not "which train am I missing".
				rescueSearchTime(riskyTransfer.onward.departure, 1),
				connection.arrival,
				{ line: riskyTransfer.onward.line, departure: riskyTransfer.onward.departure },
				effectiveOptions,
				{
					transfer: riskyTransfer.onward.fromExtId,
					destination: leg.destination.extId,
					resolvedDestination: leg.destination,
				},
			))
			setMissed({ kind: 'ready', value: result })
		} catch (error) {
			setMissed({ kind: 'error', message: errorOf(error) })
		} finally {
			delete inFlight.current.missed
		}
	}
	const canSplit = connection !== null &&
		connection.price !== null &&
		!connection.hasPartialPrice &&
		splitCandidates(connection).length > 0
	// The whole Deutschlandticket check hangs on the boxes in Reisende: a party
	// without a single ticked D-Ticket gets no panel, no purchase arithmetic and
	// no request for either. Only a mixed party is also told what the missing
	// tickets would cost.
	const canDticket = connection !== null && hasDeutschlandTicket(effectiveOptions.travellers)
	const canDticketPurchase = canDticket && effectiveOptions.travellers.some(traveller =>
		traveller.type !== 'HUND' && traveller.type !== 'KLEINKIND' &&
		traveller.deutschlandTicket !== true)
	/*
	 * A party without a D-Ticket automatically sees whether buying one pays off
	 * (Max, 2026-09-30), only for a
	 * complete fare on a connection the ticket can cover at least in part.
	 */
	const canPurchaseCheck = connection !== null && !canDticket &&
		typeof connection.price === 'number' && !connection.hasPartialPrice &&
		effectiveOptions.travellers.some(traveller => traveller.type !== 'HUND' && traveller.type !== 'KLEINKIND') &&
		(canRetainDeutschlandTicketCoverage(connection) || mixesDeutschlandTicketLegs(connection))
	const purchaseKey = connection ? `${connection.departure}|${connection.refreshToken}` : ''
	const purchase: Async<DTicketPurchase> = purchaseAnswer.key === purchaseKey
		? purchaseAnswer.state
		: { kind: 'idle' }
	const purchaseTickets = effectiveOptions.travellers
		.filter(traveller => traveller.type !== 'HUND' && traveller.type !== 'KLEINKIND').length
	/*
	 * One request per reservable train, or null when the connection has none
	 * (2026-09-05): a transfer no longer hides the check, the ICE behind two
	 * regional legs is still compared, and two ICEs are summed against DB's one
	 * fee for the whole journey.
	 */
	const reservationRequest = useMemo(() => {
		const requests = seatReservationRequests(connection, effectiveOptions.firstClass)
		return requests.length > 0 ? requests : null
	}, [connection, effectiveOptions.firstClass])
	const dbReservationBookingHref = useMemo(
		() => connection && reservationRequest
			? seatReservationShopLink(
				leg.origin, leg.destination, connection.departure, effectiveOptions,
				{ direct: connection.changes === 0 },
			)
			: null,
		[connection, reservationRequest, leg.origin, leg.destination, effectiveOptions],
	)
	const sellerRequest = useMemo(
		() => connection
			? sellerQuoteRequestForConnection(
				connection, leg.origin, leg.destination, effectiveOptions, sellerRegistry.aliases,
			)
			: null,
		[connection, leg.origin, leg.destination, effectiveOptions, sellerRegistry.aliases],
	)
	const canSellers = useMemo(() => {
		if (!sellerRequest) return false
		return sellerRegistry.providers.some(provider => {
			try {
				return provider.blocks(sellerRequest) === null
			} catch {
				return false
			}
		})
	}, [sellerRequest, sellerRegistry.providers])
	/*
	 * Why no shop was asked, said on the row instead of hiding it (mydealz
	 * 2026-09-08: two readers took a missing row for a check that failed).
	 * The route is the usual reason; a party or class no shop can price is the
	 * other. Null when a shop was asked, or when this build has no shops.
	 */
	const sellersSkipped = useMemo((): string | null => {
		if (canSellers || sellerRegistry.providers.length === 0 || connection === null) return null
		if (!sellerRequest) return 'nicht pr\u00fcfbar'
		const codes = new Set(sellerRegistry.providers.map(provider => {
			try {
				return provider.blocks(sellerRequest)?.code ?? 'route'
			} catch {
				return 'route'
			}
		}))
		if (codes.size === 1 && codes.has('route')) return 'kein Shop verkauft diese Strecke'
		if (codes.has('party')) return 'kein Shop kann diese Reisenden berechnen'
		if (codes.has('travel-class')) return 'kein Shop verkauft diese Klasse'
		return 'kein Shop passt zu dieser Fahrt'
	}, [canSellers, connection, sellerRegistry.providers, sellerRequest])

	/** Somebody runs the route but cannot price this party - worth saying. */
	const blocked = useMemo(
		() => blockedReason(
			operators, leg.origin, leg.destination, effectiveOptions, hiddenOperators, 'dayList',
		),
		[operators, leg.origin, leg.destination, effectiveOptions, hiddenOperators],
	)
	const omittedOperators = useMemo(
		() => blockedOperators(
			operators, leg.origin, leg.destination, effectiveOptions, hiddenOperators, 'dayList',
		)
			.map(entry => operatorOmissionMessage(entry.name, entry.blocker, entry.reason)),
		[operators, leg.origin, leg.destination, effectiveOptions, hiddenOperators],
	)
	/*
	 * The long-distance part behind a regional feeder (2026-09-06): Mindelheim
	 * -> Berlin is outside every operator's network, Muenchen -> Berlin is not.
	 * Asked only when the whole leg has nobody to ask - an operator serving the
	 * whole route already answers for its corridor - and still free of requests
	 * until the day is priced.
	 */
	const part = useMemo(() => connection ? longDistancePart(connection) : null, [connection])
	const partActive = useMemo(
		() => part && active.length === 0 && blocked === null
			? activeOperators(
				operators, part.origin, part.destination, effectiveOptions, hiddenOperators, 'dayList',
			)
			: [],
		[part, active.length, blocked, operators, effectiveOptions, hiddenOperators],
	)
	const partOnly = partActive.length > 0
	const operatorPool = partOnly ? partActive : active

	const checkSplit = async (): Promise<void> => {
		if (!connection || inFlight.current.split) return
		inFlight.current.split = true
		const planned = splitCandidates(connection).length
		setSplit({ kind: 'loading', checked: 0, total: planned })
		try {
			const result = await findSplit(api, connection, leg.origin, leg.destination, effectiveOptions, {
				pool,
				sellerResolver: sellerRegistry.providers.length > 0 ? createSplitSellerResolver(sellerRegistry) : undefined,
				vouchers,
				onProgress: (checked, total) => setSplit({ kind: 'loading', checked, total }),
			})
			setSplit(result ? { kind: 'ready', value: result } : { kind: 'none' })
		} catch (error) {
			setSplit({ kind: 'error', message: errorOf(error) })
		} finally {
			delete inFlight.current.split
		}
	}

	const checkDeutschlandTicket = async (includePurchase = false): Promise<DTicketOffer | null> => {
		if (!connection || inFlight.current.dticket) return null
		inFlight.current.dticket = true
		onDticket({ kind: 'loading' })
		setCovered({ kind: 'loading' })
		try {
			const offer = await withinCheckDeadline(deutschlandTicketOfferForConnection(
				api, leg.origin.id, leg.destination.id, connection, effectiveOptions, pool,
				{ includePurchase },
			))
			onDticket(offer ? { kind: 'ready', value: offer } : { kind: 'none' })
			setCovered(offer?.covered ? { kind: 'ready', value: connection } : { kind: 'none' })
			return offer
		} catch (error) {
			onDticket({ kind: 'error', message: errorOf(error) })
			setCovered({ kind: 'error', message: errorOf(error) })
			return null
		} finally {
			delete inFlight.current.dticket
		}
	}

	const checkPurchase = async (): Promise<void> => {
		if (!connection || inFlight.current.purchase) return
		inFlight.current.purchase = true
		const key = purchaseKey
		setPurchaseAnswer({ key, state: { kind: 'loading' } })
		try {
			const result = await withinCheckDeadline(deutschlandTicketPurchaseForConnection(
				api, leg.origin.id, leg.destination.id, connection, effectiveOptions, pool,
			))
			setPurchaseAnswer({ key, state: result ? { kind: 'ready', value: result } : { kind: 'none' } })
		} catch (error) {
			setPurchaseAnswer({ key, state: { kind: 'error', message: errorOf(error) } })
		} finally {
			delete inFlight.current.purchase
		}
	}

	const checkOperators = async (dbPrice: number | null = connection?.price ?? null): Promise<void> => {
		if (inFlight.current.operatorComparison) return
		inFlight.current.operatorComparison = true
		setOperatorComparison({ kind: 'loading' })

		// A party no provider can express is settled before any request, because
		// pricing it would price somebody else.
		if (blocked !== null) {
			setOperatorComparison({ kind: 'ready', value: { kind: 'blocked', blocker: blocked } })
			delete inFlight.current.operatorComparison
			return
		}

		try {
			const best = cheapestTrip(await withinCheckDeadline(cheapestPerProvider(operatorPool, leg.isoDay, effectiveOptions)))
			setOperatorBest(best)
			const summary = best === null ? emptyOperatorDay() : {
				price: best.price,
				...(best.originalPrice ? { originalPrice: best.originalPrice } : {}),
				...(best.priceApproximation ? { priceApproximation: best.priceApproximation } : {}),
				departure: best.departure,
				arrival: best.arrival,
				durationMs: best.durationMs,
				changes: best.changes,
				operators: [best.operator],
				departureStation: best.departureStation,
				arrivalStation: best.arrivalStation,
			}
			setOperatorComparison({
				kind: 'ready',
				value: compareOperatorDay(
					dbPrice ?? leg.dayPrice,
					connection?.hasPartialPrice === true,
					summary,
					effectiveOptions,
					// A corridor price is never end to end: the feeder is not in it.
					best === null || (!partOnly && operatorTripEndpointMatch(best, leg.origin, leg.destination).comparable),
				),
			})
		} catch (error) {
			setOperatorComparison({ kind: 'error', message: errorOf(error) })
		} finally {
			delete inFlight.current.operatorComparison
		}
	}

	const checkReservation = async (): Promise<void> => {
		if (!connection || !reservationRequest || inFlight.current.reservation) return
		inFlight.current.reservation = true
		setReservation({ kind: 'loading' })
		try {
			const referencePromise = (async (): Promise<DbReservationReference> => {
				if (!api.reservationPrice) return { kind: 'unavailable' }
				try {
					const price = await pool.run(() => api.reservationPrice!(connection, effectiveOptions))
					return price === null
						? { kind: 'unavailable' }
						: { kind: 'available', priceEur: price }
				} catch (error) {
					return { kind: 'error', message: errorOf(error) }
				}
			})()
			const providersPromise = quoteReservationProviders(
				reservationRegistry.providers,
				reservationRequest,
				reservationRegistry.currencyConverter,
			)
			const [reference, providers] = await withinCheckDeadline(Promise.all([referencePromise, providersPromise]))
			setReservation({ kind: 'ready', value: compareReservationPrices(reference, providers) })
		} catch (error) {
			setReservation({ kind: 'error', message: errorOf(error) })
		} finally {
			delete inFlight.current.reservation
		}
	}

	/**
	 * Refresh the selected train's one-use provider handoff on the actual tap.
	 * The comparison can sit open while the traveller reviews the summary; its
	 * five-minute checkout token must not be the thing that decides whether the
	 * later reservation action works. A changed price fails closed and leaves
	 * the existing "Preis erneut pr\u00fcfen" recovery in place.
	 */
	const prepareReservationBooking = async (
		providerId: string,
		selectedTrain: ReservationTrainQuote,
	): Promise<ReservationBooking | null> => {
		if (!reservationRequest || inFlight.current.reservationCheckout) return null
		const provider = reservationRegistry.providers.find(candidate => candidate.id === providerId)
		const request = reservationRequest.find(candidate =>
			candidate.train.number === selectedTrain.train.number &&
			candidate.train.fromExtId === selectedTrain.train.fromExtId &&
			candidate.train.toExtId === selectedTrain.train.toExtId &&
			candidate.train.departure === selectedTrain.train.departure &&
			candidate.train.arrival === selectedTrain.train.arrival)
		if (!provider || !request) return null

		inFlight.current.reservationCheckout = true
		try {
			const refreshed = await provider.quote(request)
			if (refreshed.kind !== 'available' ||
				refreshed.price.currency !== selectedTrain.price.currency ||
				Math.abs(refreshed.price.amount - selectedTrain.price.amount) > 0.005) return null
			return refreshed.booking
		} catch {
			return null
		} finally {
			delete inFlight.current.reservationCheckout
		}
	}

	// Personal DB vouchers: the DB reference a shop must beat is the post-voucher price.
	const vouchers = useVouchers()
	const checkSellers = async (): Promise<void> => {
		if (!connection || !canSellers || inFlight.current.seller) return
		inFlight.current.seller = true
		setSeller({ kind: 'loading' })
		onSellerAudit({ kind: 'loading' })
		try {
			const result = await withinCheckDeadline(runSellerAudit({
				connection,
				origin: leg.origin,
				destination: leg.destination,
				options: effectiveOptions,
				registry: sellerRegistry,
				loadDbFares: () => {
					if (!connection.refreshToken) return Promise.resolve([])
					return pool.run(() => api.fareLadder(
						connection.refreshToken as string,
						connection.departure,
						effectiveOptions,
					))
				},
				dbBookingHref: connectionShopLink(
					leg.origin, leg.destination, connection.departure, effectiveOptions,
					{ direct: connection.changes === 0, ownsDeutschlandTicket },
				),
				vouchers,
			}))
			const next: Async<SellerAuditOutcome> = result
				? { kind: 'ready', value: result }
				: { kind: 'none' }
			setSeller(next)
			onSellerAudit(next)
		} catch (error) {
			const next: Async<SellerAuditOutcome> = { kind: 'error', message: errorOf(error) }
			setSeller(next)
			onSellerAudit(next)
		} finally {
			delete inFlight.current.seller
		}
	}

	const canOperators = connection !== null && (active.length > 0 || blocked !== null || partOnly)
	const hasSavingsChecks = reservationRequest !== null || canSplit || canDticket || canPurchaseCheck ||
		canOperators || canSellers

	/**
	 * One automatic foreground audit, ordered by request cost.
	 *
	 * Cheap checks start first. Once the DB/D-Ticket reference is established,
	 * operator and split pricing share their wait through their existing pools.
	 * One slow operator must not delay an independent split result.
	 */
	const runSavingsAudit = async (): Promise<void> => {
		if (inFlight.current.savings) return
		inFlight.current.savings = true
		setSavingsStarted(true)
		// The split row acknowledges the audit immediately, while the cheap DB
		// reference is established before the independent price checks overlap.
		if (canSplit && connection) {
			setSplit({ kind: 'loading', checked: 0, total: splitCandidates(connection).length })
		}
		try {
			const reservationPromise = reservationRequest ? checkReservation() : Promise.resolve()
			const sellerPromise = canSellers ? checkSellers() : Promise.resolve()
			const purchasePromise = canPurchaseCheck ? checkPurchase() : Promise.resolve()
			const dticketOffer = canDticket
				? await checkDeutschlandTicket(canDticketPurchase)
				: null
			const operatorPromise = canOperators
				? checkOperators(dticketOffer?.price ?? connection?.price ?? null) : Promise.resolve()
			const splitPromise = canSplit ? checkSplit() : Promise.resolve()
			await Promise.all([reservationPromise, sellerPromise, purchasePromise, operatorPromise, splitPromise])
		} finally {
			delete inFlight.current.savings
		}
	}

	useEffect(() => {
		if (!hasSavingsChecks || savingsStarted) return
		void runSavingsAudit()
	}, [hasSavingsChecks, savingsStarted])

	const completeSelectedOperator = async (): Promise<void> => {
		if (!leg.operatorTrip || inFlight.current.operatorCompletion) return
		inFlight.current.operatorCompletion = true
		onOperatorCompletion({ kind: 'loading' })
		try {
			const journeys = await completeOperatorJourney({
				api,
				pool,
				trip: leg.operatorTrip,
				origin: leg.origin,
				destination: leg.destination,
				options: effectiveOptions,
				ownsDeutschlandTicket,
			})
			onOperatorCompletion(journeys.length > 0
				? { kind: 'ready', value: journeys }
				: { kind: 'none' })
			const cheapest = journeys.find(journey => journey.fare.kind === 'complete')
			if (cheapest) onSelectOperatorJourney(cheapest.id)
		} catch (error) {
			onOperatorCompletion({ kind: 'error', message: errorOf(error) })
		} finally {
			delete inFlight.current.operatorCompletion
		}
	}

	/**
	 * The corridor price plus the DB feeder, on the traveller's tap: one stop
	 * lookup and one or two pooled searches. Only a complete total may be
	 * compared with the through fare; a part price never is.
	 */
	const completePartJourney = async (): Promise<void> => {
		if (!operatorBest || inFlight.current.partJourney) return
		inFlight.current.partJourney = true
		setPartJourney({ kind: 'loading' })
		try {
			const journeys = await completeOperatorJourney({
				api,
				pool,
				trip: operatorBest,
				origin: leg.origin,
				destination: leg.destination,
				options: effectiveOptions,
				ownsDeutschlandTicket,
			})
			setPartJourney(journeys.length > 0 ? { kind: 'ready', value: journeys } : { kind: 'none' })
		} catch (error) {
			setPartJourney({ kind: 'error', message: errorOf(error) })
		} finally {
			delete inFlight.current.partJourney
		}
	}

	useEffect(() => {
		if (connection && riskyTransfer && missed.kind === 'idle') void checkMissed()
	}, [connection, riskyTransfer, missed.kind])
	useEffect(() => {
		if (needsOperatorCompletion && operatorCompletion.kind === 'idle') void completeSelectedOperator()
	}, [needsOperatorCompletion, operatorCompletion.kind])
	useEffect(() => {
		if (partOnly && operatorBest && partJourney.kind === 'idle') void completePartJourney()
	}, [partOnly, operatorBest, partJourney.kind])

	const hasMissedCheck = connection !== null && riskyTransfer !== null
	const hasRows = hasSavingsChecks || hasMissedCheck || needsOperatorCompletion
	// Before paint, so the card around the rows never flashes empty.
	useLayoutEffect(() => { onRows(leg.key, hasRows) }, [hasRows, leg.key, onRows])
	// Every applicable check starts automatically and contributes to progress.
	const automatic = [
		canSplit ? split.kind : null,
		canDticket ? dticket.kind : null,
		canPurchaseCheck ? purchase.kind : null,
		hasMissedCheck ? missed.kind : null,
		needsOperatorCompletion ? operatorCompletion.kind : null,
		partOnly && operatorBest ? partJourney.kind : null,
		canSellers ? seller.kind : null,
		reservationRequest
			? reservation.kind === 'ready' && seatComparisonFailed(reservation.value) ? 'error' : reservation.kind
			: null,
		canOperators ? operatorComparison.kind : null,
	].filter((kind): kind is NonNullable<typeof kind> => kind !== null)
	const answered = automatic.filter(kind => kind !== 'idle' && kind !== 'loading').length
	useLayoutEffect(() => {
		onProgress(leg.key, answered, automatic.length)
	}, [answered, automatic.length, leg.key, onProgress])
	if (!hasRows) return null

	const retry = (label: string, onRetry: () => void) => (
		<button type="button" className="link-button caption" onClick={onRetry}>{label}</button>
	)
	const failed = 'konnte nicht gepr\u00fcft werden'
	const running = <><span className="sparcheck-provider-spinner" aria-hidden="true" />{'wird gepr\u00fcft \u2026'}</>

	/* Sitzplatz: the cheapest seat as one line; the live prices behind it. */
	const seatSelected = reservation.kind === 'ready'
		? reservation.value.best ?? (() => {
			const available = reservation.value.providers.filter(
				(result): result is Extract<ReservationProviderResult, { kind: 'available' }> => result.kind === 'available',
			)
			const normalized = available.filter(result => result.priceEur !== null)
				.sort((left, right) => (left.priceEur ?? Infinity) - (right.priceEur ?? Infinity))
			return reservation.value.reference.kind === 'available'
				? null
				: normalized[0] ?? (available.length === 1 ? available[0] : null)
		})()
		: null
	/*
	 * The row IS the verdict, its caption the price evidence; the open panel
	 * repeats neither (store feedback, 2026-08-31). The verdict is the euro
	 * saving against DB's fee, like the other rows; the caption carries the
	 * euro price. A foreign fee shows in its own currency only in the open
	 * panel (Pixel review, 2026-09-08), and a failed provider check must not
	 * read as "kein Preis".
	 */
	const seatHit = reservation.kind === 'ready' && seatSelected !== null &&
		reservation.value.best === seatSelected && reservation.value.savingEur !== null
	const seatEuro: ReactNode = seatSelected === null
		? null
		: seatSelected.priceEur === null
			? providerMoney(seatSelected)
			: <>{(seatSelected.price.currency !== 'EUR' || seatSelected.approximate) && 'ca. '}{formatEuro(seatSelected.priceEur)} {'\u20ac'}</>
	const seatResult: ReactNode = reservation.kind === 'error'
		? failed
		: reservation.kind !== 'ready'
			? running
			: seatSelected
				? seatHit
					? <>{seatSelected.approximate && 'ca. '}{'\u2212'}{formatEuro(reservation.value.savingEur ?? 0)} {'\u20ac'}</>
					: <>ab <strong className="num">{seatEuro}</strong> &uuml;ber {reservationProviderNames(seatSelected)}</>
				: reservation.value.reference.kind === 'available'
					? <>DB <strong className="num">{formatEuro(reservation.value.reference.priceEur)} {'\u20ac'}</strong>{reservation.value.providers.length > 0 && (
						reservation.value.providers.some(result => result.kind === 'error')
							? ', Vergleich nicht pr\u00fcfbar'
							: ', kein g\u00fcnstigerer Preis'
					)}</>
					: seatComparisonFailed(reservation.value)
						? failed
						: 'kein Preis'
	/*
	 * Which trains the seat is for: named when the connection has trains that
	 * need none (the RE before the ICE) or when two are summed; counted from
	 * three, where names stop fitting the line.
	 */
	const seatTrainNames = (reservationRequest ?? []).map(request => request.train.line)
	const connectionTrains = connection ? connection.legs.filter(one => one.product !== 'WALK').length : 0
	const seatTrains: ReactNode = seatSelected && seatSelected.trains.length > 2
		? <>{seatSelected.trains.length} Z&uuml;ge {'\u00b7'} </>
		: seatSelected && (seatSelected.trains.length > 1 || connectionTrains > seatTrainNames.length)
			? <>{seatTrainNames.join(' + ')} {'\u00b7'} </>
			: null
	const seatNote: ReactNode = reservation.kind === 'ready' && seatSelected
		? reservation.value.reference.kind === 'available'
			? <>{seatTrains}{reservationProviderNames(seatSelected)} {'\u00b7'} {seatEuro} statt {formatEuro(reservation.value.reference.priceEur)} {'\u20ac'}</>
			: <>{seatTrains}DB {reservation.value.reference.kind === 'unavailable' ? 'nicht verf\u00fcgbar' : 'nicht pr\u00fcfbar'}</>
		: null

	/*
	 * Deutschlandticket: covered or not, in five words - and on the RE-to-ICE
	 * connection most travellers actually choose, the third answer: the
	 * regional part is covered and DB priced only the rest (2026-09-06).
	 */
	// The fourth answer (2026-09-08): a journey that leaves Germany. The ticket
	// ends at the border and DB priced the foreign rest, so the row says that
	// rather than "deckt diese Zuege nicht" - which reads as "no help at all".
	const dticketBorder = connection !== null && leavesGermany(connection)
	const dticketRest = dticket.kind === 'ready' && !dticket.value.covered && connection !== null &&
		(mixesDeutschlandTicketLegs(connection) || dticketBorder) &&
		dticket.value.saving !== null && dticket.value.saving > 0.01 && dticket.value.reference !== null
		? { saving: dticket.value.saving, price: dticket.value.price, reference: dticket.value.reference }
		: null
	const dticketResult: ReactNode = dticket.kind === 'error'
		? failed
		: dticket.kind === 'loading' || dticket.kind === 'idle'
			? running
			: dticket.kind === 'none'
				? 'kein vollst\u00e4ndiger Preis'
				: dticket.value.covered
					? <>deckt diese Z&uuml;ge {'\u00b7'} <strong className="num">{formatEuro(dticket.value.price)} {'\u20ac'}</strong></>
					: dticketRest
						? <>{'\u2212'}{formatEuro(dticketRest.saving)} {'\u20ac'}</>
						: 'deckt diese Z\u00fcge nicht'
	const dticketNote: ReactNode = dticketRest
		? <>{dticketBorder ? 'Bis zur Grenze mit D-Ticket' : 'Nahverkehr mit D-Ticket'} {'\u00b7'} Restpreis {formatEuro(dticketRest.price)} {'\u20ac'} statt {formatEuro(dticketRest.reference)} {'\u20ac'}</>
		: null

	/* Ticket-Shops: the same journey elsewhere. */
	const sellerBest = seller.kind === 'ready' ? seller.value.bestSaving : null
	const sellerCoverage = seller.kind === 'ready' ? seller.value.coverage[0] ?? null : null
	const sellerResult: ReactNode = seller.kind === 'error'
		? failed
		: seller.kind === 'loading' || seller.kind === 'idle'
			? running
			: seller.kind === 'none'
				? 'kein vergleichbares Angebot'
				: sellerBest
					? <>{'\u2212'}{formatEuro(sellerBest.savingEur)} {'\u20ac'}</>
					: sellerCoverage
						? <>kompletter Preis bei {sellerCoverage.quote.seller.name}</>
						: seller.value.providerFailures.length > 0
							? 'nicht alle Anbieter gepr\u00fcft'
							: 'kein g\u00fcnstigeres Angebot'

	/* Weitere Anbieter: FlixTrain and the like, priced for the same day. */
	const operatorValue = operatorComparison.kind === 'ready' ? operatorComparison.value : null
	const operatorHit = operatorValue?.kind === 'cheaper'
	const operatorResult: ReactNode = operatorComparison.kind === 'error'
		? failed
		: operatorComparison.kind === 'loading' || operatorComparison.kind === 'idle'
			? running
			: !operatorValue || operatorValue.kind === 'none'
				? 'kein anderer Anbieter an diesem Tag'
				: operatorValue.kind === 'blocked'
					? 'kein Vergleich m\u00f6glich'
					: operatorValue.kind === 'cheaper'
						? <>{'\u2212'}{operatorValue.operator.priceApproximation ? 'ca. ' : ''}{formatEuro(operatorValue.saving)} {'\u20ac'}</>
						: operatorValue.kind === 'dearer'
							? <>{operatorLabel(operatorValue.operator.operators)} {operatorValue.operator.priceApproximation ? 'ca. ' : ''}{formatEuro(operatorValue.saving < 0 ? Math.abs(operatorValue.saving) : operatorValue.saving)} {'\u20ac'} teurer</>
							: <>{operatorLabel(operatorValue.operator.operators)} {operatorValue.operator.priceApproximation ? 'ca. ' : ''}{formatEuro(operatorValue.operatorPrice)} {'\u20ac'}</>

	/*
	 * The corridor completed with the DB feeder (2026-09-06): only that total
	 * may stand against the through fare. Until the tap, the row carries the
	 * corridor price and names the part it is for.
	 */
	const partComplete = partJourney.kind === 'ready'
		? partJourney.value.find(journey => journey.fare.kind === 'complete') ?? null
		: null
	const partTotal = partComplete?.fare.kind === 'complete' ? partComplete.fare.total : null
	const partReference = (dticket.kind === 'ready' ? dticket.value.price : null) ?? connection?.price ?? leg.dayPrice
	const partSaving = partTotal !== null && partReference !== null
		? Number((partReference - partTotal).toFixed(2))
		: null
	const partHit = partSaving !== null && partSaving > 0.01
	const partOperator = operatorValue && operatorValue.kind !== 'none' && operatorValue.kind !== 'blocked'
		? operatorLabel(operatorValue.operator.operators)
		: null
	const partResult: ReactNode = !partOnly || partJourney.kind === 'idle'
		? null
		: partJourney.kind === 'loading'
			? running
			: partJourney.kind === 'error'
				? failed
				: partJourney.kind === 'none' || partTotal === null || partSaving === null
					? 'Gesamtpreis unbekannt'
					: partHit
						? <>{'\u2212'}{formatEuro(partSaving)} {'\u20ac'}</>
						: partSaving < -0.01
							? <>Gesamtreise {formatEuro(-partSaving)} {'\u20ac'} teurer</>
							: 'Gesamtreise gleich teuer'
	const partNote: ReactNode = !partOnly || !part
		? null
		: partTotal !== null && partReference !== null
			? <>{partOperator} {'\u00b7'} Gesamtreise {formatEuro(partTotal)} {'\u20ac'} statt {formatEuro(partReference)} {'\u20ac'}</>
			: <>nur {part.origin.name} {'\u2192'} {part.destination.name}</>

	/* Split-Tickets: the one row that becomes the green card in the design. */
	const splitBest = split.kind === 'ready' ? split.value.options[0] ?? null : null
	const splitResult: ReactNode = split.kind === 'error'
		? failed
		: split.kind === 'loading'
			? <>{running} {split.checked ?? 0}/{split.total ?? DEFAULT_MAX_CANDIDATES}</>
			: split.kind === 'idle'
				? running
				: splitBest
					? <>{splitBest.segments.some(segment => segment.seller?.approximate) && 'ca. '}{'\u2212'}{formatEuro(splitBest.saving)} {'\u20ac'}</>
					: split.kind === 'ready' && Boolean(split.value.sellerFailures?.length)
						? 'nicht vollst\u00e4ndig pr\u00fcfbar'
						: 'kein Vorteil'

	/*
	 * The work behind an empty answer (3a, 2026-09-18). "kein Vorteil" alone
	 * reads as if nothing happened; the counts are the ones the checks already
	 * keep - stops priced, shops resolved, operators queried - never an estimate.
	 */
	const splitWork = split.kind === 'ready' && !splitBest && split.value.candidatesChecked > 0
		? `${split.value.candidatesChecked} ${split.value.candidatesChecked === 1 ? 'Teilung' : 'Teilungen'} gepr\u00fcft`
		: null
	const sellersAsked = seller.kind === 'ready' ? seller.value.providerResults.length : 0
	const sellerWork = seller.kind === 'ready' && !sellerBest && !sellerCoverage && sellersAsked > 0
		? `${sellersAsked} ${sellersAsked === 1 ? 'Shop' : 'Shops'} gefragt`
		: null
	const operatorWork = !partOnly && operatorComparison.kind === 'ready'
		&& (!operatorValue || operatorValue.kind === 'none') && operatorPool.length > 0
		? `${operatorPool.length} Anbieter gefragt`
		: null

	/*
	 * The direction's one line (15a): which checks found money, which found
	 * something DB cannot offer, which failed, and how many had nothing. A
	 * closed group must never read "kein Vorteil" over a row the traveller
	 * needs - a seat only a provider sells, a ticket only a shop prices, or a
	 * check with a retry (Pixel 7a, 2026-09-18: "DB nicht verfuegbar, ab ca.
	 * 3,04 EUR ueber CD" sat under "2 geprueft - kein Vorteil").
	 */
	const hitNames = [
		splitBest !== null ? 'Split-Tickets' : null,
		dticketRest ? 'Deutschlandticket' : null,
		sellerBest !== null ? 'Ticket-Shops' : null,
		seatHit ? 'Sitzplatz' : null,
		(partOnly ? partHit : operatorHit) ? 'Weitere Anbieter' : null,
	].filter((name): name is string => name !== null)
	const offerNotes = [
		reservation.kind === 'ready' && seatSelected !== null && !seatHit
			? `Sitzplatz \u00fcber ${reservationProviderNames(seatSelected)}`
			: null,
		sellerBest === null && sellerCoverage ? `Ticket bei ${sellerCoverage.quote.seller.name}` : null,
	].filter((note): note is string => note !== null)
	const failedChecks = automatic.filter(kind => kind === 'error').length
	const quietChecks = Math.max(0, automatic.length - hitNames.length - offerNotes.length - failedChecks)
	const groupParts = [
		...(hitNames.length > 0 ? [hitNames.join(', ')] : []),
		...offerNotes,
		...(failedChecks > 0 ? [`${failedChecks} nicht gepr\u00fcft`] : []),
	]
	const groupCaption = answered < automatic.length
		? running
		: groupParts.length > 0
			? [...groupParts, ...(quietChecks > 0 ? [`${quietChecks} ohne Vorteil`] : [])].join(' \u00b7 ')
			: `${automatic.length} gepr\u00fcft \u00b7 kein Vorteil`
	const groupOpen = hitNames.length > 0 || offerNotes.length > 0 || failedChecks > 0

	return (
		<CheckGroup grouped={roundTrip} label={LABELS[leg.key]} caption={groupCaption} open={groupOpen}>
			{needsOperatorCompletion && (
				<CheckRow
					label={<>Gesamtreise</>}
					result={operatorCompletion.kind === 'idle' || operatorCompletion.kind === 'loading' ? running
						: operatorCompletion.kind === 'error' ? failed
						: operatorCompletion.kind === 'none' ? 'keine passende Bahnverbindung'
						: `${operatorCompletion.value.length} ${operatorCompletion.value.length === 1 ? 'Gesamtreise' : 'Gesamtreisen'}`}
					hit={operatorCompletion.kind === 'ready'}
				>
					{operatorCompletion.kind !== 'idle' && (
						<OperatorJourneyPanel
							state={operatorCompletion}
							selectedId={selectedOperatorJourneyId}
							operatorBookHref={bookOperatorHref}
							options={effectiveOptions}
							ownsDeutschlandTicket={ownsDeutschlandTicket}
							onSelect={onSelectOperatorJourney}
							onRetry={() => void completeSelectedOperator()}
						/>
					)}
				</CheckRow>
			)}

			{canSplit && (
				<CheckRow
					label={<>Split-Tickets</>}
					result={splitResult}
					hit={splitBest !== null}
					autoOpen={false}
					applied={false}
					{...(splitWork ? { note: splitWork } : {})}
					{...(splitBest ? { note: <>{splitBest.segments.length} Tickets {'\u00b7'} {splitBest.segments.some(segment => segment.seller?.approximate) && 'ca. '}{formatEuro(splitBest.total)} {'\u20ac'}</> } : {})}
					{...(split.kind === 'error' ? { action: retry('Erneut pr\u00fcfen', () => void checkSplit()) } : {})}
				>
					{(split.kind === 'ready' || split.kind === 'error') && (
						<SplitPanel
							state={split}
							options={effectiveOptions}
							ownsDeutschlandTicket={ownsDeutschlandTicket}
							checkout={sellerRegistry.checkout}
							refreshSeller={offer => refreshSplitSellerBooking(sellerRegistry, offer)}
						/>
					)}
				</CheckRow>
			)}

			{canDticket && (
				<CheckRow
					label={<>Deutschlandticket</>}
					result={dticketResult}
					hit={dticket.kind === 'ready' && (dticket.value.covered || dticketRest !== null)}
					{...(dticketNote ? { note: dticketNote } : {})}
				>
					{dticket.kind !== 'idle' && (
						<DTicketPanel
							offer={dticket}
							covered={covered}
							onRetry={() => void checkDeutschlandTicket(canDticketPurchase)}
							coveredHref={found => connectionShopLink(
								leg.origin,
								leg.destination,
								found.departure,
								{ ...effectiveOptions, firstClass: false, deutschlandTicketOnly: true },
								{ direct: found.changes === 0, ownsDeutschlandTicket: true },
							)}
						/>
					)}
				</CheckRow>
			)}

			{canPurchaseCheck && connection && (() => {
				const reference = connection.deutschlandTicketReferencePrice ?? connection.price as number
				const tickets = purchaseTickets === 1 ? <>Monatsticket</> : <>{purchaseTickets} Monatstickets</>
				if (purchase.kind !== 'ready') {
					return (
						<CheckRow
							label={<>Deutschlandticket</>}
							note={<>{tickets} {formatEuro(purchaseTickets * DEUTSCHLANDTICKET_MONTHLY_PRICE)} {'\u20ac'} statt Einzelfahrt?</>}
							result={purchase.kind === 'idle' || purchase.kind === 'loading' ? running
								: purchase.kind === 'error' ? failed
								: 'kein vollständiger Preis'}
							{...(purchase.kind === 'error' ? { action: retry('Erneut pr\u00fcfen', () => void checkPurchase()) } : {})}
						/>
					)
				}
				const value = purchase.value
				if (value.tripsToPayOff === null) {
					return <CheckRow label={<>Deutschlandticket</>} result="deckt diese Fahrt nicht ab" />
				}
				const cheaperNow = value.saving !== null && value.saving > 0.01
				return (
					<CheckRow
						label={<>Deutschlandticket</>}
						note={cheaperNow
							? <>schon f&uuml;r diese Fahrt g&uuml;nstiger</>
							: <>g&uuml;nstiger ab {value.tripsToPayOff} Fahrten im Monat</>}
						result={value.saving === null
							? ''
							: <>{cheaperNow ? '\u2212' : '+'}{formatEuro(Math.abs(value.saving))} {'\u20ac'}</>}
						hit
						applied={false}
					>
						<SparcheckOffer title={value.ticketsNeeded === 1 ? <>Monatsticket</> : <>{value.ticketsNeeded} Monatstickets</>}
							price={<>{formatEuro(value.purchaseCost)}{'\u00a0\u20ac'}</>}>
							<p className="caption dticket-fare">
								Mit D-Ticket: <strong className="num">{formatEuro(value.fareAfterPurchase)}{'\u00a0\u20ac'}</strong>
								{' '}Restpreis statt {formatEuro(reference)}{'\u00a0\u20ac'}.{' '}
								{value.tripsToPayOff === 1
									? <>Schon diese Fahrt wird g&uuml;nstiger.</>
									: <>Ab der {value.tripsToPayOff}. solchen Fahrt im selben Monat f&auml;hrst du g&uuml;nstiger.</>}
							</p>
						</SparcheckOffer>
						<p className="caption">
							Abo, monatlich k&uuml;ndbar {'\u00b7'} gilt nur im Nahverkehr
						</p>
						<ExternalBookingAction className="book is-quiet" href={DEUTSCHLANDTICKET_URL}>Bei der DB ansehen<ExternalIcon /></ExternalBookingAction>
					</CheckRow>
				)
			})()}

			{sellersSkipped !== null && (
				<CheckRow label={<>Ticket-Shops</>} result={sellersSkipped} hit={false} />
			)}
			{canSellers && (
				<CheckRow
					label={<>Ticket-Shops</>}
					result={sellerResult}
					hit={sellerBest !== null}
					{...(sellerWork ? { note: sellerWork } : {})}
					{...(sellerBest ? {
						note: <>{sellerBest.quote.seller.name} {'\u00b7'} {sellerMoney(sellerBest.quote.total.amount, sellerBest.quote.total.currency)} statt {formatEuro(sellerBest.reference.total.amount)} {'\u20ac'} bei der DB {'\u00b7'} {sellerBest.quote.fareName}</>,
					} : {})}
					{...(seller.kind === 'error' || (seller.kind === 'ready' && !sellerBest && !sellerCoverage && seller.value.providerFailures.length > 0)
						? { action: retry('Erneut pr\u00fcfen', () => void checkSellers()) }
						: {})}
				>
					{/* The seller's own checkout stands in the booking block below,
					    as the one primary; the card carries the facts. */}
					{seller.kind === 'ready' && (sellerBest || sellerCoverage) && (
						<SellerPanel state={seller} onRetry={() => void checkSellers()} />
					)}
				</CheckRow>
			)}

			{reservationRequest && (
				<CheckRow
					label={<>Sitzplatz</>}
					{...(seatNote ? { note: seatNote } : {})}
					result={seatResult}
					hit={seatHit}
					applied={false}
					{...(reservation.kind === 'error' ? { action: retry('Erneut pr\u00fcfen', () => void checkReservation()) } : {})}
				>
					{reservation.kind === 'ready' && (
						<SeatReservationPanel
							state={reservation}
							checkout={reservationRegistry.checkout}
							dbBookingHref={dbReservationBookingHref}
							prepareBooking={prepareReservationBooking}
							onRetry={() => void checkReservation()}
						/>
					)}
				</CheckRow>
			)}

			{canOperators && (
				<CheckRow
					label={<>Weitere Anbieter</>}
					result={partResult ?? operatorResult}
					hit={partOnly ? partHit : operatorHit}
					applied={false}
					{...(operatorWork ? { note: operatorWork } : {})}
					{...(partNote && operatorValue && operatorValue.kind !== 'none' && operatorValue.kind !== 'blocked'
						? { note: partNote }
						: !partOnly && operatorHit && operatorValue ? {
							note: <>{operatorLabel(operatorValue.operator.operators)}{operatorValue.operator.departure && operatorValue.operator.arrival && <> {'\u00b7'} {operatorValue.operator.priceApproximation ? 'ca. ' : ''}{formatEuro(operatorValue.operatorPrice)} {'\u20ac'} {'\u00b7'} {formatClock(operatorValue.operator.departure)}{'\u2013'}{formatClock(operatorValue.operator.arrival)}</>}</>,
						} : {})}
					{...(operatorComparison.kind === 'error'
						? { action: retry('Erneut pr\u00fcfen', () => void checkOperators()) }
						: partOnly && partJourney.kind === 'error'
								? { action: retry('Erneut pr\u00fcfen', () => void completePartJourney()) }
								: {})}
				>
					{(operatorComparison.kind === 'ready' || operatorComparison.kind === 'none') && (
						<OperatorPanel
							state={operatorComparison}
							checkout={sellerRegistry.checkout}
							prepareHref={operatorBest
								? () => refreshOperatorBooking(operatorBest)
								: undefined}
							bookHref={() => {
								// Prefer the provider that actually produced the fare, and hand
								// it the trip so the shop opens on that departure's stops.
								const owner = operatorBest
									? operatorPool.find(entry => entry.provider.id === operatorBest.providerId)
									: operatorPool[0]
								const link = owner
									? owner.provider.bookingLink(
										owner.route, leg.isoDay, effectiveOptions, operatorBest ?? undefined,
									)
									: null
								return link?.href || operatorBest?.booking?.href || ''
							}}
							bookingHint={operatorBest && bookOperatorLink?.precision !== 'fare'
								? `W\u00e4hle dort ${partOnly && part ? part.origin.name : leg.origin.name}, ${longDate(leg.isoDay)} und die Abfahrt ${formatClock(operatorBest.departure)} ab ${operatorBest.departureStation}.`
								: null}
							omitted={omittedOperators}
						/>
					)}
					{partOnly && partJourney.kind !== 'idle' && (
						<OperatorJourneyPanel
							state={partJourney}
							selectedId={null}
							selectable={false}
							operatorBookHref={operatorBest?.booking?.href ?? null}
							options={effectiveOptions}
							ownsDeutschlandTicket={ownsDeutschlandTicket}
							onSelect={() => undefined}
							onRetry={() => void completePartJourney()}
						/>
					)}
				</CheckRow>
			)}

			{/*
			  * The tier says "risky"; this says what missing it costs. One tap,
			  * up to two pooled requests (the transfer-station lookup and the
			  * onward search - the destination is already resolved), never run
			  * while browsing. docs/ideas/2026-08-20-falls-verpasst-ankunft.md.
			  */}
			{connection && riskyTransfer && (
				<CheckRow
					label={<>Falls der Anschluss verpasst wird{roundTrip && <> {'\u00b7'} {LABELS[leg.key]}</>}</>}
					result={missed.kind === 'idle' || missed.kind === 'loading' ? running
						: missed.kind === 'error' || (missed.kind === 'ready' && !missed.value.complete) ? 'Anfrage fehlgeschlagen'
						: missed.kind === 'ready' && missed.value.options.length === 0 ? 'DB nennt keine sp\u00e4tere Verbindung ans Ziel'
						: 'n\u00e4chste Verbindung'}
					hit={missed.kind === 'ready' && missed.value.complete && missed.value.options.length > 0}
					{...(missed.kind === 'idle' ? {
						note: `Der Umstieg in ${riskyTransfer.onward.from} hat ${riskyTransfer.gap} Minuten. Die App zeigt die n\u00e4chste Verbindung ab dort ans Ziel.`,
					} : {})}
					{...(missed.kind === 'error' || (missed.kind === 'ready' && !missed.value.complete)
						? { action: retry('Erneut pr\u00fcfen', () => void checkMissed()) }
						: {})}
				>
					{missed.kind === 'ready' && missed.value.complete && missed.value.options.length > 0 && (
						<MissedNext option={missed.value.options[0]} transfer={riskyTransfer.onward.from} />
					)}
				</CheckRow>
			)}
		</CheckGroup>
	)
}

/**
 * The link that books one leg: the exact train when one was chosen, otherwise
 * DB's best-price overview for that day.
 *
 * `d` is one flag for the WHOLE link, outbound and return alike, so on a
 * combined link it may only be set when both chosen trains are direct. A direct
 * outbound paired with a one-change return would otherwise filter the return
 * the traveller picked out of its own booking link.
 *
 * `kl` behaves the same way, and now has to: a second-class search can end with
 * a first-class connection chosen from the comparison row, so the class comes
 * from the CONNECTIONS rather than from the search. On a combined link it may
 * only say first class when every leg it covers is one - the leg-by-leg links
 * beside it are what a mixed trip books through, and `mixedBookingClass` below
 * is what puts that in words.
 */
const legHref = (
	leg: SummaryLeg,
	options: FareOptions,
	ownsDeutschlandTicket: boolean,
	returnLeg?: SummaryLeg,
): string => {
	const both = returnLeg
		? (returnLeg.connection
			? { returnDeparture: returnLeg.connection.departure }
			: { returnDay: returnLeg.isoDay })
		: {}
	const direct = leg.connection?.changes === 0 &&
		(returnLeg === undefined || returnLeg.connection?.changes === 0)
	const legOptions = connectionFareOptions(options, leg.connection)
	const firstClass = returnLeg === undefined
		? legOptions.firstClass
		: legOptions.firstClass && connectionFareOptions(options, returnLeg.connection).firstClass
	const booked = firstClass === legOptions.firstClass
		? legOptions
		: { ...legOptions, firstClass, deutschlandTicketOnly: firstClass ? false : legOptions.deutschlandTicketOnly }
	return leg.connection
		? connectionShopLink(leg.origin, leg.destination, leg.connection.departure, booked, {
			direct,
			ownsDeutschlandTicket,
			...both,
		})
		: dayShopLink(leg.origin, leg.destination, leg.isoDay, booked, { ownsDeutschlandTicket, ...both })
}

/**
 * The two directions use different stations, so no single link books both.
 *
 * Only possible when the search named a SECOND station and the day's list
 * offered its cheapest connection. `so`/`zo` are one pair for the whole
 * combined link, exactly like `d` and `kl` above, so the round-trip link would
 * quietly send the return to the station the outbound arrived at - which is the
 * one place the traveller is not.
 *
 * The away station is the outbound's destination and the return's origin,
 * because a round trip is the same pair reversed.
 */
export const mixedBookingStations = (legs: SummaryLeg[]): boolean => {
	const [out, back] = legs
	if (!out || !back) return false
	return out.destination.id !== back.origin.id
}

/**
 * The two legs were chosen in different classes, so no single link books both.
 *
 * Only possible in a second-class search, where the first-class comparison row
 * offers exactly one connection per day. Silence here would leave the combined
 * link quietly booking second class for a first-class choice.
 */
export const mixedBookingClass = (legs: SummaryLeg[]): boolean => {
	const chosen = legs.filter(leg => leg.connection)
	if (chosen.length < 2) return false
	const first = chosen[0].connection?.firstClass === true
	return chosen.some(leg => (leg.connection?.firstClass === true) !== first)
}

/**
 * When a same-day return leaves before the outbound has arrived.
 *
 * Both legs were chosen on their own screens, so nothing else compares the two
 * timestamps - and the day rule one step earlier ("not before the outbound
 * leaves") cannot see it, because both trains run on the same date.
 */
export const returnsTooEarly = (legs: SummaryLeg[]): boolean => {
	const [out, back] = legs
	if (!out?.connection || !back?.connection) return false
	// Parsed, not compared as text: DB stamps these with a Berlin offset, and two
	// instants either side of a DST change do not sort lexicographically in the
	// order they happen.
	return new Date(back.connection.departure).getTime() < new Date(out.connection.arrival).getTime()
}

const dticketStateKey = (leg: SummaryLeg): string =>
	`${leg.key}:${leg.connection?.departure ?? ''}:${leg.connection?.arrival ?? ''}`

const sellerStateKey = (leg: SummaryLeg): string =>
	`${leg.key}:${leg.connection?.departure ?? ''}:${leg.connection?.arrival ?? ''}`

interface SellerLegChoice {
	outcome: SellerAuditOutcome
	quote: SellerFareQuote
	approximateEur: number | null
	approximate: boolean
}

const sellerChoice = (state: Async<SellerAuditOutcome> | undefined): SellerLegChoice | null => {
	if (state?.kind !== 'ready') return null
	const saving = state.value.bestSaving
	if (saving) {
		return {
			outcome: state.value,
			quote: saving.quote,
			approximateEur: saving.reference.total.amount - saving.savingEur,
			approximate: saving.approximate,
		}
	}
	const coverage = state.value.coverage[0]
	return coverage ? {
		outcome: state.value,
		quote: coverage.quote,
		approximateEur: coverage.approximateEur,
		approximate: coverage.quote.total.currency !== 'EUR',
	} : null
}

export const TripSummary = ({
	legs, api, vendoApi, operators, hiddenOperators, options, nights, onEdit,
	reservationRegistry = EMPTY_RESERVATION_REGISTRY, sellerRegistry = EMPTY_SELLER_REGISTRY,
	onTrackJourney, onUntrackJourney, onTrackedFare, trackedKeys = [], watchOffer, pairs,
}: {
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
}) => {
	const roundTrip = legs.length > 1
	const ids = useId()
	const regionalLegs = legs.filter(leg => !leg.operatorTrip).map(leg => ({
		direction: leg.key, connection: leg.connection, origin: leg.origin, destination: leg.destination,
	}))
	const regionalKey = regionalSelectionKey(regionalLegs, options)
	const summaryFareClient = useMemo(() => createSummaryFareApi(api), [api, regionalKey])
	const [regionalProgress, setRegionalProgress] = useState({ key: '', done: 0, total: 0 })
	const reportRegionalProgress = useCallback((done: number, total: number): void => {
		setRegionalProgress(current => current.key === regionalKey && current.done === done && current.total === total
			? current : { key: regionalKey, done, total })
	}, [regionalKey])
	const trackingChoices = useMemo(() => legs
		.map(leg => ({ leg, connection: trackingConnection(leg) }))
		.filter((choice): choice is { leg: SummaryLeg, connection: Connection } => choice.connection !== null),
	[legs])
	const [tracked, setTracked] = useState<{ connection: Connection, title: string } | null>(null)
	/** Set the moment the switch tracks, so it reads on before `trackedKeys` catches up. */
	const [trackedNow, setTrackedNow] = useState(false)
	// The quiet fare questions for just-tracked connections without a usable
	// price, asked one at a time and set ONLY by the switch, so a summary
	// reopened later never asks again - "einmal und leise" is the contract.
	const [fareAsks, setFareAsks] = useState<Array<{ leg: SummaryLeg, connection: Connection }>>([])
	const [fareDraft, setFareDraft] = useState('')
	const [fareError, setFareError] = useState<string | null>(null)
	/** Which legs currently have a savings row, so the one card can hide when none has. */
	const [checkRows, setCheckRows] = useState<Partial<Record<SummaryLeg['key'], boolean>>>({})
	const reportRows = useCallback((key: SummaryLeg['key'], has: boolean): void => {
		setCheckRows(current => (current[key] === has ? current : { ...current, [key]: has }))
	}, [])
	// The directory is useful even when this trip has no comparable DB regional fare.
	const hasRegionalDirectory = legs.length > 0
	const hasChecks = Object.values(checkRows).some(Boolean) || hasRegionalDirectory
	/** Answered and total automatic checks per leg, for the card's one counter (1a). */
	const [checkProgress, setCheckProgress] = useState<
		Partial<Record<SummaryLeg['key'], { done: number, total: number }>>
	>({})
	const reportProgress = useCallback((key: SummaryLeg['key'], done: number, total: number): void => {
		setCheckProgress(current => (
			current[key]?.done === done && current[key]?.total === total
				? current
				: { ...current, [key]: { done, total } }
		))
	}, [])
	const regionalCounts = regionalProgress.key === regionalKey ? regionalProgress : { done: 0, total: 0 }
	const checksTotal = Object.values(checkProgress).reduce((sum, entry) => sum + (entry?.total ?? 0), 0) + regionalCounts.total
	const checksDone = Object.values(checkProgress).reduce((sum, entry) => sum + (entry?.done ?? 0), 0) + regionalCounts.done
	const checksRunning = checksTotal > 0 && checksDone < checksTotal
	/**
	 * Back from a provider (2b, 2026-09-18). A tap on any booking link in the
	 * foot marks the departure; the next time the page is visible again the
	 * follow-ups move up and ask. The app never learns whether a booking
	 * happened or at which shop, so it asks and claims nothing.
	 */
	const leftForBooking = useRef(false)
	const [returnedFromBooking, setReturnedFromBooking] = useState(false)
	useEffect(() => {
		const onVisibility = (): void => {
			if (document.visibilityState !== 'visible' || !leftForBooking.current) return
			leftForBooking.current = false
			setReturnedFromBooking(true)
		}
		document.addEventListener('visibilitychange', onVisibility)
		return () => document.removeEventListener('visibilitychange', onVisibility)
	}, [])
	const [operatorCompletions, setOperatorCompletions] = useState<
		Record<string, Async<CompletedOperatorJourney[]>>
	>({})
	const [selectedOperatorJourneys, setSelectedOperatorJourneys] = useState<Record<string, string>>({})
	const [dticketFares, setDticketFares] = useState<Record<string, Async<DTicketOffer>>>({})
	const [sellerAudits, setSellerAudits] = useState<Record<string, Async<SellerAuditOutcome>>>({})
	/*
	 * A shop checkout that the tap's refresh could not prepare. The button that
	 * held its own error unmounts with the offer, so the footer keeps the notice.
	 */
	const [sellerCheckoutFailed, setSellerCheckoutFailed] = useState(false)
	const sellerKeys = legs.map(sellerStateKey).join('|')
	useEffect(() => {
		setSellerCheckoutFailed(false)
	}, [sellerKeys])
	const anyDeutschlandTicket = hasDeutschlandTicket(options.travellers)
	const allDeutschlandTicket = allTravellersHaveDeutschlandTicket(options.travellers)
	const mixedDeutschlandTicket = anyDeutschlandTicket && !allDeutschlandTicket
	// Split, Deutschlandticket and connector fares are all foreground DB work, and
	// they share the session's one budget with the calendar scan and the day
	// detail rather than keeping a second one. A split check is up to fourteen
	// requests; spending them outside the pool that carries the 429 backoff is how
	// a search that already backed off gets undone by the screen after it.
	// `concurrency: 2` still caps this screen's own share of the pool.
	const savingsPool = foregroundPool()
	const loadRegionalFares = useCallback((connection: Connection, fareOptions: FareOptions): Promise<import('../lib/types.js').FareOffer[]> =>
		connection.refreshToken ? withinCheckDeadline(savingsPool.run(() => summaryFareClient.api.fareLadder(
			connection.refreshToken as string, connection.departure, fareOptions,
		))) : Promise.resolve([]), [summaryFareClient, savingsPool])
	const operatorStateKey = (leg: SummaryLeg): string => `${leg.key}:${leg.operatorTrip?.id ?? ''}`
	const sellerChoices = legs.map(leg => sellerChoice(sellerAudits[sellerStateKey(leg)]))
	const firstSellerChoice = sellerChoices[0] ?? null
	const refreshSellerBooking = async (
		index: number,
		providerId: string,
	): Promise<string | null> => {
		const leg = legs[index]
		const connection = leg ? safeDeutschlandTicketConnection(leg.connection) : null
		if (!leg || !connection) return null
		const effectiveOptions = connectionFareOptions(options, connection)
		const result = await runSellerAudit({
			connection,
			origin: leg.origin,
			destination: leg.destination,
			options: effectiveOptions,
			registry: sellerRegistry,
			loadDbFares: () => connection.refreshToken
				? savingsPool.run(() => summaryFareClient.api.fareLadder(
					connection.refreshToken as string,
					connection.departure,
					effectiveOptions,
				))
				: Promise.resolve([]),
			dbBookingHref: connectionShopLink(
				leg.origin, leg.destination, connection.departure, effectiveOptions,
				{ direct: connection.changes === 0, ownsDeutschlandTicket: allDeutschlandTicket },
			),
			vouchers,
		})
		const next: Async<SellerAuditOutcome> = result
			? { kind: 'ready', value: result }
			: { kind: 'none' }
		setSellerAudits(current => ({ ...current, [sellerStateKey(leg)]: next }))
		const choice = sellerChoice(next)
		const href = choice?.quote.providerId === providerId &&
			choice.quote.booking.href.startsWith('bahnsparer-seller:')
			? choice.quote.booking.href
			: null
		setSellerCheckoutFailed(href === null)
		return href
	}
	// A leg chosen at another operator costs THAT fare, not DB's day price -
	// summing the DB figure for a leg the traveller is not buying from DB would
	// state a total nobody pays.
	// A personal DB voucher lowers a DB leg's fare; one code per booking, so
	// each leg of a round trip may use one. A shop fare is what that shop
	// charges and stays as it is.
	const vouchers = useVouchers()
	const withVoucher = (price: number | null): number | null =>
		price === null ? null : applyVoucher(price, vouchers)?.price ?? price
	const prices = legs.map((leg, index) => {
		if (!leg.operatorTrip) {
			const seller = sellerChoices[index]
			if (seller?.approximateEur !== null && seller?.approximateEur !== undefined) {
				return seller.approximateEur
			}
			const connection = safeDeutschlandTicketConnection(leg.connection)
			if (connection && anyDeutschlandTicket) {
				const state = dticketFares[dticketStateKey(leg)]
				if (state?.kind === 'ready') return withVoucher(state.value.price)
				if (connection.deutschlandTicketCovered && !allDeutschlandTicket) return null
				return withVoucher(connection.price ?? leg.dayPrice)
			}
			return withVoucher(connection?.price ?? leg.dayPrice)
		}
		if (operatorTripEndpointMatch(leg.operatorTrip, leg.origin, leg.destination).comparable) {
			return leg.operatorTrip.price
		}
		const key = operatorStateKey(leg)
		const completion = operatorCompletions[key]
		const selectedId = selectedOperatorJourneys[key]
		if (completion?.kind !== 'ready' || !selectedId) return null
		const selected = completion.value.find(journey => journey.id === selectedId)
		return selected?.fare.kind === 'complete' ? selected.fare.total : null
	})
	/** Legs bought away from DB, which the one bahn.de link cannot cover. */
	const operatorLegs = legs.filter(leg => leg.operatorTrip)
	const dbLegs = legs.filter(leg => !leg.operatorTrip)
	/** A DB leg whose fare a voucher lowered - the total then says so. */
	const voucherApplied = legs.some((leg, index) => !leg.operatorTrip && sellerChoices[index] === null &&
		applyVoucher(safeDeutschlandTicketConnection(leg.connection)?.price ?? leg.dayPrice, vouchers) !== null)
	const sellerLegs = legs.filter((leg, index) => !leg.operatorTrip && sellerChoices[index] !== null)
	const hasSellerChoice = sellerLegs.length > 0
	const totalApproximate = sellerChoices.some(choice => choice?.approximate === true) ||
		legs.some(leg => leg.operatorTrip?.priceApproximation !== undefined)
	const total = prices.every(price => typeof price === 'number')
		? (prices as number[]).reduce((sum, price) => sum + price, 0)
		: null
	const totalCoveredByDeutschlandTicket = total === 0 && allDeutschlandTicket &&
		operatorLegs.length === 0 && dbLegs.length > 0 && dbLegs.every(leg => {
			const checked = dticketFares[dticketStateKey(leg)]
			return (leg.connection?.deutschlandTicketCovered === true &&
				canRetainDeutschlandTicketCoverage(leg.connection)) ||
				(checked?.kind === 'ready' && checked.value.covered && checked.value.price === 0)
		})
	// A partial fare covers part of the route, so a sum containing one is not
	// what the trip costs. Measured on Berlin -> Muenchen via Leipzig: a 39,99
	// EUR partial against a 63,99 EUR through fare. Presenting the first as the
	// total is how a fare app quietly lies, so the figure is labelled instead of
	// dropped - the traveller still needs to see what DB is selling.
	const partial = legs.some((leg, index) =>
		leg.connection?.hasPartialPrice === true && sellerChoices[index] === null)
	const operatorNeedsConnectors = legs.some(leg => leg.operatorTrip &&
		!operatorTripEndpointMatch(leg.operatorTrip, leg.origin, leg.destination).comparable)
	const incompleteOperator = legs.some(leg => leg.operatorTrip &&
		operatorNeedsConnectors &&
		prices[legs.indexOf(leg)] === null)
	const tooEarly = returnsTooEarly(legs)
	const mixedStations = mixedBookingStations(legs)
	const mixedClasses = mixedBookingClass(legs)
	const dticketUnchecked = anyDeutschlandTicket && legs.some(leg =>
		leg.connection !== null &&
		!(allDeutschlandTicket && leg.connection.deutschlandTicketCovered === true &&
			canRetainDeutschlandTicketCoverage(leg.connection)) &&
		dticketFares[dticketStateKey(leg)]?.kind !== 'ready')
	/** Who travels, in which class - said once, under the total (2026-08 design). */
	const bookedFirstClass = legs.some(leg => leg.connection?.firstClass === true) ||
		(legs.every(leg => !leg.connection) && options.firstClass)
	const partySummary = [
		travellerSummary(options.travellers.map(traveller => traveller.type)),
		bahnCardSummary(options.travellers),
		mixedClasses ? '1. und 2. Klasse' : bookedFirstClass || options.firstClass ? '1. Klasse' : '2. Klasse',
		roundTrip && nights !== null
			? nights === 0 ? 'am selben Tag zur\u00fcck' : `${nights} ${nights === 1 ? 'Nacht' : 'N\u00e4chte'}`
			: null,
		/*
		 * The bicycle is a search option, never a priced ticket: it tells DB to
		 * return connections that carry one, and DB then quotes the passengers.
		 * A traveller compared 48,99 EUR here with the 30 EUR he had paid for
		 * himself and his bike and rated the app one star (Play, 1.16.2). The
		 * caveat belongs on the line that makes the price claim.
		 */
		options.bikeCarriage ? 'ohne Fahrradkarte' : null,
	].filter((part): part is string => part !== null).join(' \u00b7 ')
	const bookedElsewhere = operatorLegs.length > 0 || hasSellerChoice

	const isTracked = (connection: Connection): boolean =>
		trackedKeys.includes(trackingKey(connection) ?? '')
	const allTracked = trackedNow ||
		(trackingChoices.length > 0 && trackingChoices.every(choice => isTracked(choice.connection)))
	/**
	 * The one switch that starts recording (2026-09 design, 2b): every chosen
	 * connection at once, each asked for its fare afterwards when the search
	 * knew none. A journey recorded HERE, in this session, comes back off with
	 * the switch (Entwurf E2, 2026-09-07); one that existed before the summary
	 * opened stays on and is removed under Fahrten, where its record lives.
	 */
	const undoableTracking = trackedNow && onUntrackJourney !== undefined
	const untrackAll = (): void => {
		if (!undoableTracking) return
		for (const choice of trackingChoices) onUntrackJourney?.(choice.connection)
		setFareAsks([])
		setFareDraft('')
		setFareError(null)
		setTrackedNow(false)
	}
	const trackAll = (): void => {
		if (allTracked) return
		const asks: Array<{ leg: SummaryLeg, connection: Connection }> = []
		for (const choice of trackingChoices) {
			if (isTracked(choice.connection)) continue
			onTrackJourney?.(choice.connection)
			// The one quiet moment to ask: the price just left the traveller's hand,
			// and trackJourney stored null for it.
			if (onTrackedFare && searchFareOf(choice.connection) === null) asks.push(choice)
		}
		setFareDraft('')
		setFareError(null)
		setFareAsks(asks)
		setTrackedNow(true)
	}
	const fareAsk = fareAsks[0] ?? null
	const nextFareAsk = (): void => {
		setFareAsks(current => current.slice(1))
		setFareDraft('')
		setFareError(null)
	}
	const fareForm: ReactNode = onTrackedFare && fareAsk && (
		<form
			className="journey-fare-editor trip-fare-ask"
			onSubmit={event => {
				event.preventDefault()
				const parsed = parseFareDraft(fareDraft)
				if (parsed === null || !Number.isFinite(parsed) || parsed <= 0) {
					setFareError('Gib einen Fahrpreis gr\u00f6\u00dfer als 0 Euro ein.')
					return
				}
				onTrackedFare(fareAsk.connection, parsed)
				nextFareAsk()
			}}
		>
			{roundTrip && (
				<p className="caption trip-fare-leg">
					<strong>{LABELS[fareAsk.leg.key]}</strong> {'\u00b7'} {shortDate(fareAsk.leg.isoDay)}
				</p>
			)}
			<label className="claim-fare">
				<span>Fahrpreis f&uuml;r diese Fahrt</span>
				<span className="claim-money">
					<input
						type="text"
						inputMode="decimal"
						value={fareDraft}
						aria-invalid={fareError !== null}
						placeholder="z. B. 89,90"
						onChange={event => setFareDraft(event.target.value)}
					/>
					<span className="claim-currency" aria-hidden="true">&euro;</span>
				</span>
			</label>
				<p className="caption claim-hint">
					F&uuml;r Fahrgastrechte. Bei Hin- und R&uuml;ckfahrt auf einem Ticket die H&auml;lfte eintragen.
				</p>
			{fareError && <p className="error" role="alert">{fareError}</p>}
			<div className="journey-fare-actions">
				<button type="submit" className="is-primary">Speichern</button>
				<button type="button" className="text-action" onClick={nextFareAsk}>
					Sp&auml;ter
				</button>
			</div>
		</form>
	)

	/** Only when DB still sells both legs as one purchase; see `.trip-booking` below. */
	const combinedDbBooking = operatorLegs.length === 0 && roundTrip && !hasSellerChoice &&
		!mixedStations && !mixedClasses

	return (
		<div className="trip-summary">
			<div className="trip-summary-main">
			<section className="trip-journeys" aria-label={roundTrip ? 'Deine Fahrten' : 'Deine Fahrt'}>
				{tooEarly && (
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

			{(totalApproximate || dticketUnchecked || partial || incompleteOperator || mixedDeutschlandTicket) && (
				<div className="trip-pay-notes">
					{totalApproximate && (
						<p className="caption">
								Euro-N&auml;herung zum EZB-Kurs; Karten- und Fremdw&auml;hrungsgeb&uuml;hren nicht enthalten.
						</p>
					)}

					{dticketUnchecked && (
						<p className="caption">
								D-Tickets werden je Person gepr&uuml;ft; bis dahin Preis ohne D-Ticket.
						</p>
					)}

					{partial && (
						<p className="notice is-warn">
							<AlertIcon />
							DB verkauft nur einen Teil der Strecke. Diese Summe ist nicht der
							Gesamtpreis der Reise.
						</p>
					)}

					{incompleteOperator && (
						<p className="notice is-warn">
								<AlertIcon /> Noch kein Gesamtpreis. Bahnverbindungen ab der tats&auml;chlichen
								{' '}Abfahrt und Ankunft pr&uuml;fen.
						</p>
					)}

					{mixedDeutschlandTicket && (
						<p className="notice is-warn">
								<AlertIcon /> bahn.de merkt das D-Ticket nur f&uuml;r die ganze Gruppe vor;
								{' '}andere Reisende getrennt buchen.
						</p>
					)}
				</div>
			)}

			{/*
			  * The total, the one primary and the truth line as the step's foot
			  * (2026-09 design, 2b): sticky above the tab bar like the Zug step's
			  * Weiter bar, so the decision stays in reach however far the legs,
			  * checks and follow-ups scroll.
			  */}
			<div
				className="trip-pay"
				onClickCapture={event => {
					if ((event.target as Element).closest('a[href]')) leftForBooking.current = true
				}}
			>
				{total !== null && (
					<div className="trip-total" aria-live="polite">
						<span className="trip-total-copy">
							<strong>
								{dticketUnchecked
									? 'Preis ohne D-Ticket'
									: totalCoveredByDeutschlandTicket ? 'Preis mit D-Ticket'
									: partial ? 'Summe'
										: totalApproximate ? (roundTrip ? 'Gesamt ca.' : 'Preis ca.')
											: roundTrip ? 'Gesamt' : 'Preis'}
							</strong>
							<span className="caption">{partySummary}</span>
						</span>
						<span className="trip-total-value num">{formatEuro(total)} {'\u20ac'}</span>
					</div>
				)}
				{total !== null && voucherApplied && (
					<p className="caption trip-total-note">
						mit DB-Gutschein &middot; den Code gibst du beim Bezahlen bei bahn.de ein
					</p>
				)}

				<div className="trip-booking">
					{/*
					  * Only when DB still has a leg in this trip. A journey chosen
					  * entirely at another operator has nothing to buy at bahn.de, and
					  * offering the link anyway sends the traveller to an empty basket.
					  */}
					{operatorLegs.length === 0 && roundTrip && !hasSellerChoice && (
						<>
							{combinedDbBooking && (
								<ExternalBookingAction
									className="book is-block-link"
									href={legHref(legs[0], options, allDeutschlandTicket, legs[1])}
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
												href={legHref(leg, options, allDeutschlandTicket)}
											>
												Nur {LABELS[leg.key]} buchen
											</ExternalBookingAction>
										))}
									</div>
								</>
							)}
						</>
					)}

					{operatorLegs.length === 0 && roundTrip && hasSellerChoice && (
						<>
							<p className="caption">
								Die g&uuml;nstigsten vollst&auml;ndigen Preise werden je Richtung verwendet:
							</p>
							{!mixedStations && !mixedClasses && (
								<ExternalBookingAction
									className="book is-quiet"
									href={legHref(legs[0], options, allDeutschlandTicket, legs[1])}
								>
									Hin- und R&uuml;ckfahrt bei bahn.de buchen
								</ExternalBookingAction>
							)}
							<div className="trip-actions">
								{legs.map((leg, index) => {
									const choice = sellerChoices[index]
									return choice
										? (
											<Fragment key={leg.key}>
												<SellerCheckout
													outcome={choice.outcome}
													checkout={sellerRegistry.checkout}
													prepareHref={() => refreshSellerBooking(index, choice.quote.providerId)}
													className="book is-quiet"
													label={`${LABELS[leg.key]} bei ${choice.quote.seller.name} buchen`}
												/>
												{(mixedStations || mixedClasses) && (
											<ExternalBookingAction
												className="book is-quiet"
												href={legHref(leg, options, allDeutschlandTicket)}
											>
												{LABELS[leg.key]} bei bahn.de buchen
											</ExternalBookingAction>
												)}
											</Fragment>
										)
										: (
									<ExternalBookingAction
										key={leg.key}
										className="book is-quiet"
										href={legHref(leg, options, allDeutschlandTicket)}
									>
										{LABELS[leg.key]} bei bahn.de buchen
									</ExternalBookingAction>
										)
								})}
							</div>
						</>
					)}

					{operatorLegs.length === 0 && !roundTrip && firstSellerChoice && (
						<div className="trip-actions">
							<SellerCheckout
								outcome={firstSellerChoice.outcome}
								checkout={sellerRegistry.checkout}
								prepareHref={() => refreshSellerBooking(0, firstSellerChoice.quote.providerId)}
								className="book is-block-link"
							/>
							<ExternalBookingAction
								className="book is-quiet"
								href={legHref(legs[0], options, allDeutschlandTicket)}
							>
								Bei bahn.de buchen
							</ExternalBookingAction>
						</div>
					)}

					{operatorLegs.length === 0 && !roundTrip && !firstSellerChoice && (
						<ExternalBookingAction
							className="book is-block-link"
							href={legHref(legs[0], options, allDeutschlandTicket)}
						>
							Bei bahn.de buchen <ExternalIcon />
						</ExternalBookingAction>
					)}

					{operatorLegs.length > 0 && dbLegs.length > 0 && (
						<div className="trip-actions">
							{dbLegs.map(leg => {
								const choice = sellerChoices[legs.indexOf(leg)]
								return choice
									? (
										<Fragment key={leg.key}>
											<SellerCheckout
												outcome={choice.outcome}
												checkout={sellerRegistry.checkout}
												prepareHref={() => refreshSellerBooking(
													legs.indexOf(leg), choice.quote.providerId,
												)}
												className="book is-quiet"
												label={`${LABELS[leg.key]} bei ${choice.quote.seller.name} buchen`}
											/>
											<ExternalBookingAction
												className="book is-quiet"
												href={legHref(leg, options, allDeutschlandTicket)}
											>
												{LABELS[leg.key]} bei bahn.de buchen
											</ExternalBookingAction>
										</Fragment>
									)
									: (
									<ExternalBookingAction
										key={leg.key}
										className="book is-quiet"
										href={legHref(leg, options, allDeutschlandTicket)}
									>
										{LABELS[leg.key]} bei bahn.de buchen
									</ExternalBookingAction>
									)
							})}
						</div>
					)}

					{/*
					  * A trip is not always one purchase any more.
					  *
					  * When a leg was chosen away from DB, the bahn.de link above cannot
					  * buy it - and a traveller who follows only that link travels on
					  * half a ticket. Naming both checkouts is the honest shape.
					  */}
					{operatorLegs.length > 0 && (
							<p className="caption">
								{operatorNeedsConnectors
									? 'Anbieterfahrt und Bahnverbindungen getrennt buchen.'
									: operatorLegs.length === legs.length
										? 'Diese Fahrt komplett beim anderen Anbieter buchen.'
								: `${operatorLegs.map(leg => LABELS[leg.key]).join(' und ')} buchst du beim anderen `
									+ 'Anbieter - der bahn.de-Link deckt sie nicht ab.'}
						</p>
					)}
					{sellerCheckoutFailed && (
						<p className="caption" role="alert">Der vorbereitete Anbieter-Checkout konnte nicht ge&ouml;ffnet werden.</p>
					)}
				</div>

				{/*
				  * One sentence, not two more buttons under the primary: the combined
				  * booking is the decision, a single direction the exception
				  * (2026-08-30 critique) - and the truth line closes it.
				  */}
				<p className="caption trip-summary-note">
					{combinedDbBooking && (
						<>
							Oder nur{' '}
							{legs.map((leg, index) => (
								<Fragment key={leg.key}>
									{index > 0 && <> {'\u00b7'} </>}
									<ExternalBookingAction
										href={legHref(leg, options, allDeutschlandTicket)}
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
			</div>
			</div>

			<div className="trip-summary-aside">
			{/*
			  * One card of checks for the whole trip (2026-09 design, 2b): each leg
			  * contributes its rows and stays mounted for their requests; the card
			  * hides while no leg has a row.
			  */}
			<section className="card trip-checks" hidden={!hasChecks} aria-labelledby={`${ids}-checks`}>
				<div className="trip-checks-head">
					<h2 id={`${ids}-checks`} className="trip-checks-title">Sparchecks</h2>
					{checksTotal > 0 && (
						<span className="caption num trip-checks-count" aria-live="polite">
							{checksRunning ? `${checksDone} von ${checksTotal} gepr\u00fcft` : `${checksTotal} gepr\u00fcft`}
						</span>
					)}
				</div>
				{checksRunning && (
					<div
						className="progress trip-checks-progress"
						role="progressbar"
						aria-label="Sparchecks"
						aria-valuemin={0}
						aria-valuemax={checksTotal}
						aria-valuenow={checksDone}
						aria-valuetext={`${checksDone} von ${checksTotal} gepr\u00fcft`}
					>
						<span style={{ transform: `scaleX(${checksDone / checksTotal})` }} />
					</div>
				)}
				{legs.map(leg => (
					<LegChecks
						key={leg.key}
						leg={leg}
						roundTrip={roundTrip}
						api={summaryFareClient.api}
						pool={savingsPool}
						operators={operators}
						reservationRegistry={reservationRegistry}
						sellerRegistry={sellerRegistry}
						hiddenOperators={hiddenOperators}
						options={options}
						ownsDeutschlandTicket={allDeutschlandTicket}
						dticket={dticketFares[dticketStateKey(leg)] ?? { kind: 'idle' }}
						onDticket={state => setDticketFares(current => ({
							...current,
							[dticketStateKey(leg)]: state,
						}))}
						sellerAudit={sellerAudits[sellerStateKey(leg)]}
						onSellerAudit={state => setSellerAudits(current => ({
							...current,
							[sellerStateKey(leg)]: state,
						}))}
						operatorCompletion={operatorCompletions[operatorStateKey(leg)] ?? { kind: 'idle' }}
						selectedOperatorJourneyId={selectedOperatorJourneys[operatorStateKey(leg)] ?? null}
						onOperatorCompletion={state => setOperatorCompletions(current => ({
							...current,
							[operatorStateKey(leg)]: state,
						}))}
						onSelectOperatorJourney={id => setSelectedOperatorJourneys(current => ({
							...current,
							[operatorStateKey(leg)]: id,
						}))}
						onRows={reportRows}
						onProgress={reportProgress}
					/>
				))}
				{hasRegionalDirectory && <RegionalTicketPanel
					legs={regionalLegs}
					options={options}
					loadFares={loadRegionalFares}
					refreshFares={summaryFareClient.refresh}
					onProgress={reportRegionalProgress}
				/>}
			</section>

			{/*
			  * What happens after the booking (2026-09 design, 2b): one switch row
			  * for recording the ride, one for watching the chosen days' prices,
			  * each with a single line under its label. The watch row is the
			  * `NamedDayWatch` the flow hands in, drawn in its switch layout.
			  */}
			{(watchOffer || (onTrackJourney && trackingChoices.length > 0)) && (
				<div
					className={`card trip-next-actions${returnedFromBooking ? ' is-returned' : ''}`}
					role="group" aria-labelledby={`${ids}-next`}
				>
					<h3 id={`${ids}-next`} className="trip-next-title">Nach dem Buchen</h3>
					{returnedFromBooking && onTrackJourney && trackingChoices.length > 0 && !allTracked && (
						<p className="caption trip-returned" role="status">
							<strong>Gebucht?</strong> Dann begleitet Bahnsparer den Reisetag von selbst.
						</p>
					)}
					{onTrackJourney && trackingChoices.length > 0 && (
						<div className="switch-row">
							<input
								type="checkbox"
								id={`${ids}-track`}
								checked={allTracked}
								disabled={allTracked && !undoableTracking}
								aria-describedby={`${ids}-track-note`}
								onChange={allTracked ? untrackAll : trackAll}
							/>
							<span className="switch-row-copy">
								<label htmlFor={`${ids}-track`}>
									{trackingChoices.length > 1 ? 'Fahrten verfolgen' : 'Fahrt verfolgen'}
								</label>
								<span className="caption">
									<span id={`${ids}-track-note`}>
										{undoableTracking
											? <>{trackingChoices.length > 1 ? 'Werden verfolgt' : 'Wird verfolgt'} {'\u00b7'} in Fahrten</>
											: <>Live-Zeiten, Gleise, Entsch&auml;digung</>}
									</span>
									{undoableTracking && (
										<>
											{' \u00b7 '}
											<button type="button" className="link-button caption" onClick={untrackAll}>
												R&uuml;ckg&auml;ngig
											</button>
										</>
									)}
								</span>
							</span>
						</div>
					)}
					{fareForm}
					{watchOffer && (
						<NamedDayWatchSwitch.Provider value={true}>{watchOffer}</NamedDayWatchSwitch.Provider>
					)}
				</div>
			)}
			</div>

			{tracked && (
				<div className="jc-overlay" role="dialog" aria-label="Reise verfolgen">
					<JourneyCompanionView
						legs={trainLegs(tracked.connection)}
						vendoApi={vendoApi}
						api={api}
						options={options}
						title={tracked.title}
						onClose={() => setTracked(null)}
					/>
				</div>
			)}
		</div>
	)
}
