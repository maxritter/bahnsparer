import { afterEach, describe, expect, it, vi } from 'vitest'
import { CHRISTMAS_PROGRESS_URL, fetchChristmasProgress, parseChristmasProgress, readChristmasProgress } from '../../src/lib/christmas-progress.js'

const payload = { id: 58225, donated_amount_in_cents: 10_000, requested_amount_in_cents: 1_000_000 }

afterEach(() => {
	localStorage.clear()
	vi.unstubAllGlobals()
})

describe('Christmas progress', () => {
	it('uses collected donations and a changed goal without capping the real amount', () => {
		expect(parseChristmasProgress({ ...payload, donated_amount_in_cents: 3_000_000, forwarded_amount_in_cents: 0, requested_amount_in_cents: 2_000_000 }, 100)).toEqual({ donatedCents: 3_000_000, goalCents: 2_000_000, checkedAt: 100 })
		expect(parseChristmasProgress({ ...payload, requested_amount_in_cents: 0 }, 100)?.goalCents).toBeNull()
		expect(parseChristmasProgress({ ...payload, requested_amount_in_cents: null }, 100)?.goalCents).toBeNull()
	})

	it('rejects missing, malformed and other-campaign totals rather than showing a false zero', () => {
		for (const invalid of [null, {}, { ...payload, id: 45595 }, { ...payload, donated_amount_in_cents: -1 }, { ...payload, donated_amount_in_cents: '10000' }, { ...payload, requested_amount_in_cents: Infinity }, { ...payload, requested_amount_in_cents: 1.5 }]) {
			expect(parseChristmasProgress(invalid, 100)).toBeNull()
		}
	})

	it('loads only the public fundraiser and retains the previous total on a later failure', async () => {
		const request = vi.fn().mockResolvedValueOnce({ ok: true, json: async () => payload }).mockResolvedValueOnce({ ok: false })
		vi.stubGlobal('fetch', request)
		const progress = await fetchChristmasProgress()
		expect(request).toHaveBeenCalledWith(CHRISTMAS_PROGRESS_URL, expect.objectContaining({ credentials: 'omit', referrerPolicy: 'no-referrer' }))
		expect(readChristmasProgress()).toEqual(progress)
		await expect(fetchChristmasProgress()).rejects.toThrow()
		expect(readChristmasProgress()).toEqual(progress)
	})

	it('ignores damaged local cache', () => {
		localStorage.setItem('bahnsparer.christmas-progress.58225', '{broken')
		expect(readChristmasProgress()).toBeNull()
	})
})
