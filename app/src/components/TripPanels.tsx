import { useEffect, useState } from 'react'
import { formatClock, formatDuration, formatEuro, otherClassDelta } from '../lib/filters.js'
import { longDate } from '../lib/labels.js'
import { bahnCardCampaignRecommendation, numericCampaignDate } from '../lib/savings-campaigns.js'
import type { SellerCheckoutRuntime } from '../lib/seller-checkout-runtime.js'
import type { SplitSellerOffer } from '../lib/split-seller.js'
import { connectionShopLink } from '../lib/shop-link.js'
import { DEFAULT_MAX_CANDIDATES, type SplitOption, type SplitResult } from '../lib/split-ticket.js'
import { loadDelayTable, type DelayTable } from '../lib/delay-table.js'
import {
	loadArrivalWindowModel, loadScoreModel,
	type ArrivalWindowModel, type ScoreModel,
} from '../lib/score.js'
import type { DTicketOffer } from '../lib/dticket.js'
import type {
	OperatorComparison, OperatorComparisonBlocker,
} from '../lib/operator-compare.js'
import type { Connection, FareOffer, FareOptions } from '../lib/types.js'
import { userErrorMessage } from '../lib/user-error.js'
import { AlertIcon, ExternalIcon, TicketIcon, TrainIcon } from './Icons.js'
import { ProviderCheckoutAction } from './ProviderCheckoutAction.js'
import { ExternalBookingAction } from './ExternalBookingAction.js'
import { SparcheckOffer } from './SparcheckOffer.js'

/**
 * The answers a trip step can ask DB for, and the record it reads off disk.
 *
 * Each one costs something - a fare ladder is a request, a split check is up to
 * twelve, the delay table is roughly 0.5 MB - so none of them is folded into a
 * screen that renders without them. They live here rather than inside one step
 * because the picker and the summary both need the same panels: the picker to
 * compare trains, the summary to check the one that was chosen.
 */

export type Async<T> =
	| { kind: 'idle' }
	| { kind: 'loading', checked?: number, total?: number }
	| { kind: 'none' }
	| { kind: 'ready', value: T }
	| { kind: 'error', message: string }

export const errorOf = userErrorMessage

/**
 * The shipped delay table and fitted models, once their chunks arrive.
 *
 * The loaders cache the promise itself, so two steps mounted in the same tick
 * share one chunk load. Everything renders without them and gains the figures
 * when they land - a failed load is still a working screen, just one with no
 * score on it.
 *
 * One hook owns the three chunks because the same surfaces consume them. The
 * reliability model and table are required together; the arrival quantiles are
 * additive and fail open to the raw destination median and p90.
 */
export interface ScoreSource {
	table: DelayTable | null
	model: ScoreModel | null
	arrivalWindowModel: ArrivalWindowModel | null
}

export const useScoreSource = (): ScoreSource => {
	const [source, setSource] = useState<ScoreSource>({
		table: null, model: null, arrivalWindowModel: null,
	})
	useEffect(() => {
		let cancelled = false
		void Promise.all([
			loadDelayTable(),
			loadScoreModel(),
			// The arrival window is additive. A stale or unsupported artifact must not
			// remove the already-validated reliability score and raw destination table.
			loadArrivalWindowModel().catch(() => null),
		])
			.then(([table, model, arrivalWindowModel]) => {
				if (!cancelled) setSource({ table, model, arrivalWindowModel })
			})
			.catch(() => { /* The screen remains usable without historical scores. */ })
		return () => { cancelled = true }
	}, [])
	return source
}

