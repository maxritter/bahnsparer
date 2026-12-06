import { MAX_RANGE_DAYS, addDays, weekdayIndex } from '../lib/calendar.js'

const DAY_FORMATTER = new Intl.DateTimeFormat('de-DE', {
	weekday: 'long',
	day: 'numeric',
	month: 'long',
	year: 'numeric',
	timeZone: 'UTC',
})

/** One of the 42 grid positions; `key` names the position, so blanks stay stable. */
export interface MonthSlot {
	key: string
	day: string | null
}

export const monthStart = (isoDay: string): string => `${isoDay.slice(0, 7)}-01`

export const addMonths = (month: string, count: number): string => {
	const date = new Date(`${month}T12:00:00Z`)
	date.setUTCMonth(date.getUTCMonth() + count)
	return monthStart(date.toISOString().slice(0, 10))
}

export const monthDays = (month: string): MonthSlot[] => {
	const last = addDays(addMonths(month, 1), -1)
	const count = Number(last.slice(8, 10))
	const leading = weekdayIndex(month)
	return Array.from({ length: 42 }, (_, position) => {
		const day = position - leading
		if (day >= 0 && day < count) {
			const isoDay = addDays(month, day)
			return { key: isoDay, day: isoDay }
		}
		return { key: `empty-${position}`, day: null }
	})
}

export const rangeCeiling = (from: string, latestDay: string | null): string => {
	const capped = addDays(from, MAX_RANGE_DAYS - 1)
	return latestDay !== null && latestDay < capped ? latestDay : capped
}

export const dateLabel = (isoDay: string): string => DAY_FORMATTER.format(new Date(`${isoDay}T12:00:00Z`))

const isAfter = (day: string, limit: string | null): boolean => limit !== null && day > limit

/** Before the started range or past the last day it may still reach. */
export const isOutsideDraft = (day: string, draftFrom: string, selectableEnd: string | null): boolean =>
	day < draftFrom || isAfter(day, selectableEnd)

/** Outside the bookable window, or outside what the started range may still reach. */
export const isDayDisabled = (day: string, bounds: { min: string, max: string | null, draftFrom: string | null, selectableEnd: string | null }): boolean => {
	if (day < bounds.min || isAfter(day, bounds.max)) {
		return true
	}
	return bounds.draftFrom !== null && isOutsideDraft(day, bounds.draftFrom, bounds.selectableEnd)
}

/** Why the Heute button is unavailable, or null when today can be shown. */
export const todayUnavailableReason = (today: string, min: string, max: string | null): string | null => {
	if (today < min) {
		return 'Heute liegt vor dem fr\u00fchesten Reisetag.'
	}
	if (isAfter(today, max)) {
		return 'Heute liegt nach dem letzten buchbaren Reisetag.'
	}
	return null
}

export const selectionHint = (selection: 'day' | 'range', draftFrom: string | null, selectableEnd: string | null): string => {
	if (selection === 'day') {
		return 'Reisetag w\u00e4hlen'
	}
	if (draftFrom === null) {
		return 'Starttag w\u00e4hlen'
	}
	return `Endtag w\u00e4hlen \u2013 bis ${dateLabel(selectableEnd ?? draftFrom)}`
}

export const dayClassName = (isInRange: boolean, isStart: boolean, isEnd: boolean): string => [
	'range-calendar-day',
	isInRange ? 'is-in-range' : '',
	isStart ? 'is-start' : '',
	isEnd ? 'is-end' : '',
].filter(Boolean).join(' ')
