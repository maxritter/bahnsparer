// When DB reprices, by Berlin clock hour, and how much of the clock and how many
// nights the collection has covered. Re-exported by analyze.ts.

import { despike, isRepricing, pricedSeries } from './analyze-series.ts'
import type { Sample } from './types.ts'

/**
 * When DB reprices, by hour of the day in Berlin time.
 *
 * Colour for the story, and an argument in itself: a repricing at 03:00 is one
 * no traveller was ever going to catch by hand. Counted per series over
 * consecutive observations, so the hour recorded is the hour the NEW price was
 * first seen.
 */
const BERLIN_HOUR = new Intl.DateTimeFormat('de-DE', {
	timeZone: 'Europe/Berlin', hour: '2-digit', hour12: false,
})

/**
 * The Berlin hour of an instant, 0-23.
 *
 * Read out of formatToParts, not format(): the de-DE locale renders an
 * hour-only format as "03 Uhr", so Number(format(...)) is NaN and every
 * repricing was silently dropped - the analysis reported that DB never changes
 * a price at night, which is the opposite of the point.
 */
const berlinHour = (epochMs: number): number | null => {
	const part = BERLIN_HOUR.formatToParts(new Date(epochMs)).find(p => p.type === 'hour')
	if (!part) {
		return null
	}
	const hour = Number(part.value)
	// de-DE can use the h24 cycle, where midnight is "24".
	return Number.isFinite(hour) ? hour % 24 : null
}

export const repricingByHour = (samples: Sample[]): { hour: number; changes: number }[] => {
	const counts = new Array<number>(24).fill(0)
	for (const list of pricedSeries(samples)) {
		// Despiked, or a single bad reading would be counted as two repricings.
		const prices = despike(list.map(s => s.minPrice as number)).values
		for (let i = 1; i < list.length; i++) {
			// Berlin time is what a German reader thinks in. Intl is unavailable in
			// the Background Runner but this is plain Node, where it is fine.
			const hour = isRepricing(prices[i - 1], prices[i]) ? berlinHour(list[i].tsEpoch) : null
			if (hour !== null) {
				counts[hour]++
			}
		}
	}
	return counts.map((changes, hour) => ({ hour, changes }))
}

/**
 * Which clock hours the collection has actually OBSERVED, Berlin time.
 *
 * ⛔ Required before any claim about when DB reprices. After five hours of
 * collection every observed change fell between 10:00 and 14:00 - not because DB
 * reprices at midday, but because the collector had only been running from 09:25.
 * Reading that as a finding would have put a false claim in the study. A
 * repricing pattern may only be stated for hours this returns.
 */
export const observedHours = (samples: Sample[]): number[] => {
	const seen = new Set<number>()
	for (const s of samples) {
		const hour = s.ok ? berlinHour(s.tsEpoch) : null
		if (hour !== null) {
			seen.add(hour)
		}
	}
	return [...seen].sort((a, b) => a - b)
}

/** True once every clock hour has been observed at least once. */
export const coversFullDay = (samples: Sample[]): boolean => observedHours(samples).length === 24

const BERLIN_DATE = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Berlin' })

/**
 * How many separate NIGHTS the collection has covered, counting Berlin calendar
 * dates on which anything between 22:00 and 05:59 was sampled.
 *
 * ⛔ Required before calling a nightly pattern a pattern. After 23 h the study
 * found 104 of 375 repricings inside a single hour around 23:20 - a striking
 * result, and one seen on exactly ONE night. One occurrence is an anecdote; a
 * recurring batch needs at least a second night to be claimed as one.
 */
export const nightsObserved = (samples: Sample[]): number => {
	const nights = new Set<string>()
	for (const s of samples) {
		const hour = s.ok ? berlinHour(s.tsEpoch) : null
		if (hour === null || (hour < 22 && hour >= 6)) {
			continue
		}
		// A 00:30 sample belongs to the night that began the previous evening.
		const shifted = new Date(s.tsEpoch - (hour < 6 ? 12 * 3_600_000 : 0))
		nights.add(BERLIN_DATE.format(shifted))
	}
	return nights.size
}