export const FareLadder = ({ state, hasBahnCard, firstClass, now = new Date() }: {
	state: Async<FareOffer[]>
	hasBahnCard: boolean
	/** The class this search asked for, so the hint names the OTHER one. */
	firstClass: boolean
	/** Injectable only so campaign boundaries remain deterministic in tests. */
	now?: Date
}) => {
	if (state.kind === 'idle') return null
	if (state.kind === 'loading') return <p className="caption">Die App l&auml;dt die Tarife ...</p>
	if (state.kind === 'error') return <p className="error">{state.message}</p>
	if (state.kind === 'none') return <p className="caption">DB liefert f&uuml;r diese Verbindung keine Tarifliste.</p>

	// A fare carrying an "Ersparnis durch BahnCard" line is what someone WITH a
	// card would pay. For a traveller without one that is a hypothetical, and
	// listing it beside the real fares reads as two available prices - so it
	// moves into the break-even hint instead. For a traveller who DOES hold a
	// card those same entries are their actual fares, and filtering them out
	// would empty the ladder completely.
	const tickets = state.value
		.filter(offer => !offer.isBahnCardOffer && (hasBahnCard || offer.bahncardSaving === null))
		.sort((a, b) => (Number(a.firstClass) - Number(b.firstClass)) || (a.price - b.price))
	const cards = state.value.filter(offer => offer.isBahnCardOffer)

	// The saving that matters is the one on the fare this traveller would buy,
	// not the largest in the response. DB also quotes a BahnCard 50 Flexpreis
	// saving of 70.90 EUR on the same journey; presenting that next to a 17.99
	// EUR Sparpreis would overstate the case by fifteen times.
	const cheapestTicket = tickets[0] ?? null
	const matchingDiscount = cheapestTicket && !hasBahnCard
		? state.value.find(offer =>
			offer.bahncardSaving !== null &&
			offer.name === cheapestTicket.name &&
			offer.firstClass === cheapestTicket.firstClass)
		: undefined
	const saving = matchingDiscount?.bahncardSaving ?? null
	const campaign = saving !== null && cheapestTicket
		? bahnCardCampaignRecommendation({
			fareName: cheapestTicket.name,
			farePriceEur: cheapestTicket.price,
			savingPerTripEur: saving,
			firstClass,
			now,
		})
		: null
	// The same tariff in the other class, from the response already in hand.
	const otherClass = otherClassDelta(state.value, firstClass, hasBahnCard)
	const cheapestCard = cards.reduce<FareOffer | null>(
		(best, offer) => (best === null || offer.price < best.price ? offer : best),
		null,
	)

	return (
		<div className="ladder">
			<ul>
				{tickets.map(offer => (
					<li key={`${offer.name}-${offer.firstClass}-${offer.price}`}>
						<div className="ladder-head">
							<span>
								<strong>{offer.name}</strong>
								<span className="caption"> {offer.firstClass ? '1. Klasse' : '2. Klasse'}</span>
								{offer.bahncardRequirement && (
									<span className="caption ladder-requirement">mit {offer.bahncardRequirement}</span>
								)}
							</span>
							<span className="num ladder-price">{formatEuro(offer.price)} {'\u20ac'}</span>
						</div>
						{/*
						  * Above the conditions, not inside them: DB states the
						  * requirement in one line among five, and a traveller reading a
						  * price list needs to know before the price that this one is a
						  * supplement rather than a ticket.
						  */}
						{offer.requiresSecondClassTicket && (
							<p className="notice is-warn">
								<AlertIcon />
				Aufpreis zur 1. Klasse; Ticket der 2. Klasse zus&auml;tzlich n&ouml;tig.
							</p>
						)}
						{offer.conditions.length > 0 && (
							<p className="caption">{offer.conditions.join(' \u00b7 ')}</p>
						)}
					</li>
				))}
			</ul>

			{otherClass && (
				// Both classes ride in the ONE recon response the ladder already
				// fetched, so this is arithmetic rather than a request. Asking the
				// same question through the search options flips `klasse`, changes
				// the cache key and spends a fresh 28-request scan.
				<p className="caption">
					{otherClass.firstClass ? '1. Klasse' : '2. Klasse'} ab{' '}
					<span className="num">{formatEuro(otherClass.price)} {'\u20ac'}</span>
					{' '}({otherClass.difference > 0 ? '+' : '\u2212'}
					<span className="num">{formatEuro(Math.abs(otherClass.difference))} {'\u20ac'}</span>
					{' '}gegen&uuml;ber {otherClass.name})
				</p>
			)}

			{saving !== null && saving > 0 && (campaign || cheapestCard) && (
				// DB computes the discount itself, so the break-even is arithmetic on
				// its own numbers rather than a guess at what a BahnCard is worth. A
				// verified campaign may replace only the card purchase price.
				<p className="hint">
					<TicketIcon />
					{campaign ? <>
						<strong>BahnCard 25:</strong> {formatEuro(campaign.priceEur)} {'\u20ac'} f&uuml;r{' '}
						{campaign.validityMonths} Monate {'\u00b7'} Start bis{' '}
						{numericCampaignDate(campaign.latestStartDate)}.
						<br />
						Bei {formatEuro(saving)} {'\u20ac'} weniger pro Fahrt lohnt sie sich ab Fahrt{' '}
						{campaign.tripsToBreakEven}.
						<br />
						<span className="caption">
							Abo {'\u00b7'} {campaign.cancellationDeadlineWeeks} Wochen K&uuml;ndigungsfrist
							{' \u00b7 '}bestehende Karte nicht anrechenbar {'\u00b7'}{' '}
							<a href={campaign.sourceUrl} target="_blank" rel="noreferrer">
								DB-Details
							</a>
						</span>
					</> : cheapestCard && <>
						Mit {cheapestCard.name} ({formatEuro(cheapestCard.price)} {'\u20ac'}) kostet diese
						Fahrt {formatEuro(saving)} {'\u20ac'} weniger
						{saving >= cheapestCard.price
							? ' \u2013 sie h\u00e4tte sich schon mit dieser Fahrt bezahlt gemacht.'
							: ` \u2013 ab der ${Math.ceil(cheapestCard.price / saving)}. Fahrt dieser Art lohnt sie sich.`}
					</>}
				</p>
			)}
		</div>
	)
}

