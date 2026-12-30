import { beyondBorderBookingHref, type BeyondBorderOption, type BeyondBorderResult } from '../lib/beyond-border.js'
import { formatEuro } from '../lib/filters.js'
import type { FareOptions, Station } from '../lib/types.js'
import { ExternalBookingAction } from './ExternalBookingAction.js'
import { ExternalIcon } from './Icons.js'
import { SparcheckOffer } from './SparcheckOffer.js'
import type { Async } from './TripPanels.js'

const BeyondBorderHit = ({ option, origin, options }: {
	option: BeyondBorderOption
	origin: Station
	options: FareOptions
}) => {
	const href = beyondBorderBookingHref(origin, option, options)
	return (
		<SparcheckOffer
			className="beyond-border-offer"
			title={<>Ticket bis {option.foreignStop.name}</>}
			price={<>{formatEuro(option.price)}{'\u00a0\u20ac'}</>}
		>
			<p className="caption">
				statt {formatEuro(option.originalPrice)}{'\u00a0\u20ac'} bis {option.actualDestination}
				{' \u00b7 '}
				{option.sameTrainContinues ? 'derselbe Zug.' : 'gleiche Verbindung bis zur Grenze.'}
			</p>
			<ExternalBookingAction
				className="book is-quiet"
				aria-label={`Bei bahn.de ansehen: Ticket bis ${option.foreignStop.name}`}
				href={href}
			>
				Bei bahn.de ansehen
				<ExternalIcon />
			</ExternalBookingAction>
			<p className="caption beyond-border-caveat">
				Ticket bis {option.foreignStop.name}, du steigst schon in {option.actualDestination} aus.
				{' '}Unverbindlich, Tarifbedingungen und etwaige R&uuml;ckfahrt vor dem Kauf pr&uuml;fen.
			</p>
		</SparcheckOffer>
	)
}

export const BeyondBorderPanel = ({ state, origin, options, onRetry }: {
	state: Async<BeyondBorderResult>
	origin: Station
	options: FareOptions
	onRetry?: () => void
}) => {
	if (state.kind === 'loading') {
		return <p className="caption">Die App pr&uuml;ft den Preis bis zum n&auml;chsten Auslandsbahnhof ...</p>
	}
	if (state.kind === 'error') {
		return (
			<>
				<p className="error">Ticket &uuml;ber Grenze konnte nicht gepr&uuml;ft werden. {state.message}</p>
				{onRetry && (
					<button type="button" className="link" onClick={onRetry}>
						Ticket &uuml;ber Grenze erneut pr&uuml;fen
					</button>
				)}
			</>
		)
	}
	if (state.kind === 'ready') {
		if (state.value.option) {
			return <BeyondBorderHit option={state.value.option} origin={origin} options={options} />
		}
		if (state.value.checkedStop) {
			return (
				<p className="caption">
					Kein g&uuml;nstigeres Ticket bis {state.value.checkedStop.name}.
				</p>
			)
		}
		return <p className="caption">Kein g&uuml;nstigeres Ticket &uuml;ber die Grenze gefunden.</p>
	}
	if (state.kind === 'none') {
		return <p className="caption">Kein g&uuml;nstigeres Ticket &uuml;ber die Grenze gefunden.</p>
	}
	return null
}
