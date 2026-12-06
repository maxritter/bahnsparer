import type { ICloudStatusResult } from './icloud-native.js'
import {
	emptySyncMetadata, reconcileCloudRecords,
	type CloudRecord, type SyncMetadata, type SyncSnapshot,
} from './cloud-sync.js'
import { readRaw, writeRaw } from './storage.js'
import { deleteAllICloudRecords, pendingDeletionEntries } from './icloud-sync-service-delete.js'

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

const isObject = (value: unknown): value is Record<string, unknown> =>
	typeof value === 'object' && value !== null

const isNullOr = (value: unknown, type: 'string' | 'number'): boolean =>
	value === null || typeof value === type

const hasDeviceIdentity = (state: Record<string, unknown>): boolean =>
	state.version === ICLOUD_SYNC_STATE_VERSION && typeof state.enabled === 'boolean'
	&& typeof state.deviceId === 'string' && state.deviceId.length > 0

const hasSyncProgress = (state: Record<string, unknown>): boolean =>
	isNullOr(state.accountId, 'string') && isNullOr(state.lastSyncedAt, 'number')
	&& isObject(state.metadata) && isObject(state.metadata.entries)

const readableState = (value: unknown): ICloudSyncState | null => {
	if (!isObject(value) || !hasDeviceIdentity(value) || !hasSyncProgress(value)) {
		return null
	}
	return { ...value, deletePending: value.deletePending === true } as ICloudSyncState
}

export const loadICloudSyncState = async (): Promise<ICloudSyncState> => {
	const raw = await readRaw(ICLOUD_SYNC_STATE_KEY)
	if (raw === null) {
		return emptyICloudSyncState()
	}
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

const readAccount = async (bridge: ICloudBridge): Promise<ICloudStatusResult | null> => {
	try {
		return await bridge.status()
	} catch {
		return null
	}
}

/** The account id when iCloud is usable, otherwise null. */
const availableAccountId = (account: ICloudStatusResult): string | null =>
	account.status === 'available' && account.accountId ? account.accountId : null

const isOtherAccount = (state: ICloudSyncState, accountId: string): boolean =>
	state.accountId !== null && state.accountId !== accountId

const unavailableSyncResult = (
	local: SyncSnapshot, state: ICloudSyncState, accountStatus: ICloudStatusResult['status'], now: number,
): ICloudSyncResult => ({
	status: 'unavailable',
	...pendingLocalState(local, state, now),
	received: 0,
	accountStatus,
})

const accountChangedSyncResult = (
	local: SyncSnapshot, state: ICloudSyncState, accountId: string, accountStatus: ICloudStatusResult['status'],
): ICloudSyncResult => ({
	status: 'accountChanged',
	snapshot: local,
	state: {
		...emptyICloudSyncState(state.deviceId),
		accountId,
	},
	received: 0,
	accountStatus,
})

const mergeWithICloud = async (
	local: SyncSnapshot, state: ICloudSyncState, bridge: ICloudBridge, accountId: string, now: number,
): Promise<Pick<ICloudSyncResult, 'snapshot' | 'state' | 'received'>> => {
	const pulled = await bridge.pull()
	const first = reconcileCloudRecords({
		local,
		metadata: state.metadata,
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
		snapshot: final.snapshot,
		state: {
			...state,
			metadata: { ...final.metadata, accountId },
			lastSyncedAt: now,
		},
		received: first.received + final.received,
	}
}

type SyncRequest = {
	local: SyncSnapshot
	state: ICloudSyncState
	bridge: ICloudBridge
	now: number
}

const syncAvailableAccount = async (
	{ local, state, bridge, now }: SyncRequest, accountId: string, accountStatus: ICloudStatusResult['status'],
): Promise<ICloudSyncResult> => {
	const accountState: ICloudSyncState = {
		...state,
		accountId,
		metadata: { ...state.metadata, accountId },
	}
	try {
		const merged = await mergeWithICloud(local, accountState, bridge, accountId, now)
		return { status: 'ready', ...merged, accountStatus }
	} catch {
		const pending = pendingLocalState(local, accountState, now)
		return { status: 'error', ...pending, received: 0, accountStatus }
	}
}

export const syncICloudSnapshot = async ({ local, state, bridge, now = Date.now() }: {
	local: SyncSnapshot
	state: ICloudSyncState
	bridge: ICloudBridge
	now?: number
}): Promise<ICloudSyncResult> => {
	if (!state.enabled) {
		return { status: 'disabled', snapshot: local, state, received: 0 }
	}
	const account = await readAccount(bridge)
	if (!account) {
		return { status: 'error', ...pendingLocalState(local, state, now), received: 0 }
	}
	const accountId = availableAccountId(account)
	if (!accountId) {
		return unavailableSyncResult(local, state, account.status, now)
	}
	if (isOtherAccount(state, accountId)) {
		return accountChangedSyncResult(local, state, accountId, account.status)
	}
	return syncAvailableAccount({ local, state, bridge, now }, accountId, account.status)
}

const accountChangedDeletion = (
	state: ICloudSyncState, accountId: string, accountStatus: ICloudStatusResult['status'],
): ICloudDeletionResult => ({
	status: 'accountChanged',
	state: state.deletePending ? state : { ...emptyICloudSyncState(state.deviceId), accountId },
	accountStatus,
})

/** Delete every private CloudKit record without first merging it back into an empty device. */
export const deleteICloudData = async ({ state, bridge, now = Date.now() }: {
	state: ICloudSyncState
	bridge: ICloudBridge
	now?: number
}): Promise<ICloudDeletionResult> => {
	const account = await readAccount(bridge)
	if (!account) {
		return { status: 'error', state }
	}
	const accountId = availableAccountId(account)
	if (!accountId) {
		return { status: 'unavailable', state, accountStatus: account.status }
	}
	if (isOtherAccount(state, accountId)) {
		return accountChangedDeletion(state, accountId, account.status)
	}

	try {
		const entries = await deleteAllICloudRecords(state, bridge, now)
		return {
			status: 'ready',
			state: {
				...state,
				accountId,
				metadata: { version: ICLOUD_SYNC_STATE_VERSION, accountId, entries },
				lastSyncedAt: now,
				deletePending: false,
			},
			accountStatus: account.status,
		}
	} catch {
		return {
			status: 'error',
			state: {
				...state,
				metadata: { ...state.metadata, entries: pendingDeletionEntries(state, now) },
				deletePending: true,
			},
			accountStatus: account.status,
		}
	}
}