/** How much of the journey a capped scan actually priced. */
const scanNote = (result: SplitResult): string =>
	result.candidatesChecked >= result.stopsTotal
		? result.stopsTotal === 1 ? 'Ein Halt gepr\u00fcft.' : `Alle ${result.stopsTotal} Halte gepr\u00fcft.`
		: `${result.candidatesChecked} von ${result.stopsTotal} Halten gepr\u00fcft.`

interface SplitCheckoutProps {
	checkout?: SellerCheckoutRuntime | null
	refreshSeller?: (offer: SplitSellerOffer) => Promise<string | null>
}

const splitSellerTerms = (offer: SplitSellerOffer): string => {
	const terms = offer.quote.terms
	return [
		terms.trainBinding === 'bound' ? 'Zugbindung' : terms.trainBinding === 'unbound' ? 'Ohne Zugbindung' : null,
		terms.refund === 'not-permitted' ? 'kein Storno' : terms.refund === 'permitted-with-fee' ? 'Storno gegen Geb\u00fchr' : terms.refund === 'permitted-free' ? 'Storno kostenfrei' : null,
		terms.exchange === 'not-permitted' ? 'kein Umtausch' : terms.exchange === 'permitted-with-fee' ? 'Umtausch gegen Geb\u00fchr' : terms.exchange === 'permitted-free' ? 'Umtausch kostenfrei' : null,
		terms.seatReservation === 'included' ? 'Sitzplatz enthalten' : null,
	].filter(Boolean).join(' \u00b7 ')
}

