import { useState } from 'react'
import { formatEuro } from '../lib/filters.js'
import { longDate } from '../lib/labels.js'
import type { SellerAuditOutcome } from '../lib/seller-audit.js'
import type { SellerFareTradeoff } from '../lib/seller-quotes.js'
import type { SellerQuoteRegistry } from '../lib/seller-registry.js'
import { ExternalBookingAction } from './ExternalBookingAction.js'
import { SparcheckOffer } from './SparcheckOffer.js'
import type { Async } from './TripPanels.js'
import { RETRY_LABEL, SELLER_CHECKOUT_SCHEME, moneyIn } from './TripSummaryShared.js'

type SellerSaving = NonNullable<SellerAuditOutcome['bestSaving']>
type SellerCoverage = SellerAuditOutcome['coverage'][number]

const notPermitted = (tradeoff: SellerFareTradeoff): boolean => tradeoff.candidate === 'not-permitted'

const TRADEOFF_TEXT: Record<SellerFareTradeoff['kind'], (tradeoff: SellerFareTradeoff) => string> = {
	'train-binding': () => 'Nur zuggebunden; das DB-Ticket ist flexibler.',
	validity: () => 'Nur auf der gew\u00e4hlten Verbindung g\u00fcltig.',
	refund: tradeoff => notPermitted(tradeoff) ? 'Nicht stornierbar.' : 'Stornierung nur gegen Geb\u00fchr.',
	exchange: tradeoff => notPermitted(tradeoff) ? 'Nicht umbuchbar.' : 'Umbuchung nur gegen Geb\u00fchr.',
	'seat-reservation': () => 'Sitzplatz nicht enthalten.',
	'local-transit': () => 'Nahverkehr am Start oder Ziel nicht enthalten.',
}

export const sellerTradeoffText = (tradeoff: SellerFareTradeoff): string => TRADEOFF_TEXT[tradeoff.kind](tradeoff)

export const sellerMoney = moneyIn

/** Opens the shop's in-app checkout, refreshed on the tap when the caller can. */
const useSellerCheckoutOpen = (
	checkout: SellerQuoteRegistry['checkout'],
	prepareHref: (() => Promise<string | null>) | undefined,
) => {
	const [opening, setOpening] = useState(false)
	const [error, setError] = useState<string | null>(null)
	const open = async (href: string): Promise<void> => {
		if (!checkout || opening) {
			return
		}
		setOpening(true)
		setError(null)
		try {
			const prepared = prepareHref ? await prepareHref() : href
			if (!prepared?.startsWith(SELLER_CHECKOUT_SCHEME)) {
				throw new Error('Seller checkout could not be refreshed')
			}
			await checkout.open(prepared)
		} catch {
			setError('Der vorbereitete Anbieter-Checkout konnte nicht ge\u00f6ffnet werden.')
		} finally {
			setOpening(false)
		}
	}
	return { opening, error, open }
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
	const { opening, error, open } = useSellerCheckoutOpen(checkout, prepareHref)
	const offer = outcome.bestSaving?.quote ?? outcome.coverage[0]?.quote ?? null
	if (!offer) {
		return null
	}
	const internal = offer.booking.href.startsWith(SELLER_CHECKOUT_SCHEME)

	const label = requestedLabel ?? `Bei ${offer.seller.name} buchen`
	const external = (
		<ExternalBookingAction className={className} href={offer.booking.href}>
			{label}
		</ExternalBookingAction>
	)
	const inApp = checkout && (
		<button type="button" className={className} disabled={opening} onClick={() => void open(offer.booking.href)}>
			{opening ? 'Checkout wird vorbereitet ...' : label}
		</button>
	)
	return (
		<>
			{internal ? inApp : external}
			{error && <p className="caption" role="alert">{error}</p>}
		</>
	)
}

const SellerSavingOffer = ({ best }: { best: SellerSaving }) => {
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

const SellerCoverageOffer = ({ coverage }: { coverage: SellerCoverage }) => (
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

const SellerEmptyAnswer = ({ outcome, onRetry }: { outcome: SellerAuditOutcome, onRetry: () => void }) => {
	if (outcome.providerFailures.length > 0) {
		return (
			<>
				<p className="caption">Nicht alle passenden Anbieter konnten gepr&uuml;ft werden.</p>
				<button type="button" className="text-action" onClick={onRetry}>{RETRY_LABEL}</button>
			</>
		)
	}
	if (outcome.referenceState === 'unverified' || outcome.referenceState === 'error') {
		return <p className="caption">Die Tarifbedingungen lie&szlig;en sich nicht sicher vergleichen.</p>
	}
	return <p className="caption">Kein nachweislich g&uuml;nstigeres vergleichbares Angebot gefunden.</p>
}

const SellerOutcome = ({ outcome, onRetry }: { outcome: SellerAuditOutcome, onRetry: () => void }) => {
	if (outcome.bestSaving) {
		return <SellerSavingOffer best={outcome.bestSaving} />
	}
	const coverage = outcome.coverage[0] ?? null
	if (coverage) {
		return <SellerCoverageOffer coverage={coverage} />
	}
	return <SellerEmptyAnswer outcome={outcome} onRetry={onRetry} />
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
				<button type="button" className="text-action" onClick={onRetry}>{RETRY_LABEL}</button>
			</>
		)
	}
	if (state.kind === 'none') {
		return null
	}
	return <SellerOutcome outcome={state.value} onRetry={onRetry} />
}
