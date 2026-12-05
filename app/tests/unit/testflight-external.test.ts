import { describe, expect, it, vi } from 'vitest'

import {
	enableAutomaticNotifications,
	isHandedOff,
	shouldSubmitForBetaReview,
} from '../../scripts/testflight-external.mjs'

describe('enableAutomaticNotifications', () => {
	it('enables Apple\'s automatic tester notification before external distribution', async () => {
		const call = vi
			.fn()
			.mockResolvedValueOnce({ data: { id: 'beta-detail-42' } })
			.mockResolvedValueOnce({ data: { id: 'beta-detail-42' } })

		await enableAutomaticNotifications('signed-token', 'build-17', call)

		expect(call).toHaveBeenNthCalledWith(
			1,
			'signed-token',
			'/builds/build-17/buildBetaDetail',
		)
		expect(call).toHaveBeenNthCalledWith(
			2,
			'signed-token',
			'/buildBetaDetails/beta-detail-42',
			{
				method: 'PATCH',
				body: JSON.stringify({
					data: {
						type: 'buildBetaDetails',
						id: 'beta-detail-42',
						attributes: { autoNotifyEnabled: true },
					},
				}),
			},
		)
	})

	it('stops instead of distributing a build with no beta detail', async () => {
		const call = vi.fn().mockResolvedValue({ data: null })

		await expect(
			enableAutomaticNotifications('signed-token', 'build-17', call),
		).rejects.toThrow('has no beta detail')
		expect(call).toHaveBeenCalledTimes(1)
	})
})

describe('shouldSubmitForBetaReview', () => {
	it("submits only builds that have not entered Apple's review pipeline", () => {
		expect(shouldSubmitForBetaReview('READY_FOR_BETA_SUBMISSION')).toBe(true)
		expect(shouldSubmitForBetaReview('unknown')).toBe(false)
		expect(shouldSubmitForBetaReview('WAITING_FOR_BETA_REVIEW')).toBe(false)
		expect(shouldSubmitForBetaReview('IN_BETA_REVIEW')).toBe(false)
		expect(shouldSubmitForBetaReview('IN_BETA_TESTING')).toBe(false)
	})

	it('accepts only states that prove Apple owns the next step', () => {
		expect(isHandedOff('WAITING_FOR_BETA_REVIEW')).toBe(true)
		expect(isHandedOff('IN_BETA_REVIEW')).toBe(true)
		expect(isHandedOff('IN_BETA_TESTING')).toBe(true)
		expect(isHandedOff('READY_FOR_BETA_SUBMISSION')).toBe(false)
		expect(isHandedOff('BETA_REVIEW_REJECTED')).toBe(false)
		expect(isHandedOff('unknown')).toBe(false)
	})
})