const SplitOptionView = ({ option, options, ownsDeutschlandTicket, checkout, refreshSeller }: {
	option: SplitOption
	options: FareOptions
	ownsDeutschlandTicket: boolean
} & SplitCheckoutProps) => (
	<div className="split-option">
		<p className="split-head">
			{option.segments.some(segment => segment.seller?.approximate) && 'ca. '}{formatEuro(option.total)} {'\u20ac'} {'\u00b7'} {'\u00fcber '}{option.vias.join(', ')}
		</p>
		<p className="caption">
			{option.allTransfers
				? (option.segments.length === 2
					? 'Hier steigst du ohnehin um.'
					: `${option.segments.length} Tickets, jeweils an einem Umstieg.`)
				: (option.segments.length === 2
					? 'Derselbe Zug, kein Umsteigen.'
					: `${option.segments.length} Tickets.`)}
		</p>
		<ul>
			{option.segments.map((segment, index) => (
				<li key={segment.departure} className="split-segment">
					<div className="caption split-segment-facts">
						<span className="split-segment-route"><span className="split-segment-number">{index + 1}</span><strong>{segment.from} {'\u2192'} {segment.to}</strong></span>
						<span className="num">{formatClock(segment.departure)}{'\u2013'}{formatClock(segment.arrival)}
							{'\u00a0\u00b7 '}{segment.seller?.quote.seller.name ?? 'DB'}
						</span>
						{segment.seller && <>
							{segment.seller.approximate && <span>{formatEuro(segment.seller.quote.total.amount)} {segment.seller.quote.total.currency}</span>}
							<span>{splitSellerTerms(segment.seller)}</span>
						</>}
						{segment.deutschlandTicketCoveredTravellers > 0
							? <span>regul&auml;r <span className="split-money">{formatEuro(segment.regularPrice)} {'\u20ac'}</span></span>
							: null}
						{segment.deutschlandTicketCoveredTravellers > 0 && (
							<span>{segment.deutschlandTicketCoveredTravellers}{' '}
								{segment.deutschlandTicketCoveredTravellers === 1 ? 'Person' : 'Personen'} mit D-Ticket</span>
						)}
					</div>
					<div className="split-purchase">
						{segment.deutschlandTicketCoveredTravellers > 0 && <span className="caption">Eigenanteil</span>}
						<strong className="split-purchase-price split-money num">{segment.seller?.approximate && 'ca. '}{formatEuro(segment.price)} {'\u20ac'}</strong>
					{segment.seller ? <ProviderCheckoutAction
						className="split-book"
						href={segment.seller.quote.booking.href}
						label={`Bei ${segment.seller.quote.seller.name} buchen`}
						ariaLabel={`Bei ${segment.seller.quote.seller.name} buchen: Ticket ${index + 1}, ${segment.from} nach ${segment.to}`}
						checkout={checkout}
						{...(refreshSeller ? { prepareHref: () => refreshSeller(segment.seller as SplitSellerOffer) } : {})}
					/> : <ExternalBookingAction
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
					</ExternalBookingAction>}
					</div>
				</li>
			))}
		</ul>
	</div>
)

export const SplitPanel = ({ state, options, ownsDeutschlandTicket, onRetry, checkout, refreshSeller }: {
	state: Async<SplitResult>
	options: FareOptions
	ownsDeutschlandTicket: boolean
	onRetry?: () => void
} & SplitCheckoutProps) => {
	if (state.kind === 'idle') return null
	if (state.kind === 'loading') {
		return <p className="caption">Die App pr&uuml;ft Teilstrecken ... {state.checked ?? 0}/{state.total ?? DEFAULT_MAX_CANDIDATES}</p>
	}
	if (state.kind === 'none') return <p className="caption">Kein g&uuml;nstigeres Split-Ticket gefunden.</p>
	if (state.kind === 'error') {
		return (
			<>
				<p className="error">Split-Tickets konnten nicht gepr&uuml;ft werden. {state.message}</p>
				{onRetry && <button type="button" className="link" onClick={onRetry}>Split-Tickets erneut pr&uuml;fen</button>}
			</>
		)
	}

	const { value: result } = state
	if (result.options.length === 0) {
		return (
			<p className="caption">
				Kein g&uuml;nstigeres Split-Ticket gefunden. {scanNote(result)}
				{Boolean(result.sellerFailures?.length) && <> Ticket-Shops nicht vollst&auml;ndig pr&uuml;fbar.</>}
			</p>
		)
	}

	// Every priced candidate was paid for in requests, so the alternatives are
	// free to show - and the cheapest split is not always the one a traveller
	// wants to book.
	const [best, ...rest] = result.options
	return (
		<div className="split">
			<SplitOptionView option={best} options={options} ownsDeutschlandTicket={ownsDeutschlandTicket} checkout={checkout} refreshSeller={refreshSeller} />
			{rest.length > 0 && (
				<details className="split-more">
					<summary className="caption">
						{rest.length} weitere{rest.length === 1 ? 'r' : ''} Split
						{rest.length === 1 ? '' : 's'}
					</summary>
					{rest.map(option => (
						<SplitOptionView
							key={option.vias.join('|')}
							option={option}
							options={options}
							ownsDeutschlandTicket={ownsDeutschlandTicket}
							checkout={checkout}
							refreshSeller={refreshSeller}
						/>
					))}
				</details>
			)}
			<p className="caption">
				Getrennt buchen {'\u00b7'} Fahrgastrechte pro Ticket.
				{best.segments.some(segment => segment.seller?.approximate) && <> Umrechnung ohne Karten- und Bankgeb&uuml;hren.</>}
				{Boolean(result.sellerFailures?.length) && <> Ticket-Shops nicht vollst&auml;ndig pr&uuml;fbar.</>}
			</p>
		</div>
	)
}

