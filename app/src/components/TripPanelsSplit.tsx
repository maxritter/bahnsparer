import { formatClock, formatEuro } from '../lib/filters.js'
import type { SellerCheckoutRuntime } from '../lib/seller-checkout-runtime.js'
import type {
	SellerFareChangeTerm, SellerFareInclusion, SellerFareTrainBinding,
} from '../lib/seller-quotes.js'
import type { SplitSellerOffer } from '../lib/split-seller.js'
import { connectionShopLink } from '../lib/shop-link.js'
import { DEFAULT_MAX_CANDIDATES, type SplitOption, type SplitResult } from '../lib/split-ticket.js'
import type { FareOptions } from '../lib/types.js'
import { ExternalIcon } from './Icons.js'
import { ProviderCheckoutAction } from './ProviderCheckoutAction.js'
import { ExternalBookingAction } from './ExternalBookingAction.js'
import type { Async } from './TripPanels.js'

/** How much of the journey a capped scan actually priced. */
const scanNote = (result: SplitResult): string => {
	if (result.candidatesChecked < result.stopsTotal) {
		return `${result.candidatesChecked} von ${result.stopsTotal} Halten gepr\u00fcft.`
	}
	return result.stopsTotal === 1 ? 'Ein Halt gepr\u00fcft.' : `Alle ${result.stopsTotal} Halte gepr\u00fcft.`
}

interface SplitCheckoutProps {
	checkout?: SellerCheckoutRuntime | null
	refreshSeller?: (offer: SplitSellerOffer) => Promise<string | null>
}

interface SplitViewProps extends SplitCheckoutProps {
	options: FareOptions
	ownsDeutschlandTicket: boolean
}

const TRAIN_BINDING_LABELS: Partial<Record<SellerFareTrainBinding, string>> = {
	bound: 'Zugbindung',
	unbound: 'Ohne Zugbindung',
}
const REFUND_LABELS: Partial<Record<SellerFareChangeTerm, string>> = {
	'not-permitted': 'kein Storno',
	'permitted-with-fee': 'Storno gegen Geb\u00fchr',
	'permitted-free': 'Storno kostenfrei',
}
const EXCHANGE_LABELS: Partial<Record<SellerFareChangeTerm, string>> = {
	'not-permitted': 'kein Umtausch',
	'permitted-with-fee': 'Umtausch gegen Geb\u00fchr',
	'permitted-free': 'Umtausch kostenfrei',
}
const SEAT_LABELS: Partial<Record<SellerFareInclusion, string>> = {
	included: 'Sitzplatz enthalten',
}

const splitSellerTerms = (offer: SplitSellerOffer): string => {
	const terms = offer.quote.terms
	return [
		TRAIN_BINDING_LABELS[terms.trainBinding],
		REFUND_LABELS[terms.refund],
		EXCHANGE_LABELS[terms.exchange],
		SEAT_LABELS[terms.seatReservation],
	].filter(Boolean).join(' \u00b7 ')
}

const segmentsNote = (option: SplitOption): string => {
	const count = option.segments.length
	if (option.allTransfers) {
		return count === 2 ? 'Hier steigst du ohnehin um.' : `${count} Tickets, jeweils an einem Umstieg.`
	}
	return count === 2 ? 'Derselbe Zug, kein Umsteigen.' : `${count} Tickets.`
}

type SplitSegment = SplitOption['segments'][number]

const approximateSeller = (option: SplitOption): boolean =>
	option.segments.some(segment => segment.seller?.approximate)

const SegmentFacts = ({ segment, index }: { segment: SplitSegment, index: number }) => {
	const covered = segment.deutschlandTicketCoveredTravellers
	return (
		<div className="caption split-segment-facts">
			<span className="split-segment-route"><span className="split-segment-number">{index + 1}</span><strong>{segment.from} {'\u2192'} {segment.to}</strong></span>
			<span className="num">{formatClock(segment.departure)}{'\u2013'}{formatClock(segment.arrival)}
				{'\u00a0\u00b7 '}{segment.seller?.quote.seller.name ?? 'DB'}
			</span>
			{segment.seller && <>
				{segment.seller.approximate && <span>{formatEuro(segment.seller.quote.total.amount)} {segment.seller.quote.total.currency}</span>}
				<span>{splitSellerTerms(segment.seller)}</span>
			</>}
			{covered > 0 && (
				<span>regul&auml;r <span className="split-money">{formatEuro(segment.regularPrice)} {'\u20ac'}</span></span>
			)}
			{covered > 0 && (
				<span>{covered}{' '}
					{covered === 1 ? 'Person' : 'Personen'} mit D-Ticket</span>
			)}
		</div>
	)
}

