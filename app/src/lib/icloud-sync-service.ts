import type { ICloudStatusResult } from './icloud-native.js'
import {
	emptySyncMetadata, reconcileCloudRecords,
	type CloudRecord, type SyncMetadata, type SyncSnapshot,
} from './cloud-sync.js'
import { readRaw, writeRaw } from './storage.js'

export const ICLOUD_SYNC_STATE_KEY = 'bahnsparer.icloud.sync'
export const ICLOUD_SYNC_STATE_VERSION = 1

export interface ICloudSyncState {
	version: number
	enabled: boolean
	deviceId: string
	accountId: string | null
	metadata: SyncMetadata
	lastSyncedAt: number | null
	/** A delete-all request that must be retried before ordinary merging. */
	deletePending: boolean
}

export interface ICloudBridge {
	status(): Promise<ICloudStatusResult>
	pull(): Promise<{ records: CloudRecord[] }>
	push(records: CloudRecord[]): Promise<{ records: CloudRecord[] }>
}

export type ICloudSyncResultStatus = 'disabled' | 'ready' | 'unavailable' | 'error' | 'accountChanged'

export interface ICloudSyncResult {
	status: ICloudSyncResultStatus
	snapshot: SyncSnapshot
	state: ICloudSyncState
	received: number
	accountStatus?: ICloudStatusResult['status']
}

export interface ICloudDeletionResult {
	status: Exclude<ICloudSyncResultStatus, 'disabled'>
	state: ICloudSyncState
	accountStatus?: ICloudStatusResult['status']
}

let fallbackDeviceIdCounter = 0
const deviceId = (): string => {
	if (typeof globalThis.crypto?.randomUUID === 'function') {
		return globalThis.crypto.randomUUID()
	}
	if (typeof globalThis.crypto?.getRandomValues === 'function') {
		const bytes = new Uint8Array(12)
		globalThis.crypto.getRandomValues(bytes)
		return `device-${Date.now()}-${Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('')}`
	}
	fallbackDeviceIdCounter += 1
	return `device-${Date.now()}-${fallbackDeviceIdCounter}`
}

export const emptyICloudSyncState = (id = deviceId()): ICloudSyncState => ({
	version: ICLOUD_SYNC_STATE_VERSION,
	enabled: false,
	deviceId: id,
	accountId: null,
	metadata: emptySyncMetadata(),
	lastSyncedAt: null,
	deletePending: false,
})

const readableState = (value: unknown): ICloudSyncState | null => {
	const state = value as Partial<ICloudSyncState> | null
	if (!state || state.version !== ICLOUD_SYNC_STATE_VERSION || typeof state.enabled !== 'boolean'
		|| typeof state.deviceId !== 'string' || state.deviceId.length === 0
		|| (state.accountId !== null && typeof state.accountId !== 'string')
		|| !state.metadata || typeof state.metadata !== 'object'
		|| typeof state.metadata.entries !== 'object' || state.metadata.entries === null
		|| (state.lastSyncedAt !== null && typeof state.lastSyncedAt !== 'number')) return null
	return { ...state, deletePending: state.deletePending === true } as ICloudSyncState
}

export const loadICloudSyncState = async (): Promise<ICloudSyncState> => {
	const raw = await readRaw(ICLOUD_SYNC_STATE_KEY)
	if (raw === null) return emptyICloudSyncState()
	try {
		return readableState(JSON.parse(raw) as unknown) ?? emptyICloudSyncState()
	} catch {
		return emptyICloudSyncState()
	}
}

export const saveICloudSyncState = async (state: ICloudSyncState): Promise<void> =>
	writeRaw(ICLOUD_SYNC_STATE_KEY, JSON.stringify(state))

export const setICloudSyncEnabled = async (
	state: ICloudSyncState, enabled: boolean,
): Promise<ICloudSyncState> => {
	const next = { ...state, enabled }
	await saveICloudSyncState(next)
	return next
}

const pendingLocalState = (
	local: SyncSnapshot, state: ICloudSyncState, now: number,
): { snapshot: SyncSnapshot, state: ICloudSyncState } => {
	const pending = reconcileCloudRecords({
		local,
		metadata: state.metadata,
		remote: [],
		deviceId: state.deviceId,
		now,
	})
	return {
		snapshot: local,
		state: { ...state, metadata: pending.metadata },
	}
}

