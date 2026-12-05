import { useEffect, useId, useLayoutEffect, useState } from 'react'
import { SparcheckOffer } from './SparcheckOffer.js'
import type { Connection, FareOffer, FareOptions, Station } from '../lib/types.js'
import { fareQuoteItinerary } from '../lib/types.js'
import type { DbApi } from '../lib/db-api.js'
import {
	REGIONAL_TICKET_PRODUCTS, REGIONAL_TICKET_STATES, type RegionalTicketState,
} from '../lib/regional-ticket-catalog.js'
import {
	canCheckRegionalTickets, regionalTicketOptions, regionalTicketValidityLabel,
	type RegionalTicketResult, type RegionalTicketOption,
} from '../lib/regional-ticket-recommendations.js'
import { connectionShopLink } from '../lib/shop-link.js'
import { formatEuro } from '../lib/filters.js'
import { travellerSummary } from '../lib/labels.js'
import { ChevronIcon, ExternalIcon } from './Icons.js'
import { Sheet } from './Sheet.js'
import { ExternalBookingAction } from './ExternalBookingAction.js'
import './RegionalTicketPanel.css'

export interface RegionalTicketLeg {
	direction: 'outbound' | 'inbound'
	connection: Connection | null
	origin: Station
	destination: Station
}
export interface RegionalTicketPanelProps {
	legs: RegionalTicketLeg[]
	options: FareOptions
	loadFares: (connection: Connection, options: FareOptions) => Promise<FareOffer[]>
	refreshFares?: () => void
	onProgress?: (done: number, total: number) => void
}

/** The summary owns this cache; changed selection/options create a new instance. */
export const createSummaryFareApi = (api: DbApi): { api: DbApi, refresh: () => void } => {
	const cache = new Map<string, Promise<FareOffer[]>>()
	return {
		api: { ...api, fareLadder: (token, departure, options) => {
			const key = JSON.stringify([token, departure, options])
			const existing = cache.get(key)
			if (existing !== undefined) return existing
			const request = Promise.resolve().then(() => api.fareLadder(token, departure, options)).catch(error => {
				if (cache.get(key) === request) cache.delete(key)
				throw error
			})
			cache.set(key, request)
			return request
		} },
		refresh: () => cache.clear(),
	}
}

export const regionalSelectionKey = (legs: RegionalTicketLeg[], options: FareOptions): string =>
	JSON.stringify([legs.map(leg => [leg.direction, leg.origin.id, leg.destination.id,
		leg.connection?.refreshToken, leg.connection?.firstClass, fareQuoteItinerary(leg.connection)]), options])
const optionsFor = (connection: Connection, options: FareOptions): FareOptions => ({
	...options, firstClass: connection.firstClass ?? options.firstClass,
	deutschlandTicketOnly: connection.firstClass ? false : options.deutschlandTicketOnly,
})
const purchaseHref = (offer: RegionalTicketOption, legs: RegionalTicketLeg[], options: FareOptions): string => {
	const catalog = offer.firstClass ? offer.product.firstClassPurchaseUrl : offer.product.purchaseUrl
	if (catalog) return catalog
	const leg = legs.find(l => offer.directions.includes(l.direction) && l.connection !== null)
	if (!leg?.connection) return offer.product.infoUrl
	return connectionShopLink(leg.origin, leg.destination, leg.connection.departure,
		optionsFor(leg.connection, options), { direct: leg.connection.changes === 0, ownsDeutschlandTicket: false })
}

type PanelState = { key: string } & (
	| { kind: 'loading' }
	| { kind: 'error' }
	| { kind: 'ready', value: RegionalTicketResult, failedDirections?: Array<'outbound' | 'inbound'> }
)

