import { formatClock, formatDuration, formatEuro } from '../lib/filters.js'
import { longDate } from '../lib/labels.js'
import type { SellerCheckoutRuntime } from '../lib/seller-checkout-runtime.js'
import type {
	OperatorComparison, OperatorComparisonBlocker, OperatorDaySummary,
} from '../lib/operator-compare.js'
import { TrainIcon } from './Icons.js'
import { ProviderCheckoutAction } from './ProviderCheckoutAction.js'
import type { Async } from './TripPanels.js'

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
	if (operators.length === 0) {
		return 'Anderer Anbieter'
	}
	if (operators.length === 1) {
		return operators[0]
	}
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

/** A comparison that names an operator fare. */
type OperatorOffer = Exclude<OperatorComparison, { kind: 'none' | 'blocked' }>

const offerOf = (state: Async<OperatorComparison>): OperatorOffer | null => {
	if (state.kind !== 'ready') {
		return null
	}
	const comparison = state.value
	return comparison.kind === 'none' || comparison.kind === 'blocked' ? null : comparison
}

/** The one-line answer when no operator fare can be shown, or null. */
const unavailableNotice = (state: Async<OperatorComparison>): string | null => {
	if (state.kind === 'none') {
		return NO_SERVICE
	}
	if (state.kind !== 'ready') {
		return null
	}
	const comparison = state.value
	if (comparison.kind === 'blocked') {
		return BLOCKED_REASON[comparison.blocker]
	}
	return comparison.kind === 'none' ? NO_SERVICE : null
}

const approximatePrefix = (operator: OperatorDaySummary): string => (operator.priceApproximation ? 'ca. ' : '')

const ComparisonVerdict = ({ comparison }: { comparison: OperatorOffer }) => {
	const approx = approximatePrefix(comparison.operator)
	switch (comparison.kind) {
		case 'cheaper':
			return (
				<>
					{' \u2013 '}
					<strong className="num">
						{approx}{formatEuro(comparison.saving)} {'\u20ac'}
					</strong>
					{' weniger als bei der DB.'}
				</>
			)
		case 'dearer':
			return <>{' \u2013 '}{approx}{formatEuro(Math.abs(comparison.saving))} {'\u20ac'} mehr als bei der DB.</>
		case 'level':
			return <>{comparison.operator.priceApproximation
				? ' \u2013 ungef\u00e4hr gleicher Preis wie bei der DB.'
				: ' \u2013 gleicher Preis wie bei der DB.'}</>
		case 'only-operator':
			return <>{' \u2013 die DB hat f\u00fcr diesen Tag keinen Preis.'}</>
		default:
			return null
	}
}

const OperatorPriceHint = ({ comparison }: { comparison: OperatorOffer }) => {
	const { operator, operatorPrice } = comparison
	return (
		<p className="hint">
			<TrainIcon />
			{operatorLabel(operator.operators)}:{' '}
			{operator.originalPrice && operator.priceApproximation && (
				<><strong className="num">{originalOperatorMoney(
					operator.originalPrice.amount, operator.originalPrice.currency,
				)}</strong>{' \u00b7 '}</>
			)}
			<strong className="num">
				{approximatePrefix(operator)}{formatEuro(operatorPrice)} {'\u20ac'}
			</strong>
			<ComparisonVerdict comparison={comparison} />
		</p>
	)
}

const changesLabel = (changes: number): string => (changes === 0 ? 'direkt' : `${changes} Umstiege`)

const hasDepartureStation = (operator: OperatorDaySummary): boolean =>
	operator.departureStation !== null && operator.departureStation.length > 0

const OperatorTimes = ({ operator, departure, arrival }: {
	operator: OperatorDaySummary
	departure: string
	arrival: string
}) => (
	<p className="caption">
		{formatClock(departure)}{'\u2013'}{formatClock(arrival)}
		{operator.durationMs !== null && <>, {formatDuration(operator.durationMs)}</>}
		{operator.changes !== null && <>, {changesLabel(operator.changes)}</>}
		{/*
		  * The departure station, always. A provider location can cover
		  * several stations, so the train may leave from somewhere other
		  * than the station the traveller actually searched for.
		  */}
		{hasDepartureStation(operator) && (
			<>{' \u2013 ab '}{operator.departureStation}</>
		)}
		{operator.seatIncluded && <>{' \u00b7 '}Sitzplatz inkl.</>}
	</p>
)

interface OperatorBooking {
	bookHref: () => string
	bookingHint?: string | null
	checkout?: SellerCheckoutRuntime | null
	prepareHref?: () => Promise<string | null>
	omitted?: string[]
}

const OperatorOfferView = ({ comparison, bookHref, bookingHint, checkout, prepareHref, omitted }: {
	comparison: OperatorOffer
} & OperatorBooking) => {
	const { operator, caveats } = comparison
	return (
		<>
			<OperatorPriceHint comparison={comparison} />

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
				<OperatorTimes operator={operator} departure={operator.departure} arrival={operator.arrival} />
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

export const OperatorPanel = ({ state, onRetry, ...booking }: {
	state: Async<OperatorComparison>
	onRetry?: () => void
} & OperatorBooking) => {
	if (state.kind === 'loading') {
		return <p className="caption">Die App vergleicht die Preise ...</p>
	}
	if (state.kind === 'error') {
		return (
			<>
				<p className="error">Zus&auml;tzliche Verbindungen konnten nicht gepr&uuml;ft werden. {state.message}</p>
				{onRetry && <button type="button" className="link" onClick={onRetry}>Zus&auml;tzliche Verbindungen erneut pr&uuml;fen</button>}
				<OperatorOmissions items={booking.omitted} />
			</>
		)
	}
	const offer = offerOf(state)
	if (offer) {
		return <OperatorOfferView comparison={offer} {...booking} />
	}
	const notice = unavailableNotice(state)
	return notice === null ? null : <><p className="caption">{notice}</p><OperatorOmissions items={booking.omitted} /></>
}