export const syncICloudSnapshot = async ({ local, state, bridge, now = Date.now() }: {
	local: SyncSnapshot
	state: ICloudSyncState
	bridge: ICloudBridge
	now?: number
}): Promise<ICloudSyncResult> => {
	if (!state.enabled) return { status: 'disabled', snapshot: local, state, received: 0 }

	let account: ICloudStatusResult
	try {
		account = await bridge.status()
	} catch {
		const pending = pendingLocalState(local, state, now)
		return { status: 'error', ...pending, received: 0 }
	}
	if (account.status !== 'available' || !account.accountId) {
		const pending = pendingLocalState(local, state, now)
		return {
			status: 'unavailable',
			...pending,
			received: 0,
			accountStatus: account.status,
		}
	}
	if (state.accountId !== null && state.accountId !== account.accountId) {
		return {
			status: 'accountChanged',
			snapshot: local,
			state: {
				...emptyICloudSyncState(state.deviceId),
				accountId: account.accountId,
			},
			received: 0,
			accountStatus: account.status,
		}
	}

	const accountState: ICloudSyncState = {
		...state,
		accountId: account.accountId,
		metadata: { ...state.metadata, accountId: account.accountId },
	}
	try {
		const pulled = await bridge.pull()
		const first = reconcileCloudRecords({
			local,
			metadata: accountState.metadata,
			remote: pulled.records,
			deviceId: state.deviceId,
			now,
		})
		const pushed = await bridge.push(first.records)
		const final = reconcileCloudRecords({
			local: first.snapshot,
			metadata: first.metadata,
			remote: pushed.records,
			deviceId: state.deviceId,
			now: now + 1,
		})
		return {
			status: 'ready',
			snapshot: final.snapshot,
			state: {
				...accountState,
				metadata: { ...final.metadata, accountId: account.accountId },
				lastSyncedAt: now,
			},
			received: first.received + final.received,
			accountStatus: account.status,
		}
	} catch {
		const pending = pendingLocalState(local, accountState, now)
		return { status: 'error', ...pending, received: 0, accountStatus: account.status }
	}
}

const cloudKind = (value: string): CloudRecord['kind'] | null =>
	value === 'watch' || value === 'journey' || value === 'route' || value === 'settings' ? value : null

/** Delete every private CloudKit record without first merging it back into an empty device. */
export const deleteICloudData = async ({ state, bridge, now = Date.now() }: {
	state: ICloudSyncState
	bridge: ICloudBridge
	now?: number
}): Promise<ICloudDeletionResult> => {
	let account: ICloudStatusResult
	try {
		account = await bridge.status()
	} catch {
		return { status: 'error', state }
	}
	if (account.status !== 'available' || !account.accountId) {
		return { status: 'unavailable', state, accountStatus: account.status }
	}
	if (state.accountId !== null && state.accountId !== account.accountId) {
		if (state.deletePending) {
			return {
				status: 'accountChanged',
				state,
				accountStatus: account.status,
			}
		}
		return {
			status: 'accountChanged',
			state: { ...emptyICloudSyncState(state.deviceId), accountId: account.accountId },
			accountStatus: account.status,
		}
	}

	try {
		const pulled = await bridge.pull()
		const byKey = new Map<string, CloudRecord>()
		for (const record of pulled.records) {
			if (!cloudKind(record.kind) || !record.id) continue
			byKey.set(`${record.kind}:${record.id}`, record)
		}
		for (const key of Object.keys(state.metadata.entries)) {
			const separator = key.indexOf(':')
			const kind = cloudKind(key.slice(0, separator))
			const id = key.slice(separator + 1)
			if (!kind || !id || byKey.has(key)) continue
			const metadata = state.metadata.entries[key]
			byKey.set(key, {
				kind,
				id,
				payload: null,
				modifiedAt: metadata.modifiedAt,
				deviceId: metadata.deviceId,
				deleted: metadata.deleted,
			})
		}
		const tombstones = [...byKey.entries()].map(([key, record]) => ({
			...record,
			payload: null,
			modifiedAt: Math.max(now, record.modifiedAt + 1, (state.metadata.entries[key]?.modifiedAt ?? 0) + 1),
			deviceId: state.deviceId,
			deleted: true,
		}))
		let saved = await bridge.push(tombstones)
		let conflicts = saved.records.filter(record => !record.deleted)
		if (conflicts.length > 0) {
			const conflictByKey = new Map(conflicts.map(record => [`${record.kind}:${record.id}`, record]))
			const retry = tombstones.map(record => {
				const conflict = conflictByKey.get(`${record.kind}:${record.id}`)
				return conflict
					? { ...record, modifiedAt: Math.max(record.modifiedAt + 1, conflict.modifiedAt + 1) }
					: record
			})
			saved = await bridge.push(retry)
			conflicts = saved.records.filter(record => !record.deleted)
			if (conflicts.length > 0) throw new Error('CloudKit delete conflict')
			for (let index = 0; index < tombstones.length; index++) tombstones[index] = retry[index]
		}
		const entries: SyncMetadata['entries'] = {}
		for (const record of tombstones) {
			entries[`${record.kind}:${record.id}`] = {
				fingerprint: null,
				modifiedAt: record.modifiedAt,
				deviceId: record.deviceId,
				deleted: true,
			}
		}
		return {
			status: 'ready',
			state: {
				...state,
				accountId: account.accountId,
				metadata: { version: ICLOUD_SYNC_STATE_VERSION, accountId: account.accountId, entries },
				lastSyncedAt: now,
				deletePending: false,
			},
			accountStatus: account.status,
		}
	} catch {
		const entries: SyncMetadata['entries'] = {}
		for (const [key, entry] of Object.entries(state.metadata.entries)) {
			entries[key] = {
				fingerprint: null,
				modifiedAt: Math.max(now, entry.modifiedAt + 1),
				deviceId: state.deviceId,
				deleted: true,
			}
		}
		return {
			status: 'error',
			state: {
				...state,
				metadata: { ...state.metadata, entries },
				deletePending: true,
			},
			accountStatus: account.status,
		}
	}
}
