import { useCallback } from 'react'
import { createDbApi } from './lib/db-api.js'
import { showAlerts } from './lib/notifications.js'
import { triggerBackgroundCheck } from './lib/storage.js'
import { foregroundPool } from './lib/throttle.js'
import type { Watch } from './lib/types.js'
import { userErrorMessage } from './lib/user-error.js'
import { checkWatches } from './lib/watch-check.js'
import {
	backgroundCheckOutcome, backgroundTestReport, foregroundCheckOutcome, type CheckOutcome,
} from './App-checks.js'
import type { AppStore } from './App-core.js'
import { native, onBlocked, onVendoBlocked, transport } from './App-platform.js'
import type { AppUi } from './App-ui.js'

const checkInBackground = async (reloadFromRunner: () => Promise<void>): Promise<CheckOutcome> => {
	const summary = await triggerBackgroundCheck()
	await reloadFromRunner()
	return backgroundCheckOutcome(summary)
}

const checkInForeground = async (store: AppStore, watches: Watch[]): Promise<CheckOutcome> => {
	const api = createDbApi({ transport, retries: 0, onBlocked, onVendoBlocked })
	const result = await checkWatches(api, watches, { pool: foregroundPool() })
	await showAlerts(result.alerts, store.stateRef.current.settings.language)
	store.watchesRef.current = result.watches
	store.setWatches(result.watches)
	return foregroundCheckOutcome(result.failedDays, result.checkedDays, result.alerts.length)
}

/** Clears the previous answer before a check starts. */
const startCheck = (ui: AppUi): void => {
	ui.setChecking(true)
	ui.setError(null)
	ui.setStatus('')
	ui.setRunReport(null)
}

/**
 * The test button: ask, run, and say what happened.
 *
 * It used to dispatch and answer "gestartet", which is not a result - the run
 * takes place in another JS engine and writes to a store the WebView cannot
 * read, so nothing on screen changed and nothing said whether it worked.
 */
const runBackgroundTest = async (ui: AppUi, reloadFromRunner: () => Promise<void>): Promise<void> => {
	startCheck(ui)
	try {
		// Android 13+ needs the runtime permission, or the runner's notification
		// is dropped silently - and silently is exactly how this used to fail.
		const granted = await ui.askForNotifications(ui.permission)
		if (granted === 'denied') {
			ui.setRunReport({
				kind: 'warn',
				text: 'Benachrichtigungen blockiert; Preispr\u00fcfung l\u00e4uft weiter.',
			})
		}

		const summary = await triggerBackgroundCheck()
		await reloadFromRunner()

		if (granted !== 'denied') {
			ui.setRunReport(backgroundTestReport(summary))
		}
	} catch (error_) {
		ui.setError(userErrorMessage(error_))
	} finally {
		ui.setChecking(false)
	}
}

const checkNow = async (ui: AppUi, store: AppStore, watches: Watch[], reloadFromRunner: () => Promise<void>) => {
	if (watches.length === 0) {
		return
	}
	startCheck(ui)
	try {
		const outcome = native ? await checkInBackground(reloadFromRunner) : await checkInForeground(store, watches)
		if (outcome.kind === 'error') {
			ui.setError(outcome.text)
		} else {
			ui.setStatus(outcome.text)
		}
	} catch (error_) {
		ui.setError(userErrorMessage(error_))
	} finally {
		ui.setChecking(false)
	}
}

/** The two ways to run the price check now: the native test run and Jetzt pr\u00fcfen. */
export const useWatchChecks = (ui: AppUi, store: AppStore, watches: Watch[], reloadFromRunner: () => Promise<void>) => {
	const { permission } = ui
	return {
		runBackgroundTest: useCallback(() => runBackgroundTest(ui, reloadFromRunner), [permission, reloadFromRunner]),
		checkNow: useCallback(() => checkNow(ui, store, watches, reloadFromRunner), [store, watches, reloadFromRunner]),
	}
}
