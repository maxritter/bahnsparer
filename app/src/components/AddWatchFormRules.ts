import type { RefObject } from 'react'
import { addDays, daysInRange, MAX_RANGE_DAYS } from '../lib/calendar.js'
import { longDate } from '../lib/labels.js'
import type { ParsedShopLink } from '../lib/shop-link.js'
import { emptyWatchState, type FareFilters, type FareOptions, type Station, type Watch } from '../lib/types.js'
import { watchableFilters } from '../lib/watch-check.js'
import type { StationInputHandle } from './StationInput.js'

export type WatchDateMode = 'day' | 'range'

export interface WatchDateInput {
	mode: WatchDateMode
	day: string
	returnDay: string
	from: string
	until: string
	alsoReturn: boolean
	earliestDay: string
	/** DB's sales horizon, or null while no search has reported one. */
	ceiling: string | null
}

export type WatchDatePlan =
	| { ok: true, outboundDates: string[], inboundDates: string[] | null }
	| { ok: false, error: string }

/** Last day a range may reach: its own length cap, then DB's sales window. */
export const rangeEnd = (start: string, ceiling: string | null): string => {
	const capped = addDays(start, MAX_RANGE_DAYS - 1)
	return ceiling !== null && ceiling < capped ? ceiling : capped
}

const returnsOnOwnDay = (input: WatchDateInput): boolean => input.alsoReturn && input.mode === 'day'

const datesError = (input: WatchDateInput, outboundDates: string[]): string | null => {
	const { earliestDay, ceiling } = input
	// Every day the watch would price, both directions, so a return day past
	// the horizon is caught by the same two rules as an outbound one.
	const allDates = returnsOnOwnDay(input)
		? [...outboundDates, input.returnDay]
		: outboundDates
	if (allDates.length === 0 || allDates.some(iso => iso < earliestDay)) {
		return `Bitte Reisetage ab ${longDate(earliestDay)} w\u00e4hlen. Vergangene Tage k\u00f6nnen nicht gepr\u00fcft werden.`
	}
	if (ceiling !== null && allDates.some(iso => iso > ceiling)) {
		return `DB verkauft aktuell bis ${longDate(ceiling)}. Sp\u00e4tere Tage sind noch nicht im Verkauf.`
	}
	if (outboundDates.length > MAX_RANGE_DAYS) {
		return `Ein Zeitraum umfasst h\u00f6chstens ${MAX_RANGE_DAYS} Reisetage.`
	}
	if (returnsOnOwnDay(input) && input.returnDay < input.day) {
		return 'Die R\u00fcckfahrt darf nicht vor der Hinfahrt liegen.'
	}
	return null
}

/** The days each direction would price, or why the chosen days cannot be watched. */
export const planWatchDates = (input: WatchDateInput): WatchDatePlan => {
	const outboundDates = input.mode === 'day' ? [input.day] : daysInRange(input.from, input.until)
	const error = datesError(input, outboundDates)
	if (error !== null) {
		return { ok: false, error }
	}
	if (!input.alsoReturn) {
		return { ok: true, outboundDates, inboundDates: null }
	}
	return { ok: true, outboundDates, inboundDates: input.mode === 'day' ? [input.returnDay] : outboundDates }
}

/** An empty field means no limit; anything else must be a positive amount. */
export const parseThreshold = (text: string): { ok: true, value: number | null } | { ok: false } => {
	if (text.trim() === '') {
		return { ok: true, value: null }
	}
	const value = Number(text.replace(',', '.'))
	return Number.isFinite(value) && value > 0 ? { ok: true, value } : { ok: false }
}

export const STATION_CHOICE_ERROR = 'Bitte Start- und Zielbahnhof aus der Liste ausw\u00e4hlen.'

type StationField = RefObject<StationInputHandle | null>

/** A picked station, or typed text the field can still resolve on submit. */
export const canResolveStation = (station: Station | null, field: StationField): boolean =>
	station !== null || field.current?.canResolve() === true

export const resolveStation = (station: Station | null, field: StationField): Station | Promise<Station | null> | null =>
	station ?? field.current?.resolve() ?? null

/** The fare options a pasted link carries, on top of the current ones. */
export const fareOptionsFromLink = (options: FareOptions, parsed: ParsedShopLink): FareOptions => ({
	...options,
	firstClass: parsed.firstClass,
	travellers: parsed.travellers,
	products: parsed.products,
	bikeCarriage: parsed.bikeCarriage,
	deutschlandTicketOnly: parsed.deutschlandTicketOnly,
	maxTransfers: parsed.maxTransfers,
})

/** The travel days a pasted link names, or null when it names none. */
export const watchDaysFromLink = (parsed: ParsedShopLink): Partial<WatchDateInput> | null => {
	if (!parsed.departure) {
		return null
	}
	const imported: Partial<WatchDateInput> = {
		mode: 'day',
		day: parsed.departure.slice(0, 10),
		alsoReturn: parsed.returnDay !== null,
	}
	if (parsed.returnDay) {
		imported.returnDay = parsed.returnDay
	}
	return imported
}

export interface WatchDraft {
	origin: Station
	destination: Station
	days: WatchDateInput
	threshold: string
	options: FareOptions
	filters: FareFilters
	newId: () => string
}

/** The watches a complete form creates, one per direction, or the first problem. */
export const buildWatches = (draft: WatchDraft): { ok: true, watches: Watch[] } | { ok: false, error: string } => {
	const { origin, destination } = draft
	if (origin.id === destination.id) {
		return { ok: false, error: 'Start und Ziel m\u00fcssen verschieden sein.' }
	}
	const plan = planWatchDates(draft.days)
	if (!plan.ok) {
		return plan
	}
	const limit = parseThreshold(draft.threshold)
	if (!limit.ok) {
		return { ok: false, error: 'Bitte ein Preislimit gr\u00f6\u00dfer als 0 angeben oder das Feld leer lassen.' }
	}

	const make = (fromStation: Station, toStation: Station, dates: string[]): Watch => ({
		id: draft.newId(),
		origin: fromStation,
		destination: toStation,
		options: draft.options,
		filters: watchableFilters(draft.filters),
		threshold: limit.value,
		days: dates.length,
		dates,
		createdAt: Date.now(),
		...emptyWatchState(),
	})

	const watches = [make(origin, destination, plan.outboundDates)]
	if (plan.inboundDates) {
		watches.push(make(destination, origin, plan.inboundDates))
	}
	return { ok: true, watches }
}
