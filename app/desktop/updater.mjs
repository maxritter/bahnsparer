export const UPDATE_CHECK_DELAY_MS = 15_000
export const UPDATE_CHECK_INTERVAL_MS = 6 * 60 * 60 * 1000
export const UPDATE_RETRY_DELAY_MS = 15 * 60 * 1000
export const UPDATE_RESUME_MIN_AGE_MS = 5 * 60 * 1000
const SESSION_END_EVENT = 'session-end'

const updaterDialog = version => ({
	type: 'info',
	title: 'Update bereit',
	message: `Bahnsparer ${version} ist bereit.`,
	detail: 'Das Update wurde im Hintergrund geladen. Du kannst jetzt neu starten oder bis zum n\u00e4chsten Beenden weiterarbeiten.',
	buttons: ['Jetzt neu starten', 'Sp\u00e4ter'],
	defaultId: 0,
	cancelId: 1,
	noLink: true,
})

/** Configure background checks without exposing update authority to the renderer. */
export const startDesktopUpdater = ({
	autoUpdater,
	app,
	dialog,
	powerMonitor,
	getWindow,
	timers = globalThis,
}) => {
	if (!app.isPackaged) {
		return () => {}
	}

	autoUpdater.allowPrerelease = false
	autoUpdater.autoDownload = true
	autoUpdater.autoInstallOnAppQuit = true
	// All three desktop targets carry differential metadata. Never let a future
	// updater default silently turn an incremental update into a full download.
	autoUpdater.disableDifferentialDownload = false
	// Bahnsparer publishes signed full NSIS installers, not unsigned web payloads.
	autoUpdater.disableWebInstaller = true

	let checking = false
	let stopped = false
	let promptOpen = false
	let retryTimer = null
	let lastCheckStartedAt = Number.NEGATIVE_INFINITY
	const check = async (minimumAge = 0) => {
		const startedAt = Date.now()
		if (stopped || checking || startedAt - lastCheckStartedAt < minimumAge) {
			return
		}
		lastCheckStartedAt = startedAt
		checking = true
		try {
			await autoUpdater.checkForUpdates()
			if (retryTimer !== null) {
				timers.clearTimeout(retryTimer)
				retryTimer = null
			}
		} catch (error) {
			console.warn('[desktop] update check failed', error)
			if (!stopped && retryTimer === null) {
				retryTimer = timers.setTimeout(() => {
					retryTimer = null
					void check()
				}, UPDATE_RETRY_DELAY_MS)
			}
		} finally {
			checking = false
		}
	}
	const showDownloaded = async info => {
		if (promptOpen) {
			return
		}
		promptOpen = true
		try {
			const options = updaterDialog(info?.version ?? app.getVersion())
			const owner = getWindow()
			const result = owner && (typeof owner.isDestroyed !== 'function' || !owner.isDestroyed())
				? await dialog.showMessageBox(owner, options)
				: await dialog.showMessageBox(options)
			if (result.response === 0) {
				autoUpdater.quitAndInstall(true, true)
			}
		} catch (error) {
			console.warn('[desktop] could not present downloaded update', error)
		} finally {
			promptOpen = false
		}
	}
	const logError = error => console.warn('[desktop] updater failed', error)

	// electron-updater 6 installs on an ordinary quit. Disable that path while
	// the operating system is ending the session, because Windows or Linux can
	// terminate the detached installer halfway through its work.
	const guardSessionEnd = () => {
		autoUpdater.autoInstallOnAppQuit = false
	}
	const checkAfterResume = () => {
		void check(UPDATE_RESUME_MIN_AGE_MS)
	}
	const attachWindowGuard = (_event, window) => window?.on?.(SESSION_END_EVENT, guardSessionEnd)
	const firstWindow = getWindow()
	firstWindow?.on?.(SESSION_END_EVENT, guardSessionEnd)
	app.on('browser-window-created', attachWindowGuard)
	powerMonitor.on('shutdown', guardSessionEnd)
	powerMonitor.on('resume', checkAfterResume)
	powerMonitor.on('unlock-screen', checkAfterResume)
	autoUpdater.on('update-downloaded', showDownloaded)
	autoUpdater.on('error', logError)

	const initial = timers.setTimeout(() => { void check() }, UPDATE_CHECK_DELAY_MS)
	const interval = timers.setInterval(() => { void check() }, UPDATE_CHECK_INTERVAL_MS)

	return () => {
		stopped = true
		timers.clearTimeout(initial)
		timers.clearInterval(interval)
		if (retryTimer !== null) {
			timers.clearTimeout(retryTimer)
		}
		autoUpdater.off('update-downloaded', showDownloaded)
		autoUpdater.off('error', logError)
		app.off('browser-window-created', attachWindowGuard)
		powerMonitor.off('shutdown', guardSessionEnd)
		powerMonitor.off('resume', checkAfterResume)
		powerMonitor.off('unlock-screen', checkAfterResume)
		firstWindow?.off?.(SESSION_END_EVENT, guardSessionEnd)
	}
}
