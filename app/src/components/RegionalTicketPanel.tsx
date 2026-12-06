import { useEffect, useLayoutEffect, useState } from 'react'
import type { Connection, FareOffer, FareOptions, Station } from '../lib/types.js'
import { fareQuoteItinerary } from '../lib/types.js'
import type { DbApi } from '../lib/db-api.js'
import {
	canCheckRegionalTickets, regionalTicketOptions, type RegionalTicketOption,
} from '../lib/regional-ticket-recommendations.js'
import { connectionShopLink } from '../lib/shop-link.js'
import { ChevronIcon } from './Icons.js'
import {
	CatalogSheet, offerKey, PanelNotes, panelCaption, type PanelState, RegionalOffer,
} from './RegionalTicketPanelParts.js'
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
			if (existing !== undefined) {
				return existing
			}
			const request = Promise.resolve().then(() => api.fareLadder(token, departure, options)).catch(error => {
				if (cache.get(key) === request) {
					cache.delete(key)
				}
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
	if (catalog) {
		return catalog
	}
	const leg = legs.find(l => offer.directions.includes(l.direction) && l.connection !== null)
	if (!leg?.connection) {
		return offer.product.infoUrl
	}
	return connectionShopLink(leg.origin, leg.destination, leg.connection.departure,
		optionsFor(leg.connection, options), { direct: leg.connection.changes === 0, ownsDeutschlandTicket: false })
}

type EligibleLeg = RegionalTicketLeg & { connection: Connection }

const eligibleLegs = (legs: RegionalTicketLeg[]): EligibleLeg[] =>
	legs.flatMap(leg => (leg.connection && canCheckRegionalTickets(leg.connection)
		? [{ ...leg, connection: leg.connection }]
		: []))

/** The answer for a settled check: an error only when no direction could be priced. */
const settledState = (
	key: string,
	eligible: EligibleLeg[],
	results: PromiseSettledResult<RegionalTicketRequest>[],
): PanelState => {
	const requests = results.flatMap(result => (result.status === 'fulfilled' ? [result.value] : []))
	if (requests.length === 0) {
		return { key, kind: 'error' }
	}
	const failedDirections = results.flatMap((result, i) => (result.status === 'rejected' ? [eligible[i].direction] : []))
	return { key, kind: 'ready', value: regionalTicketOptions(requests), failedDirections }
}

type RegionalTicketRequest = Parameters<typeof regionalTicketOptions>[0][number]

const useRegionalAnswer = (
	key: string,
	eligible: EligibleLeg[],
	options: FareOptions,
	loadFares: RegionalTicketPanelProps['loadFares'],
): PanelState => {
	const [answer, setAnswer] = useState<PanelState>({ key: '', kind: 'loading' })
	useEffect(() => {
		let active = true
		setAnswer({ key, kind: 'loading' })
		if (eligible.length === 0) {
			setAnswer({ key, kind: 'ready', value: { kind: 'none', offers: [] } })
			return () => {
				active = false
			}
		}
		void Promise.allSettled(eligible.map(async (leg): Promise<RegionalTicketRequest> => {
			const effective = optionsFor(leg.connection, options)
			const offers = await loadFares(leg.connection, effective)
			return { direction: leg.direction, connection: leg.connection, options: effective, offers }
		})).then(results => {
			if (active) {
				setAnswer(settledState(key, eligible, results))
			}
		}).catch(() => {
			if (active) {
				setAnswer({ key, kind: 'error' })
			}
		})
		return () => {
			active = false
		}
		// The serialized selection is the dependency; caller-created arrays are not revisions.
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [key, loadFares])
	return answer.key === key ? answer : { key, kind: 'loading' }
}

export const RegionalTicketPanel = ({ legs, options, loadFares, refreshFares, onProgress }: RegionalTicketPanelProps) => {
	const [catalogOpen, setCatalogOpen] = useState(false)
	const [revision, setRevision] = useState(0)
	const key = `${regionalSelectionKey(legs, options)}|${revision}`
	const eligible = eligibleLegs(legs)
	const current = useRegionalAnswer(key, eligible, options, loadFares)
	const total = eligible.length
	const done = current.kind === 'loading' ? 0 : total
	useLayoutEffect(() => {
		onProgress?.(done, total)
	}, [onProgress, done, total])

	const offers = current.kind === 'ready' ? current.value.offers : []
	const retry = (): void => {
		refreshFares?.()
		setRevision(value => value + 1)
	}

	return (
		<div className="check-line regional-ticket-check" aria-busy={current.kind === 'loading' && total > 0}>
			<details className="check-more" open={offers.length > 0}>
				<summary className="check-row">
					<span className="check-copy">
						<strong className="check-label">L&auml;nder-Tickets</strong>
					</span>
					<span className="check-verdict"><span className="caption check-result" aria-live="polite">{panelCaption(current, total, offers)}</span><ChevronIcon /></span>
				</summary>
				<div className="check-panel regional-ticket-offers">
					{offers.map(offer => (
						<RegionalOffer key={offerKey(offer)} offer={offer} href={purchaseHref(offer, legs, options)} options={options} />
					))}
					<PanelNotes current={current} offers={offers} onRetry={retry} />
				</div>
			</details>
			<button type="button" className="link-button caption regional-ticket-directory" onClick={() => setCatalogOpen(true)}>
				Alle L&auml;nder-Tickets ansehen
			</button>
			<CatalogSheet open={catalogOpen} onClose={() => setCatalogOpen(false)} />
		</div>
	)
}
