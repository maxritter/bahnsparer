import { useMemo, useRef, useState, type Dispatch, type RefObject, type SetStateAction } from 'react'
import type { ICloudSyncStatus } from './components/SyncSettings.js'
import { preserveLocalRouteCache, type SyncSnapshot } from './lib/cloud-sync.js'
import { getICloudStatus, pullICloudRecords, pushICloudRecords } from './lib/icloud-native.js'
import {
	deleteICloudData, emptyICloudSyncState, loadICloudSyncState, saveICloudSyncState,
	setICloudSyncEnabled, syncICloudSnapshot,
	type ICloudBridge, type ICloudSyncResult, type ICloudSyncState,
} from './lib/icloud-sync-service.js'
import { saveAppState, saveJourneys, saveWatchConfigs, type AppState } from './lib/storage.js'
import { emptyWatchState, toWatchConfig, type Watch, type WatchConfig } from './lib/types.js'
import type { AppStore } from './App-core.js'
import { platform } from './App-platform.js'
import { iCloudDeletionStatus, iCloudSyncedStatus, iCloudUnsyncedStatus } from './App-status.js'

type SyncPhase = 'merging' | 'syncing'

const iCloudBridge: ICloudBridge = {
	status: getICloudStatus,
	pull: pullICloudRecords,
	push: pushICloudRecords,
}

/** Everything one iCloud round reads and writes, all of it stable for the app's lifetime. */
interface CloudSync {
	store: AppStore
	stateRef: RefObject<ICloudSyncState | null>
	setState: Dispatch<SetStateAction<ICloudSyncState | null>>
	setStatus: Dispatch<SetStateAction<ICloudSyncStatus>>
	running: RefObject<boolean>
	again: RefObject<boolean>
	waiters: RefObject<Array<() => void>>
	resetting: RefObject<boolean>
}

const currentCloudSnapshot = ({ watchesRef, journeysRef, stateRef }: AppStore): SyncSnapshot => ({
	watches: watchesRef.current.map(toWatchConfig),
	journeys: journeysRef.current,
	routes: stateRef.current.routes,
	settings: stateRef.current.settings,
})

/** Keeps a watch's runner state when its configuration came back unchanged. */
const mergeCloudWatches = (current: Watch[], configs: WatchConfig[]): Watch[] => {
	const previousWatches = new Map(current.map(watch => [watch.id, watch]))
	return configs.map(config => {
		const previous = previousWatches.get(config.id)
		const sameConfig = previous
			&& JSON.stringify(toWatchConfig(previous)) === JSON.stringify(config)
		return {
			...(sameConfig ? previous : emptyWatchState()),
			...config,
		}
	})
}

const applyCloudResult = async (store: AppStore, result: ICloudSyncResult): Promise<void> => {
	const nextState: AppState = {
		...store.stateRef.current,
		settings: result.snapshot.settings,
		routes: preserveLocalRouteCache(result.snapshot.routes, store.stateRef.current.routes),
	}
	const nextWatches = mergeCloudWatches(store.watchesRef.current, result.snapshot.watches)
	store.stateRef.current = nextState
	store.watchesRef.current = nextWatches
	store.journeysRef.current = result.snapshot.journeys
	store.setState(nextState)
	store.setWatches(nextWatches)
	store.setJourneys(result.snapshot.journeys)
	await Promise.all([
		saveAppState(nextState),
		saveWatchConfigs(result.snapshot.watches),
		saveJourneys(result.snapshot.journeys),
	])
}

const keepICloudState = async (cloud: CloudSync, next: ICloudSyncState): Promise<void> => {
	cloud.stateRef.current = next
	cloud.setState(next)
	await saveICloudSyncState(next)
}

const deletePendingICloudData = async (cloud: CloudSync, stored: ICloudSyncState): Promise<void> => {
	cloud.setStatus({
		enabled: stored.enabled,
		phase: 'syncing',
		lastSyncedAt: stored.lastSyncedAt,
		message: 'Bahnsparer-Daten werden aus iCloud gel\u00f6scht \u2026',
	})
	const deletion = await deleteICloudData({ state: stored, bridge: iCloudBridge })
	await keepICloudState(cloud, deletion.state)
	cloud.setStatus(iCloudDeletionStatus(deletion))
}

/** The stored state a round may sync, or null when the round has to stop first. */
const syncableState = async (cloud: CloudSync): Promise<ICloudSyncState | null> => {
	const stored = cloud.stateRef.current
	if (!stored) {
		return null
	}
	if (stored.deletePending) {
		await deletePendingICloudData(cloud, stored)
		return null
	}
	return stored.enabled ? stored : null
}

