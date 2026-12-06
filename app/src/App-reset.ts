import { useCallback } from 'react'
import { clearReviewState } from './lib/app-review.js'
import { clearArrivalReminderPreferences } from './lib/arrival-reminder.js'
import { emptyICloudSyncState, saveICloudSyncState, type ICloudSyncState } from './lib/icloud-sync-service.js'
import { clearJourneyRunReferences } from './lib/journey-run-reference.js'
import { optionsFromSettings } from './lib/settings.js'
import { emptyAppState, saveAppState, saveJourneys, saveWatchConfigs } from './lib/storage.js'
import type { AppStore } from './App-core.js'
import type { DbAccountImport } from './App-db-account.js'
import type { ICloudSync } from './App-icloud.js'
import { platform } from './App-platform.js'
import type { SearchState } from './App-search-state.js'
import { hasICloudFootprint } from './App-status.js'

interface ResetContext {
	store: AppStore
	cloud: ICloudSync
	db: DbAccountImport
	search: SearchState
	setStatus: (status: string) => void
	resetCampaign: () => void
}

/** Marks the iCloud copy for deletion first, so a crash mid-reset still deletes it later. */
const markICloudDeletion = async (cloud: ICloudSync, stored: ICloudSyncState | null): Promise<ICloudSyncState | null> => {
	if (platform !== 'ios' || stored === null || !hasICloudFootprint(stored)) {
		return null
	}
	const cloudDeletionIntent = { ...stored, deletePending: true }
	cloud.iCloudStateRef.current = cloudDeletionIntent
	cloud.setICloudState(cloudDeletionIntent)
	try {
		await saveICloudSyncState(cloudDeletionIntent)
	} catch (error) {
		console.warn('[icloud] could not persist pending deletion', error)
	}
	return cloudDeletionIntent
}

/** Empties every in-memory collection and reseeds the search from the default settings. */
const clearMemory = ({ store, search, db, resetCampaign }: ResetContext) => {
	const cleared = emptyAppState()
	store.stateRef.current = cleared
	store.watchesRef.current = []
	store.journeysRef.current = []
	store.setState(cleared)
	store.setWatches([])
	store.setJourneys([])
	search.setOptions(optionsFromSettings(cleared.settings))
	search.setFilters({ ...cleared.settings.defaults.filters })
	search.setSort(cleared.settings.defaults.sort)
	db.signOut()
	resetCampaign()
	return cleared
}

const clearStorage = async (context: ResetContext, cleared: ReturnType<typeof emptyAppState>): Promise<void> => {
	const localCleanup = await Promise.allSettled([
		saveAppState(cleared, true),
		saveWatchConfigs([]),
		saveJourneys([]),
		clearReviewState(),
		Promise.resolve().then(() => clearJourneyRunReferences()),
		Promise.resolve().then(() => clearArrivalReminderPreferences()),
		context.db.dbAccount?.logout(),
	])
	const localCleanupFailed = localCleanup.some(result => result.status === 'rejected')
	context.setStatus(localCleanupFailed
		? 'Einige lokale Daten konnten nicht gel\u00f6scht werden. Versuche es erneut.'
		: 'Daten auf diesem Ger\u00e4t gel\u00f6scht.')
}

const clearEverything = async (context: ResetContext): Promise<void> => {
	const { cloud, db } = context
	await Promise.all([cloud.waitForCloudSync(), db.waitForDbOperations()])
	const stored = cloud.iCloudStateRef.current
	const cloudDeletionIntent = await markICloudDeletion(cloud, stored)
	const cleared = clearMemory(context)
	await clearStorage(context, cleared)
	if (cloudDeletionIntent) {
		await cloud.deletePendingICloudData(cloudDeletionIntent)
	} else if (stored) {
		await cloud.keepICloudState(emptyICloudSyncState(stored.deviceId))
	}
	cloud.cloudAppFingerprint.current = JSON.stringify({ settings: cleared.settings, routes: [] })
}

const resetAllData = async (context: ResetContext): Promise<void> => {
	const { cloud } = context
	if (cloud.cloudResetting.current) {
		return
	}
	cloud.cloudResetting.current = true
	context.db.abandonDbOperations()
	try {
		await clearEverything(context)
	} catch (error) {
		console.warn('[data] could not finish deleting all data', error)
		cloud.setICloudStatus(current => ({
			...current,
			phase: platform === 'ios' ? 'error' : current.phase,
			message: platform === 'ios'
				? 'Auf diesem Ger\u00e4t gel\u00f6scht. Die L\u00f6schung in iCloud wird sp\u00e4ter erneut versucht.'
				: current.message,
		}))
	} finally {
		cloud.cloudResetting.current = false
	}
}

/** Profil's "delete all data": this device first, then the iCloud copy. */
export const useResetAllData = (context: ResetContext) => {
	const { db, cloud } = context
	return useCallback(
		() => resetAllData(context),
		[db.dbAccount, cloud.deletePendingICloudData, cloud.keepICloudState, cloud.waitForCloudSync, db.waitForDbOperations],
	)
}