/**
 * What the traveller is told when the comparison cannot be made.
 *
 * Each names the reason, because a bare "Vergleich nicht moeglich" reads as a
 * broken feature rather than as an honest limit.
 */
const BLOCKED_REASON: Record<OperatorComparisonBlocker, string> = {
	party: 'Die passenden Anbieter k\u00f6nnen diese Reisegruppe nicht vollst\u00e4ndig bepreisen.',
	'first-class': 'Die passenden Anbieter liefern f\u00fcr diese Klasse keinen vergleichbaren Preis.',
	'partial-fare': 'Der DB-Preis gilt nur f\u00fcr einen Teil der Strecke. Deshalb ist kein verl\u00e4sslicher Vergleich m\u00f6glich.',
}

/** The operator behind the fare, named rather than assumed to be FlixTrain. */
export const operatorLabel = (operators: string[]): string => {
	if (operators.length === 0) return 'Anderer Anbieter'
	if (operators.length === 1) return operators[0]
	return operators.join(' + ')
}

const originalOperatorMoney = (amount: number, currency: string): string => {
	const value = Number.isInteger(amount) ? String(amount) : amount.toFixed(2).replace('.', ',')
	return `${value} ${currency}`
}

const NO_SERVICE = 'An diesem Tag f\u00e4hrt kein anderer Anbieter.'

export const operatorOmissionMessage = (
	name: string,
	blocker: 'party' | 'first-class',
	reason?: string | null,
): string => `${name} ausgelassen: ${reason ?? (blocker === 'party'
	? 'Diese Reisegruppe kann dort nicht vollst\u00e4ndig bepreist werden.'
	: 'F\u00fcr die gew\u00e4hlte Klasse liegt kein vollst\u00e4ndiger Preis vor.')}`

const OperatorOmissions = ({ items }: { items?: string[] }) => (
	<>{items?.map(item => <p className="caption" key={item}>{item}</p>)}</>
)

