/** Only fields verified with the connected account on Navigator's mobile API. */
export interface BahnBonus {
	subscribed: boolean
	locked: boolean | null
	bonusPoints: number | null
	statusPoints: number | null
	hasNoStatusLevel: boolean
}

const count = (value: unknown): number | null =>
	typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null

/** Missing, malformed and unavailable values stay unknown rather than zero. */
export const parseBahnBonus = (value: Record<string, unknown>): BahnBonus => {
	if (typeof value.bbSubscription !== 'boolean') {
		throw new TypeError('BahnBonus participation is missing')
	}
	return {
		subscribed: value.bbSubscription,
		locked: typeof value.bbLock === 'boolean' ? value.bbLock : null,
		bonusPoints: count(value.activeBonusPoints),
		statusPoints: count(value.activeStatusPoints),
		hasNoStatusLevel: value.statusLevel === '0' || value.statusLevel === 0,
	}
}
