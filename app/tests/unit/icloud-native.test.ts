import { beforeEach, describe, expect, it, vi } from 'vitest'

const native = vi.hoisted(() => ({
	platform: 'ios',
	status: vi.fn(),
	pull: vi.fn(),
	push: vi.fn(),
}))

vi.mock('@capacitor/core', () => ({
	Capacitor: {
		isNativePlatform: () => native.platform !== 'web',
		getPlatform: () => native.platform,
	},
	registerPlugin: vi.fn(() => ({
		status: native.status,
		pull: native.pull,
		push: native.push,
	})),
}))

import {
	getICloudStatus,
	pullICloudRecords,
	pushICloudRecords,
	supportsICloudSync,
} from '../../src/lib/icloud-native.js'
import type { CloudRecord } from '../../src/lib/cloud-sync.js'

const record: CloudRecord = {
	kind: 'route',
	id: 'route-1',
	payload: '{"id":"route-1"}',
	modifiedAt: 123,
	deviceId: 'device-1',
	deleted: false,
}

describe('native iCloud bridge', () => {
	beforeEach(() => {
		native.platform = 'ios'
		native.status.mockReset()
		native.pull.mockReset()
		native.push.mockReset()
	})

	it('forwards status and record operations on iOS', async () => {
		native.status.mockResolvedValue({ status: 'available', accountId: 'hashed-account' })
		native.pull.mockResolvedValue({ records: [record] })
		native.push.mockResolvedValue({ records: [record] })

		expect(supportsICloudSync()).toBe(true)
		await expect(getICloudStatus()).resolves.toEqual({ status: 'available', accountId: 'hashed-account' })
		await expect(pullICloudRecords()).resolves.toEqual({ records: [record] })
		await expect(pushICloudRecords([record])).resolves.toEqual({ records: [record] })
		expect(native.push).toHaveBeenCalledWith({ records: [record] })
	})

	it('normalizes omitted empty native record arrays', async () => {
		native.pull.mockResolvedValue({})
		native.push.mockResolvedValue({})

		await expect(pullICloudRecords()).resolves.toEqual({ records: [] })
		await expect(pushICloudRecords([])).resolves.toEqual({ records: [] })
	})

	it.each(['android', 'web'])('never calls the CloudKit plugin on %s', async platform => {
		native.platform = platform

		expect(supportsICloudSync()).toBe(false)
		await expect(getICloudStatus()).rejects.toThrow('only available in the iOS app')
		await expect(pullICloudRecords()).rejects.toThrow('only available in the iOS app')
		await expect(pushICloudRecords([record])).rejects.toThrow('only available in the iOS app')
		expect(native.status).not.toHaveBeenCalled()
		expect(native.pull).not.toHaveBeenCalled()
		expect(native.push).not.toHaveBeenCalled()
	})
})