export const OperatorPanel = ({
	state, bookHref, bookingHint, checkout, prepareHref, omitted, onRetry,
}: {
	state: Async<OperatorComparison>
	bookHref: () => string
	bookingHint?: string | null
	checkout?: SellerCheckoutRuntime | null
	prepareHref?: () => Promise<string | null>
	omitted?: string[]
	onRetry?: () => void
}) => {
	if (state.kind === 'loading') return <p className="caption">Die App vergleicht die Preise ...</p>
	if (state.kind === 'error') {
		return (
			<>
				<p className="error">Zus&auml;tzliche Verbindungen konnten nicht gepr&uuml;ft werden. {state.message}</p>
				{onRetry && <button type="button" className="link" onClick={onRetry}>Zus&auml;tzliche Verbindungen erneut pr&uuml;fen</button>}
				<OperatorOmissions items={omitted} />
			</>
		)
	}
	if (state.kind === 'none') return <><p className="caption">{NO_SERVICE}</p><OperatorOmissions items={omitted} /></>
	if (state.kind !== 'ready') return null

	const comparison = state.value
	if (comparison.kind === 'none') {
		return <><p className="caption">{NO_SERVICE}</p><OperatorOmissions items={omitted} /></>
	}
	if (comparison.kind === 'blocked') {
		return <><p className="caption">{BLOCKED_REASON[comparison.blocker]}</p><OperatorOmissions items={omitted} /></>
	}

	const { operator, operatorPrice, caveats } = comparison

	return (
		<>
			<p className="hint">
				<TrainIcon />
				{operatorLabel(operator.operators)}:{' '}
				{operator.originalPrice && operator.priceApproximation && (
					<><strong className="num">{originalOperatorMoney(
						operator.originalPrice.amount, operator.originalPrice.currency,
					)}</strong>{' \u00b7 '}</>
				)}
				<strong className="num">
					{operator.priceApproximation ? 'ca. ' : ''}{formatEuro(operatorPrice)} {'\u20ac'}
				</strong>
				{comparison.kind === 'cheaper' && (
					<>
						{' \u2013 '}
						<strong className="num">
							{operator.priceApproximation ? 'ca. ' : ''}{formatEuro(comparison.saving)} {'\u20ac'}
						</strong>
						{' weniger als bei der DB.'}
					</>
				)}
				{comparison.kind === 'dearer' && (
					<>{' \u2013 '}{operator.priceApproximation ? 'ca. ' : ''}{formatEuro(Math.abs(comparison.saving))} {'\u20ac'} mehr als bei der DB.</>
				)}
				{comparison.kind === 'level' && <>{operator.priceApproximation
					? ' \u2013 ungefähr gleicher Preis wie bei der DB.'
					: ' \u2013 gleicher Preis wie bei der DB.'}</>}
				{comparison.kind === 'only-operator' && <>{' \u2013 die DB hat f\u00fcr diesen Tag keinen Preis.'}</>}
			</p>

			{operator.priceApproximation && (
				<p className="caption">
					Euro-N&auml;herung mit EZB-Kurs vom {longDate(operator.priceApproximation.observedOn)}.
					{' '}Karten- oder Fremdw&auml;hrungsgeb&uuml;hren sind nicht enthalten.
				</p>
			)}

			{comparison.kind === 'carrier-only' && (
				<p className="caption">
					Dieser Preis gilt nur f&uuml;r die Anbieterfahrt. Anreise und Weiterfahrt
					{' '}sind noch nicht eingerechnet.
				</p>
			)}

			{operator.departure !== null && operator.arrival !== null && (
				<p className="caption">
					{formatClock(operator.departure)}{'\u2013'}{formatClock(operator.arrival)}
					{operator.durationMs !== null && <>, {formatDuration(operator.durationMs)}</>}
					{operator.changes !== null && <>, {operator.changes === 0 ? 'direkt' : `${operator.changes} Umstiege`}</>}
					{/*
					  * The departure station, always. A provider location can cover
					  * several stations, so the train may leave from somewhere other
					  * than the station the traveller actually searched for.
					  */}
					{operator.departureStation !== null && operator.departureStation.length > 0 && (
						<>{' \u2013 ab '}{operator.departureStation}</>
					)}
				</p>
			)}

			{caveats.includes('bahncard') && (
				// Without this the gap reads as the other operator being
				// uncompetitive, when what actually happened is that the DB figure
				// carries a discount the other operator does not offer.
				<p className="caption">Deine BahnCard gilt beim DB-Preis, beim anderen Anbieter nicht.</p>
			)}

			<ProviderCheckoutAction
				href={bookHref()}
				label="Diese Fahrt beim Anbieter buchen"
				checkout={checkout}
				prepareHref={prepareHref}
			/>
			{bookingHint && <p className="caption">{bookingHint}</p>}
			<OperatorOmissions items={omitted} />
		</>
	)
}

