import { useId, useState } from 'react'
import { SparcheckOffer } from './SparcheckOffer.js'
import type { FareOptions } from '../lib/types.js'
import {
	REGIONAL_TICKET_PRODUCTS, REGIONAL_TICKET_STATES, type RegionalTicketProduct, type RegionalTicketState,
} from '../lib/regional-ticket-catalog.js'
import {
	regionalTicketValidityLabel, type RegionalTicketOption, type RegionalTicketResult,
} from '../lib/regional-ticket-recommendations.js'
import { formatEuro } from '../lib/filters.js'
import { travellerSummary } from '../lib/labels.js'
import { ExternalIcon } from './Icons.js'
import { Sheet } from './Sheet.js'
import { ExternalBookingAction } from './ExternalBookingAction.js'

/** The pieces of the Laender-Ticket check: its captions, offers, notes and catalog sheet. */

export type PanelState = { key: string } & (
	| { kind: 'loading' }
	| { kind: 'error' }
	| { kind: 'ready', value: RegionalTicketResult, failedDirections?: Direction[] }
)
export type Direction = 'outbound' | 'inbound'

const offerCountCaption = (count: number): string => {
	if (count === 1) {
		return '1 Option'
	}
	return count > 1 ? `${count} Optionen` : 'Kein best\u00e4tigtes Angebot'
}

export const panelCaption = (current: PanelState, total: number, offers: RegionalTicketOption[]): string => {
	if (current.kind === 'loading' && total > 0) {
		return 'Wird gepr\u00fcft \u2026'
	}
	if (current.kind === 'error') {
		return 'Konnte nicht gepr\u00fcft werden'
	}
	if (current.kind === 'ready' && current.value.kind === 'unknown') {
		return 'G\u00fcltigkeit nicht best\u00e4tigt'
	}
	return offerCountCaption(offers.length)
}

const directionsNote = (directions: Direction[]): string => {
	if (directions.length === 2) {
		return 'Ein Ticket f\u00fcr Hin- und R\u00fcckfahrt.'
	}
	return directions[0] === 'inbound'
		? 'R\u00fcckfahrt und weitere Fahrten im Geltungsbereich.'
		: 'Hinfahrt und weitere Fahrten im Geltungsbereich.'
}

const failedDirectionNote = (direction: Direction): string => (direction === 'inbound'
	? 'R\u00fcckfahrt konnte nicht gepr\u00fcft werden.'
	: 'Hinfahrt konnte nicht gepr\u00fcft werden.')

export const offerKey = (offer: RegionalTicketOption): string =>
	`${offer.product.id}|${offer.firstClass}|${offer.validFrom}|${offer.validUntil}|${offer.directions.join(',')}`

export const RegionalOffer = ({ offer, href, options }: {
	offer: RegionalTicketOption
	/** Where the offer is bought: the catalog link or a DB shop deep link. */
	href: string
	options: FareOptions
}) => (
	<section className="regional-ticket-offer">
		<SparcheckOffer title={offer.product.name} price={<span className="regional-ticket-price">{formatEuro(offer.price)} {'\u20ac'}</span>}>
			<p className="caption regional-ticket-facts">
				{travellerSummary(options.travellers.map(t => t.type))} {'\u00b7'} {offer.firstClass ? '1. Klasse' : '2. Klasse'}
				{' \u00b7 '}{regionalTicketValidityLabel(offer)}
			</p>
			<p className="caption">
				{directionsNote(offer.directions)}
			</p>
			<ExternalBookingAction className="book is-quiet regional-ticket-book" href={href}>
				{offer.product.name} bei DB ausw&auml;hlen <ExternalIcon />
			</ExternalBookingAction>
			<p className="caption">Preis unverbindlich {'\u00b7'} Datum und Reisende bei DB ausw&auml;hlen</p>
			<ExternalBookingAction className="regional-ticket-info caption" href={offer.product.infoUrl}>
				Geltungsbereich &amp; Bedingungen
			</ExternalBookingAction>
		</SparcheckOffer>
	</section>
)

export const PanelNotes = ({ current, offers, onRetry }: {
	current: PanelState
	offers: RegionalTicketOption[]
	onRetry: () => void
}) => {
	const failedDirections = current.kind === 'ready' ? current.failedDirections ?? [] : []
	return (
		<>
			{current.kind === 'error' && <>
				<p className="caption">Die Ticketabfrage ist fehlgeschlagen.</p>
				<button type="button" className="link-button caption" onClick={onRetry}>Erneut pr&uuml;fen</button>
			</>}
			{failedDirections.map(direction => (
				<p className="caption" role="alert" key={direction}>
					{failedDirectionNote(direction)}
				</p>
			))}
			{failedDirections.length > 0 && <button type="button" className="link-button caption" onClick={onRetry}>Erneut pr&uuml;fen</button>}
			{current.kind === 'ready' && offers.length === 0 && (
				<p className="caption">{current.value.kind === 'unknown'
					? 'Die G\u00fcltigkeit f\u00fcr deine Verbindung ist nicht best\u00e4tigt.'
					: 'F\u00fcr diese Verbindung liegt kein best\u00e4tigtes L\u00e4nder-Ticket vor.'}</p>
			)}
		</>
	)
}

const CatalogProduct = ({ product }: { product: RegionalTicketProduct }) => (
	<li>
		<strong>{product.name}</strong>
		<ExternalBookingAction className="regional-ticket-info caption" href={product.infoUrl}>Geltungsbereich &amp; Bedingungen</ExternalBookingAction>
		{product.purchaseUrl && <ExternalBookingAction className="book is-quiet regional-ticket-book" href={product.purchaseUrl}>Bei DB ausw&auml;hlen <ExternalIcon /></ExternalBookingAction>}
		{!product.purchaseUrl && <ExternalBookingAction className="regional-ticket-info caption" href={product.infoUrl}>Kaufm&ouml;glichkeiten ansehen</ExternalBookingAction>}
	</li>
)

export const CatalogSheet = ({ open, onClose }: { open: boolean, onClose: () => void }) => {
	const id = useId()
	const [stateFilter, setStateFilter] = useState<RegionalTicketState | ''>('')
	const products = REGIONAL_TICKET_PRODUCTS.filter(p => stateFilter === '' || p.states.includes(stateFilter))
	return (
		<Sheet open={open} title={'L\u00e4nder-Tickets'} onClose={onClose}>
			<label className="regional-ticket-state" htmlFor={`${id}-state`}>
				{'Bundesland'}
				<select id={`${id}-state`} value={stateFilter} onChange={event => setStateFilter(event.target.value as RegionalTicketState | '')}>
					<option value="">Alle Bundesl&auml;nder</option>
					{REGIONAL_TICKET_STATES.map(([code, name]) => <option key={code} value={code}>{name}</option>)}
				</select>
			</label>
			<p className="caption">Geltungsbereich und Kauf beim offiziellen Anbieter.</p>
			<ul className="regional-ticket-catalog">
				{products.map(product => <CatalogProduct key={product.id} product={product} />)}
			</ul>
		</Sheet>
	)
}

