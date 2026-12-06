import { describe, expect, it } from 'vitest'
import { defaultSettings, optionsFromSettings } from '../../src/lib/settings.js'
import {
	deleteICloudData, emptyICloudSyncState, syncICloudSnapshot, type ICloudBridge,
} from '../../src/lib/icloud-sync-service.js'
import type { CloudRecord, SyncSnapshot } from '../../src/lib/cloud-sync.js'
import type { WatchConfig } from '../../src/lib/types.js'

const watch = (id: string, createdAt = 100): WatchConfig => ({
	id,
	origin: { id: '8011160', extId: '8011160', name: 'Berlin Hbf' },
	destination: { id: '8000261', extId: '8000261', name: 'M\u00fcnchen Hbf' },
	options: optionsFromSettings(defaultSettings()),
	filters: defaultSettings().defaults.filters,
	threshold: null,
	days: 14,
	createdAt,
})

const snapshot = (watches: WatchConfig[] = []): SyncSnapshot => ({
	watches,
	journeys: [],
	routes: [],
	settings: defaultSettings(),
})

const cloudWatch = (value: WatchConfig, modifiedAt = 200): CloudRecord => ({
	kind: 'watch',
	id: value.id,
	payload: JSON.stringify(value),
	modifiedAt,
	deviceId: 'ipad',
	deleted: false,
})

const bridge = ({ remote = [], status = 'available', accountId = 'account-a', failPull = false }: {
	remote?: CloudRecord[]
	status?: 'available' | 'noAccount' | 'restricted' | 'temporarilyUnavailable'
	accountId?: string
	failPull?: boolean
} = {}): ICloudBridge & { calls: string[] } => {
	const calls: string[] = []
	return {
		calls,
		status: async () => {
			calls.push('status')
			return { status, ...(status === 'available' ? { accountId } : {}) }
		},
		pull: async () => {
			calls.push('pull')
			if (failPull) throw new Error('offline')
			return { records: remote }
		},
		push: async records => {
			calls.push('push')
			return { records }
		},
	}
}