export const DTicketPanel = ({ offer, covered, coveredHref, onRetry }: {
	offer: Async<DTicketOffer>
	covered: Async<Connection>
	/** bahn.de, restricted to the regional connections the ticket covers. */
	coveredHref: (connection: Connection) => string
	onRetry?: () => void
}) => (
	<>
		{offer.kind === 'loading' && <p className="caption">Die App pr&uuml;ft den Deutschlandticket-Preis ...</p>}
		{offer.kind === 'none' && (
			<p className="caption">F&uuml;r diese Verbindung konnte kein vollst&auml;ndiger Deutschlandticket-Preis ermittelt werden.</p>
		)}
		{offer.kind === 'error' && (
			<p className="error">Deutschlandticket-Preis konnte nicht gepr&uuml;ft werden. {offer.message}</p>
		)}
		{offer.kind === 'ready' && (
			<>
				<SparcheckOffer className="dticket-fare" title={<>Fahrpreis:</>}
					price={<>{formatEuro(offer.value.price)}{'\u00a0\u20ac'}</>}>
					<p className="caption">
					{offer.value.saving !== null && offer.value.saving > 0.01 && (
						<> {'\u2013'} {formatEuro(offer.value.saving)}{'\u00a0\u20ac'} weniger als regul&auml;r.</>
					)}
					</p>
				</SparcheckOffer>
				{offer.value.purchase && (
					<p className="caption dticket-purchase">
						{offer.value.purchase.ticketsNeeded === 1
							? 'D-Ticket kaufen'
							: `${offer.value.purchase.ticketsNeeded} D-Tickets kaufen`}
						{': '}<strong className="num">{formatEuro(offer.value.purchase.total)}{'\u00a0\u20ac'}</strong>
						{' '}({formatEuro(offer.value.purchase.purchaseCost)}{'\u00a0\u20ac'} pro Monat
						{' + '}{formatEuro(offer.value.purchase.fareAfterPurchase)}{'\u00a0\u20ac'} Restpreis).
						{offer.value.purchase.saving !== null && (
							offer.value.purchase.saving > 0.01
								? <> {' '}{formatEuro(offer.value.purchase.saving)}{'\u00a0\u20ac'} g&uuml;nstiger als regul&auml;r.</>
								: <> Lohnt sich f&uuml;r diese Fahrt allein nicht.</>
						)}
					</p>
				)}
			</>
		)}
		{covered.kind === 'loading' && <p className="caption">Die App sucht eine Nahverkehrsverbindung ...</p>}
		{covered.kind === 'ready' && (
			<>
				<p className="hint">
					<TrainIcon />
					Der Deutschlandticket-Anteil ist abgedeckt: {formatClock(covered.value.departure)}
					{'\u2013'}{formatClock(covered.value.arrival)}, {formatDuration(covered.value.durationMs)},{' '}
					{covered.value.changes} Umstiege, ohne Aufpreis.
				</p>
				{/*
				  * Naming a connection without a way to reach it is where this panel
				  * stopped short: the answer was "yes, and it leaves at 08:12", and
				  * the traveller then had to rebuild that search on bahn.de by hand.
				  * The link carries the Deutschlandticket flags, so it lands on the
				  * regional-only set this figure came from rather than on the full
				  * timetable.
				  */}
				<ExternalBookingAction
					className="book is-quiet"
					href={coveredHref(covered.value)}
				>
					Diese Verbindung auf bahn.de
				</ExternalBookingAction>
			</>
		)}
		{covered.kind === 'none' && (
			<p className="caption">Keine durchgehende Nahverkehrs-Verbindung an diesem Tag.</p>
		)}
		{covered.kind === 'error' && (
			<p className="error">Nahverkehrsverbindung konnte nicht gesucht werden. {covered.message}</p>
		)}
		{onRetry && (offer.kind === 'error' || covered.kind === 'error') && (
			<button type="button" className="link" onClick={onRetry}>Deutschlandticket erneut pr&uuml;fen</button>
		)}
	</>
)
