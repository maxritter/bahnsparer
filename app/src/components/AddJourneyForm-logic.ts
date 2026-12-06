import type { RefObject } from 'react'
import { parseFareDraft, type ExistingTicket } from '../lib/journeys.js'
import type { ParsedShopLink } from '../lib/shop-link.js'
import type { Station } from '../lib/types.js'
import type { StationInputHandle } from './StationInput.js'

export type StationField = RefObject<StationInputHandle | null>

const DAY_RANGE_ERROR = 'Bitte einen Reisetag innerhalb des angezeigten Zeitraums w\u00e4hlen.'
const SAME_STATION_ERROR = 'Start und Ziel m\u00fcssen verschieden sein.'
const MISSING_STATION_ERROR = 'Bitte Start- und Zielbahnhof aus der Liste ausw\u00e4hlen.'

/** The travel days the sheet accepts, inclusive. */
export interface DayRange {
	earliestDay: string
	ceiling: string
}

const dayInRange = (day: string, range: DayRange): boolean =>
	day >= range.earliestDay && day <= range.ceiling

const routeError = (
	origin: Station | null,
	destination: Station | null,
	day: string,
	range: DayRange,
): string | null => {
	if (!origin || !destination) {
		return MISSING_STATION_ERROR
	}
	if (origin.id === destination.id) {
		return SAME_STATION_ERROR
	}
	return dayInRange(day, range) ? null : DAY_RANGE_ERROR
}

/** A typed fare counts only as a finite amount above zero. */
export const validFare = (draft: string): number | null => {
	const fare = parseFareDraft(draft)
	return fare !== null && Number.isFinite(fare) && fare > 0 ? fare : null
}

export const manualFlexTicket = (boughtWithDb: boolean): ExistingTicket => ({
	kind: 'flex',
	source: 'manual',
	validity: 'self-confirmed',
	boughtWithDb,
})

/** The route form's state at submit, with the fields that can resolve typed text. */
interface RouteCheck {
	origin: Station | null
	destination: Station | null
	day: string
	range: DayRange
	originField: StationField
	destinationField: StationField
	/** Set while typed text resolves, so a second submit does not start another lookup. */
	resolving: { current: boolean }
	onChecked: (problem: string | null) => void
}

const fieldMissing = (station: Station | null, field: StationField): boolean =>
	!station && !field.current?.canResolve()

/** Both picked: continue in the same tick; otherwise resolve the typed text first. */
export const withRoute = ({ origin, destination, day, range, originField, destinationField, resolving, onChecked }: RouteCheck): void => {
	if (origin && destination) {
		onChecked(routeError(origin, destination, day, range))
	} else if (fieldMissing(origin, originField) || fieldMissing(destination, destinationField)) {
		onChecked(routeError(null, null, day, range))
	} else if (!resolving.current) {
		resolving.current = true
		void Promise.all([
			origin ?? originField.current?.resolve() ?? null,
			destination ?? destinationField.current?.resolve() ?? null,
		])
			.then(([resolvedOrigin, resolvedDestination]) => onChecked(routeError(resolvedOrigin, resolvedDestination, day, range)))
			.finally(() => {
				resolving.current = false
			})
	}
}

/** What a pasted bahn.de search fills in, and why the train list cannot open yet. */
interface SearchLinkPlan {
	origin: Station
	destination: Station
	day: string
	problem: string | null
}

export const searchLinkPlan = (parsed: ParsedShopLink, fallbackDay: string, range: DayRange): SearchLinkPlan => {
	const origin = { id: parsed.origin.id, extId: '', name: parsed.origin.name }
	const destination = { id: parsed.destination.id, extId: '', name: parsed.destination.name }
	const day = parsed.departure ? parsed.departure.slice(0, 10) : fallbackDay
	let problem: string | null = null
	if (!dayInRange(day, range)) {
		problem = DAY_RANGE_ERROR
	} else if (origin.id === destination.id) {
		problem = SAME_STATION_ERROR
	}
	return { origin, destination, day, problem }
}
