import { useCallback, useRef, useState } from 'react'
import type { Tab } from './components/NavBar.js'
import type { RunReport, WatchFocus } from './components/WatchList.js'
import type { WatchPanel } from './components/WatchCard.js'
import { emptyBackgroundStatus, type BackgroundStatus } from './lib/background-settings.js'
import { requestNotificationPermission, type PermissionState } from './lib/notifications.js'

/** The app-wide screen state: the tab, its status lines and the permissions it shows. */
export const useAppUi = () => {
	// Search is the landing view: a first-time user has no watches, and the fare
	// grid is the thing worth showing immediately.
	const [tab, setTab] = useState<Tab>('search')
	const [status, setStatus] = useState('')
	const [error, setError] = useState<string | null>(null)
	const [journeyImportStatus, setJourneyImportStatus] = useState('')
	const [journeyImportError, setJourneyImportError] = useState<string | null>(null)
	const [checking, setChecking] = useState(false)
	const [permission, setPermission] = useState<PermissionState>('unsupported')
	const [background, setBackground] = useState<BackgroundStatus>(emptyBackgroundStatus)
	// Which card the Preise area should open, and on which day. Set by a tapped
	// alert and by a clone; the nonce is what makes a repeat of either one land.
	const [focus, setFocus] = useState<WatchFocus | null>(null)
	const focusNonce = useRef(0)
	const [runReport, setRunReport] = useState<RunReport | null>(null)
	const [tour, setTour] = useState(false)
	// The guide's section anchor, or null when it is closed. An empty string
	// opens it at the top, which is why this is not a boolean.
	const [guide, setGuide] = useState<string | null>(null)
	/** Opens the Preise card of one watch, on one day, with its filters open, or just open. */
	const focusWatch = useCallback((watchId: string, isoDay: string, panel?: WatchPanel) => {
		focusNonce.current++
		setFocus({ watchId, isoDay, nonce: focusNonce.current, ...(panel ? { panel } : {}) })
	}, [])
	/** Asks for notifications outright, as onboarding and Fahrten do. */
	const requestNotifications = useCallback(async (): Promise<PermissionState> => {
		const next = await requestNotificationPermission()
		setPermission(next)
		return next
	}, [])
	/** Asks for notifications when the answer is still open; resolves with the latest answer. */
	const askForNotifications = useCallback(async (current: PermissionState): Promise<PermissionState> =>
		current === 'prompt' ? requestNotifications() : current, [requestNotifications])
	const enableNotifications = useCallback(async (): Promise<boolean> =>
		await requestNotifications() === 'granted', [requestNotifications])
	/** Leaves for another tab without carrying this one's status line along. */
	const leaveTo = useCallback((next: Tab) => {
		setStatus('')
		setError(null)
		setTab(next)
	}, [])
	return {
		tab, setTab, status, setStatus, error, setError,
		journeyImportStatus, setJourneyImportStatus, journeyImportError, setJourneyImportError,
		checking, setChecking, permission, setPermission, background, setBackground,
		focus, focusWatch, runReport, setRunReport, tour, setTour, guide, setGuide,
		askForNotifications, requestNotifications, enableNotifications, leaveTo,
	}
}

export type AppUi = ReturnType<typeof useAppUi>