const SegmentBooking = ({ segment, index, options, ownsDeutschlandTicket, checkout, refreshSeller }: {
	segment: SplitSegment
	index: number
} & SplitViewProps) => {
	const seller = segment.seller
	if (seller) {
		return (
			<ProviderCheckoutAction
				className="split-book"
				href={seller.quote.booking.href}
				label={`Bei ${seller.quote.seller.name} buchen`}
				ariaLabel={`Bei ${seller.quote.seller.name} buchen: Ticket ${index + 1}, ${segment.from} nach ${segment.to}`}
				checkout={checkout}
				{...(refreshSeller ? { prepareHref: () => refreshSeller(seller) } : {})}
			/>
		)
	}
	return (
		<ExternalBookingAction
			className="split-book"
			aria-label={`Bei DB buchen: Ticket ${index + 1}, ${segment.from} nach ${segment.to}`}
			href={connectionShopLink(
				{ name: segment.from, id: segment.fromId },
				{ name: segment.to, id: segment.toId },
				segment.departure,
				options,
				{ ownsDeutschlandTicket },
			)}
		>
			Bei DB buchen
			<ExternalIcon />
		</ExternalBookingAction>
	)
}

const SplitSegmentView = (props: { segment: SplitSegment, index: number } & SplitViewProps) => {
	const { segment, index } = props
	return (
		<li className="split-segment">
			<SegmentFacts segment={segment} index={index} />
			<div className="split-purchase">
				{segment.deutschlandTicketCoveredTravellers > 0 && <span className="caption">Eigenanteil</span>}
				<strong className="split-purchase-price split-money num">{segment.seller?.approximate && 'ca. '}{formatEuro(segment.price)} {'\u20ac'}</strong>
				<SegmentBooking {...props} />
			</div>
		</li>
	)
}

const SplitOptionView = ({ option, ...view }: { option: SplitOption } & SplitViewProps) => (
	<div className="split-option">
		<p className="split-head">
			{approximateSeller(option) && 'ca. '}{formatEuro(option.total)} {'\u20ac'} {'\u00b7'} {'\u00fcber '}{option.vias.join(', ')}
		</p>
		<p className="caption">
			{segmentsNote(option)}
		</p>
		<ul>
			{option.segments.map((segment, index) => (
				<SplitSegmentView key={segment.departure} segment={segment} index={index} {...view} />
			))}
		</ul>
	</div>
)

const SELLER_FAILURE_NOTE = <> Ticket-Shops nicht vollst&auml;ndig pr&uuml;fbar.</>

const hasSellerFailures = (result: SplitResult): boolean => Boolean(result.sellerFailures?.length)

const SplitResultView = ({ result, ...view }: { result: SplitResult } & SplitViewProps) => {
	if (result.options.length === 0) {
		return (
			<p className="caption">
				Kein g&uuml;nstigeres Split-Ticket gefunden. {scanNote(result)}
				{hasSellerFailures(result) && SELLER_FAILURE_NOTE}
			</p>
		)
	}

	// Every priced candidate was paid for in requests, so the alternatives are
	// free to show - and the cheapest split is not always the one a traveller
	// wants to book.
	const [best, ...rest] = result.options
	return (
		<div className="split">
			<SplitOptionView option={best} {...view} />
			{rest.length > 0 && (
				<details className="split-more">
					<summary className="caption">
						{rest.length} weitere{rest.length === 1 ? 'r' : ''} Split
						{rest.length === 1 ? '' : 's'}
					</summary>
					{rest.map(option => (
						<SplitOptionView key={option.vias.join('|')} option={option} {...view} />
					))}
				</details>
			)}
			<p className="caption">
				Getrennt buchen {'\u00b7'} Fahrgastrechte pro Ticket.
				{approximateSeller(best) && <> Umrechnung ohne Karten- und Bankgeb&uuml;hren.</>}
				{hasSellerFailures(result) && SELLER_FAILURE_NOTE}
			</p>
		</div>
	)
}

const SplitPending = ({ state, onRetry }: {
	state: Exclude<Async<SplitResult>, { kind: 'ready' }>
	onRetry?: () => void
}) => {
	if (state.kind === 'loading') {
		return <p className="caption">Die App pr&uuml;ft Teilstrecken ... {state.checked ?? 0}/{state.total ?? DEFAULT_MAX_CANDIDATES}</p>
	}
	if (state.kind === 'none') {
		return <p className="caption">Kein g&uuml;nstigeres Split-Ticket gefunden.</p>
	}
	if (state.kind === 'error') {
		return (
			<>
				<p className="error">Split-Tickets konnten nicht gepr&uuml;ft werden. {state.message}</p>
				{onRetry && <button type="button" className="link" onClick={onRetry}>Split-Tickets erneut pr&uuml;fen</button>}
			</>
		)
	}
	return null
}

export const SplitPanel = ({ state, onRetry, ...view }: {
	state: Async<SplitResult>
	options: FareOptions
	ownsDeutschlandTicket: boolean
	onRetry?: () => void
} & SplitCheckoutProps) => {
	if (state.kind === 'ready') {
		return <SplitResultView result={state.value} {...view} />
	}
	return <SplitPending state={state} {...(onRetry ? { onRetry } : {})} />
}
