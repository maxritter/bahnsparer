// Today's fare list, answered with its first page and grown page by page.
//
// The day answers with its first hour, like before; the later pages keep
// arriving through `onPartial`. Waiting for all of them held a fixed-date
// search for today back about 20 s (Pixel 7a, 2026-09-29).
import type { DbApi } from './db-api.js'
import type { LaterPages } from './journey-pages.js'
import type { Connection, DayFares, FareOptions } from './types.js'

export interface TodayStream extends Pick<LaterPages, 'schedule' | 'active'> {
	api: DbApi
	from: string
	to: string
	requestAt: string
	options: FareOptions
	laterPages: number
	onPartial: (day: DayFares) => void
	/** First-class verification; `afterInitial` once the first answer is out. */
	verify: (day: DayFares, afterInitial: boolean) => Promise<DayFares>
	/** Today's fares from the connections found so far. */
	todayOf: (found: Connection[]) => DayFares
}

/** The first delivery resolves the day; every later one is a partial update. */
class TodayDelivery {
	private readonly stream: TodayStream
	private readonly resolve: (day: DayFares) => void
	private readonly reject: (error: unknown) => void
	private hasAnswered = false
	private verification = Promise.resolve()

	constructor (stream: TodayStream, resolve: (day: DayFares) => void, reject: (error: unknown) => void) {
		this.stream = stream
		this.resolve = resolve
		this.reject = reject
	}

	get answered (): boolean {
		return this.hasAnswered
	}

	deliver (day: DayFares): void {
		if (this.stream.options.firstClass) {
			this.verification = this.verification
				.then(() => this.verifyThenSettle(day))
				.catch(this.reject)
			return
		}
		this.settle(day)
	}

	private settle (day: DayFares): void {
		if (this.hasAnswered) {
			this.stream.onPartial(day)
			return
		}
		this.hasAnswered = true
		this.resolve(day)
	}

	/** True when a newer search replaced this one; rejects a still-open answer. */
	private aborted (): boolean {
		const { active } = this.stream
		if (!active || active()) {
			return false
		}
		if (!this.hasAnswered) {
			this.reject(new Error('aborted'))
		}
		return true
	}

	private async verifyThenSettle (day: DayFares): Promise<void> {
		if (this.aborted()) {
			return
		}
		const checked = await this.stream.verify(day, this.hasAnswered)
		if (this.aborted()) {
			return
		}
		this.settle(checked)
	}
}

export const streamToday = (stream: TodayStream): Promise<DayFares> =>
	new Promise<DayFares>((resolve, reject) => {
		const { api, from, to, requestAt, options, laterPages, schedule, active, todayOf } = stream
		const delivery = new TodayDelivery(stream, resolve, reject)
		let latest: Connection[] = []
		api.journeysAt(from, to, requestAt, options, {
			laterPages,
			schedule,
			active,
			onPage: found => {
				latest = found
				// Marked as still loading; the final answer below clears it.
				const partial = todayOf(found)
				if (partial.intervals.length > 0) {
					delivery.deliver({ ...partial, laterPending: true })
				}
			},
		}).then(found => delivery.deliver(todayOf(found)), error => {
			if (delivery.answered) {
				delivery.deliver(todayOf(latest))
			} else {
				reject(error)
			}
		})
	})
