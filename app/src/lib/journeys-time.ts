import type { TrackedLeg } from './journeys.js'

export const ms = (iso: string): number => new Date(iso).getTime()

/** Whether this leg's observed arrival has happened by `nowMs`; false for none or an unreadable time. */
export const arrivedBy = (leg: TrackedLeg, nowMs: number): boolean =>
	leg.actualArrival !== null && ms(leg.actualArrival) <= nowMs