/** One iCloud round; false when the sync must stop rather than check for another round. */
const runICloudSyncRound = async (cloud: CloudSync, phase: SyncPhase): Promise<boolean> => {
	if (cloud.resetting.current) {
		return false
	}
	cloud.again.current = false
	const stored = await syncableState(cloud)
	if (!stored) {
		return false
	}
	cloud.setStatus(current => ({
		...current,
		enabled: true,
		phase,
		message: null,
	}))
	const local = currentCloudSnapshot(cloud.store)
	const fingerprint = JSON.stringify(local)
	const result = await syncICloudSnapshot({
		local,
		state: stored,
		bridge: iCloudBridge,
	})
	await keepICloudState(cloud, result.state)

	if (result.status !== 'ready') {
		cloud.setStatus(iCloudUnsyncedStatus(result))
		return true
	}
	// A local edit made while CloudKit was answering must never be
	// replaced by the older snapshot that started this round.
	if (JSON.stringify(currentCloudSnapshot(cloud.store)) !== fingerprint) {
		cloud.again.current = true
		return true
	}
	await applyCloudResult(cloud.store, result)
	cloud.setStatus(iCloudSyncedStatus(result))
	return true
}

const runICloudSync = async (cloud: CloudSync, phase: SyncPhase = 'syncing'): Promise<void> => {
	if (platform !== 'ios' || cloud.resetting.current) {
		return
	}
	if (cloud.running.current) {
		cloud.again.current = true
		return
	}
	cloud.running.current = true
	try {
		let another = true
		while (another) {
			another = await runICloudSyncRound(cloud, phase) && cloud.again.current
		}
	} finally {
		cloud.running.current = false
		for (const resolve of cloud.waiters.current.splice(0)) {
			resolve()
		}
	}
}

const waitForCloudSync = async (cloud: CloudSync): Promise<void> => {
	if (!cloud.running.current) {
		return
	}
	await new Promise<void>(resolve => cloud.waiters.current.push(resolve))
}

const restoreICloud = async (cloud: CloudSync): Promise<void> => {
	const storedICloud = await loadICloudSyncState()
	cloud.stateRef.current = storedICloud
	cloud.setState(storedICloud)
	cloud.setStatus({
		enabled: storedICloud.enabled,
		phase: 'idle',
		lastSyncedAt: storedICloud.lastSyncedAt,
		message: null,
	})
	if (storedICloud.enabled || storedICloud.deletePending) {
		await runICloudSync(cloud, storedICloud.deletePending ? 'syncing' : 'merging')
	}
}

const toggleICloud = async (cloud: CloudSync): Promise<void> => {
	if (platform !== 'ios' || cloud.resetting.current) {
		return
	}
	const current = cloud.stateRef.current ?? emptyICloudSyncState()
	const enabled = !current.enabled
	const next = await setICloudSyncEnabled(current, enabled)
	cloud.stateRef.current = next
	cloud.setState(next)
	cloud.setStatus({
		enabled,
		phase: enabled ? 'merging' : 'idle',
		lastSyncedAt: next.lastSyncedAt,
		message: null,
	})
	if (enabled) {
		await runICloudSync(cloud, 'merging')
	}
}

const retryICloud = async (cloud: CloudSync): Promise<void> => {
	if (platform !== 'ios' || cloud.resetting.current) {
		return
	}
	let current = cloud.stateRef.current ?? emptyICloudSyncState()
	if (!current.enabled && !current.deletePending) {
		current = await setICloudSyncEnabled(current, true)
	}
	cloud.stateRef.current = current
	cloud.setState(current)
	await runICloudSync(cloud, current.deletePending ? 'syncing' : 'merging')
}

/**
 * The iCloud sync: its stored state, the status Profil shows and every action
 * on it. All actions are stable for the app's lifetime.
 */
export const useICloudSync = (store: AppStore) => {
	const [iCloudState, setICloudState] = useState<ICloudSyncState | null>(null)
	const iCloudStateRef = useRef<ICloudSyncState | null>(null)
	const [iCloudStatus, setICloudStatus] = useState<ICloudSyncStatus>({
		enabled: false,
		phase: 'idle',
		lastSyncedAt: null,
		message: null,
	})
	const running = useRef(false)
	const again = useRef(false)
	const waiters = useRef<Array<() => void>>([])
	const resetting = useRef(false)
	const appFingerprint = useRef('')
	const actions = useMemo(() => {
		const cloud: CloudSync = {
			store,
			stateRef: iCloudStateRef,
			setState: setICloudState,
			setStatus: setICloudStatus,
			running,
			again,
			waiters,
			resetting,
		}
		return {
			keepICloudState: (next: ICloudSyncState) => keepICloudState(cloud, next),
			deletePendingICloudData: (stored: ICloudSyncState) => deletePendingICloudData(cloud, stored),
			runICloudSync: (phase?: SyncPhase) => runICloudSync(cloud, phase),
			waitForCloudSync: () => waitForCloudSync(cloud),
			restoreICloud: () => restoreICloud(cloud),
			toggleICloud: () => toggleICloud(cloud),
			retryICloud: () => retryICloud(cloud),
		}
	}, [store])
	return {
		iCloudState, iCloudStatus, iCloudStateRef, setICloudState, setICloudStatus,
		cloudResetting: resetting, cloudAppFingerprint: appFingerprint,
		...actions,
	}
}

export type ICloudSync = ReturnType<typeof useICloudSync>