describe('iCloud sync orchestration', () => {
	it('does nothing while the explicit opt-in is disabled', async () => {
		const native = bridge()
		const local = snapshot([watch('local')])
		const result = await syncICloudSnapshot({
			local,
			state: emptyICloudSyncState('iphone'),
			bridge: native,
			now: 1_000,
		})
		expect(result.status).toBe('disabled')
		expect(result.snapshot).toEqual(local)
		expect(native.calls).toEqual([])
	})

	it('pulls before it pushes so a new iPad cannot erase existing cloud data', async () => {
		const existing = watch('cloud')
		const native = bridge({ remote: [cloudWatch(existing)] })
		const result = await syncICloudSnapshot({
			local: snapshot(),
			state: { ...emptyICloudSyncState('new-ipad'), enabled: true },
			bridge: native,
			now: 1_000,
		})
		expect(native.calls).toEqual(['status', 'pull', 'push'])
		expect(result.snapshot.watches).toHaveLength(1)
		expect(result.snapshot.watches[0]).toMatchObject({ id: existing.id })
		expect(result.received).toBe(1)
		expect(result.status).toBe('ready')
	})

	it('keeps local data and records its pending metadata while offline', async () => {
		const local = snapshot([watch('local')])
		const result = await syncICloudSnapshot({
			local,
			state: { ...emptyICloudSyncState('iphone'), enabled: true },
			bridge: bridge({ failPull: true }),
			now: 1_000,
		})
		expect(result.status).toBe('error')
		expect(result.snapshot).toEqual(local)
		expect(result.state.metadata.entries['watch:local']).toMatchObject({ deleted: false })
		expect(result.state.lastSyncedAt).toBeNull()
	})

	it('does not upload data when the Apple account changed', async () => {
		const state = {
			...emptyICloudSyncState('iphone'),
			enabled: true,
			accountId: 'account-a',
		}
		const native = bridge({ accountId: 'account-b' })
		const result = await syncICloudSnapshot({
			local: snapshot([watch('old-account')]),
			state,
			bridge: native,
			now: 1_000,
		})
		expect(result.status).toBe('accountChanged')
		expect(result.state.enabled).toBe(false)
		expect(result.state.accountId).toBe('account-b')
		expect(result.snapshot.watches).toHaveLength(1)
		expect(native.calls).toEqual(['status'])
	})

	it('reports an unavailable account without changing local data', async () => {
		const local = snapshot([watch('local')])
		const result = await syncICloudSnapshot({
			local,
			state: { ...emptyICloudSyncState('iphone'), enabled: true },
			bridge: bridge({ status: 'noAccount' }),
			now: 1_000,
		})
		expect(result.status).toBe('unavailable')
		expect(result.snapshot).toEqual(local)
	})

	it('applies the records returned by CloudKit conflict resolution', async () => {
		const server = watch('same')
		server.label = 'iPad'
		const native: ICloudBridge = {
			status: async () => ({ status: 'available', accountId: 'account-a' }),
			pull: async () => ({ records: [] }),
			push: async () => ({ records: [cloudWatch(server, 5_000)] }),
		}
		const result = await syncICloudSnapshot({
			local: snapshot([watch('same')]),
			state: { ...emptyICloudSyncState('iphone'), enabled: true },
			bridge: native,
			now: 1_000,
		})
		expect(result.snapshot.watches[0].label).toBe('iPad')
		expect(result.received).toBe(1)
	})

	it('turns every known cloud record into a newer tombstone when all data is deleted', async () => {
		const native = bridge({ remote: [cloudWatch(watch('cloud'), 5_000)] })
		const state = {
			...emptyICloudSyncState('iphone'),
			enabled: false,
			accountId: 'account-a',
		}
		const result = await deleteICloudData({ state, bridge: native, now: 1_000 })

		expect(result.status).toBe('ready')
		expect(native.calls).toEqual(['status', 'pull', 'push'])
		expect(result.state.metadata.entries['watch:cloud']).toMatchObject({
			deleted: true,
			modifiedAt: 5_001,
		})
	})

	it('does not report cloud deletion as complete while offline', async () => {
		const state = {
			...emptyICloudSyncState('iphone'),
			enabled: true,
			accountId: 'account-a',
		}
		const result = await deleteICloudData({ state, bridge: bridge({ failPull: true }), now: 1_000 })

		expect(result.status).toBe('error')
		expect(result.state.lastSyncedAt).toBeNull()
		expect(result.state.deletePending).toBe(true)
	})

	it('keeps a pending deletion tied to its previous Apple account', async () => {
		const state = {
			...emptyICloudSyncState('iphone'),
			enabled: false,
			accountId: 'account-a',
			deletePending: true,
		}
		const result = await deleteICloudData({
			state,
			bridge: bridge({ accountId: 'account-b' }),
			now: 1_000,
		})

		expect(result.status).toBe('accountChanged')
		expect(result.state).toEqual(state)
	})

	it('retries a delete conflict and only reports success for tombstone winners', async () => {
		const existing = cloudWatch(watch('cloud'), 5_000)
		let pushes = 0
		const native: ICloudBridge = {
			status: async () => ({ status: 'available', accountId: 'account-a' }),
			pull: async () => ({ records: [existing] }),
			push: async records => {
				pushes++
				return pushes === 1 ? { records: [{ ...existing, modifiedAt: 8_000 }] } : { records }
			},
		}
		const result = await deleteICloudData({
			state: { ...emptyICloudSyncState('iphone'), accountId: 'account-a' },
			bridge: native,
			now: 1_000,
		})

		expect(pushes).toBe(2)
		expect(result.status).toBe('ready')
		expect(result.state.metadata.entries['watch:cloud']).toMatchObject({
			deleted: true,
			modifiedAt: 8_001,
		})
	})
})