export const RegionalTicketPanel = ({ legs, options, loadFares, refreshFares, onProgress }: RegionalTicketPanelProps) => {
	const id = useId()
	const [catalogOpen, setCatalogOpen] = useState(false)
	const [stateFilter, setStateFilter] = useState<RegionalTicketState | ''>('')
	const [revision, setRevision] = useState(0)
	const key = `${regionalSelectionKey(legs, options)}|${revision}`
	const [answer, setAnswer] = useState<PanelState>({ key: '', kind: 'loading' })
	const eligible = legs.flatMap(leg => leg.connection && canCheckRegionalTickets(leg.connection)
		? [{ ...leg, connection: leg.connection }] : [])
	const current: PanelState = answer.key === key ? answer : { key, kind: 'loading' }
	const total = eligible.length
	const done = current.kind === 'loading' ? 0 : total
	useLayoutEffect(() => { onProgress?.(done, total) }, [onProgress, done, total])

	useEffect(() => {
		let active = true
		setAnswer({ key, kind: 'loading' })
		if (eligible.length === 0) {
			setAnswer({ key, kind: 'ready', value: { kind: 'none', offers: [] } })
			return () => { active = false }
		}
		void Promise.allSettled(eligible.map(async leg => {
			const effective = optionsFor(leg.connection, options)
			const offers = await loadFares(leg.connection, effective)
			return { direction: leg.direction, connection: leg.connection, options: effective, offers }
		})).then(results => {
			if (!active) return
			const requests = results.flatMap(result => result.status === 'fulfilled' ? [result.value] : [])
			const failedDirections = results.flatMap((result, i) => result.status === 'rejected' ? [eligible[i].direction] : [])
			setAnswer(requests.length === 0 ? { key, kind: 'error' }
				: { key, kind: 'ready', value: regionalTicketOptions(requests), failedDirections })
		}).catch(() => { if (active) setAnswer({ key, kind: 'error' }) })
		return () => { active = false }
		// The serialized selection is the dependency; caller-created arrays are not revisions.
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [key, loadFares])

	const offers = current.kind === 'ready' ? current.value.offers : []
	const failedDirections = current.kind === 'ready' ? current.failedDirections ?? [] : []
	const caption = current.kind === 'loading' && total > 0 ? 'Wird gepr\u00fcft \u2026'
		: current.kind === 'error' ? 'Konnte nicht gepr\u00fcft werden'
		: current.kind === 'ready' && current.value.kind === 'unknown' ? 'G\u00fcltigkeit nicht best\u00e4tigt'
		: offers.length === 1 ? '1 Option'
		: offers.length > 1 ? `${offers.length} Optionen`
		: 'Kein best\u00e4tigtes Angebot'
	const retry = (): void => { refreshFares?.(); setRevision(value => value + 1) }
	const products = REGIONAL_TICKET_PRODUCTS.filter(p => stateFilter === '' || p.states.includes(stateFilter))

	return (
		<div className="check-line regional-ticket-check" aria-busy={current.kind === 'loading' && total > 0}>
			<details className="check-more" open={offers.length > 0}>
				<summary className="check-row">
					<span className="check-copy">
						<strong className="check-label">L&auml;nder-Tickets</strong>
					</span>
					<span className="check-verdict"><span className="caption check-result" aria-live="polite">{caption}</span><ChevronIcon /></span>
				</summary>
				<div className="check-panel regional-ticket-offers">
					{offers.map(offer => (
						<section className="regional-ticket-offer" key={`${offer.product.id}|${offer.firstClass}|${offer.validFrom}|${offer.validUntil}|${offer.directions.join(',')}`}>
							<SparcheckOffer title={offer.product.name} price={<span className="regional-ticket-price">{formatEuro(offer.price)} {'\u20ac'}</span>}>
							<p className="caption regional-ticket-facts">
								{travellerSummary(options.travellers.map(t => t.type))} {'\u00b7'} {offer.firstClass ? '1. Klasse' : '2. Klasse'}
								{' \u00b7 '}{regionalTicketValidityLabel(offer)}
							</p>
							<p className="caption">
								{offer.directions.length === 2 ? 'Ein Ticket f\u00fcr Hin- und R\u00fcckfahrt.'
									: offer.directions[0] === 'inbound' ? 'R\u00fcckfahrt und weitere Fahrten im Geltungsbereich.'
										: 'Hinfahrt und weitere Fahrten im Geltungsbereich.'}
							</p>
							<ExternalBookingAction className="book is-quiet regional-ticket-book" href={purchaseHref(offer, legs, options)}>
								{offer.product.name} bei DB ausw&auml;hlen <ExternalIcon />
							</ExternalBookingAction>
							<p className="caption">Preis unverbindlich {'\u00b7'} Datum und Reisende bei DB ausw&auml;hlen</p>
							<ExternalBookingAction className="regional-ticket-info caption" href={offer.product.infoUrl}>
								Geltungsbereich &amp; Bedingungen
							</ExternalBookingAction>
							</SparcheckOffer>
						</section>
					))}
					{current.kind === 'error' && <>
						<p className="caption">Die Ticketabfrage ist fehlgeschlagen.</p>
						<button type="button" className="link-button caption" onClick={retry}>Erneut pr&uuml;fen</button>
					</>}
					{failedDirections.map(direction => <p className="caption" role="alert" key={direction}>
						{direction === 'inbound' ? 'R\u00fcckfahrt konnte nicht gepr\u00fcft werden.' : 'Hinfahrt konnte nicht gepr\u00fcft werden.'}
					</p>)}
					{failedDirections.length > 0 && <button type="button" className="link-button caption" onClick={retry}>Erneut pr&uuml;fen</button>}
					{current.kind === 'ready' && offers.length === 0 && (
						<p className="caption">{current.value.kind === 'unknown'
							? 'Die G\u00fcltigkeit f\u00fcr deine Verbindung ist nicht best\u00e4tigt.'
							: 'F\u00fcr diese Verbindung liegt kein best\u00e4tigtes L\u00e4nder-Ticket vor.'}</p>
					)}
				</div>
			</details>
			<button type="button" className="link-button caption regional-ticket-directory" onClick={() => setCatalogOpen(true)}>
				Alle L&auml;nder-Tickets ansehen
			</button>
			<Sheet open={catalogOpen} title={'L\u00e4nder-Tickets'} onClose={() => setCatalogOpen(false)}>
				<label className="regional-ticket-state" htmlFor={`${id}-state`}>
					Bundesland
					<select id={`${id}-state`} value={stateFilter} onChange={event => setStateFilter(event.target.value as RegionalTicketState | '')}>
						<option value="">Alle Bundesl&auml;nder</option>
						{REGIONAL_TICKET_STATES.map(([code, name]) => <option key={code} value={code}>{name}</option>)}
					</select>
				</label>
				<p className="caption">Geltungsbereich und Kauf beim offiziellen Anbieter.</p>
				<ul className="regional-ticket-catalog">
					{products.map(product => (
						<li key={product.id}>
							<strong>{product.name}</strong>
							<ExternalBookingAction className="regional-ticket-info caption" href={product.infoUrl}>Geltungsbereich &amp; Bedingungen</ExternalBookingAction>
							{product.purchaseUrl && <ExternalBookingAction className="book is-quiet regional-ticket-book" href={product.purchaseUrl}>Bei DB ausw&auml;hlen <ExternalIcon /></ExternalBookingAction>}
							{!product.purchaseUrl && <ExternalBookingAction className="regional-ticket-info caption" href={product.infoUrl}>Kaufm&ouml;glichkeiten ansehen</ExternalBookingAction>}
						</li>
					))}
				</ul>
			</Sheet>
		</div>
	)
}
