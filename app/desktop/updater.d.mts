/** Delay before the first background update check after launch. */
export declare const UPDATE_CHECK_DELAY_MS: number
/** Interval between regular background update checks. */
export declare const UPDATE_CHECK_INTERVAL_MS: number
/** Delay before a failed update check is retried. */
export declare const UPDATE_RETRY_DELAY_MS: number
/** Minimum age of the last check before a resume or unlock checks again. */
export declare const UPDATE_RESUME_MIN_AGE_MS: number

/** The event-emitter surface the updater subscribes to and unsubscribes from. */
export interface UpdaterEmitter {
	on (event: string, listener: (...args: unknown[]) => void): unknown
	off (event: string, listener: (...args: unknown[]) => void): unknown
}

/** The electron-updater settings and actions the desktop shell uses. */
export interface DesktopAutoUpdater extends UpdaterEmitter {
	allowPrerelease: boolean
	autoDownload: boolean
	autoInstallOnAppQuit: boolean
	disableDifferentialDownload: boolean
	disableWebInstaller: boolean
	checkForUpdates (): Promise<unknown>
	quitAndInstall (isSilent?: boolean, isForceRunAfter?: boolean): void
}

/** A browser window that may own the restart dialog and report session end. */
export interface UpdaterWindow {
	isDestroyed?: () => boolean
	on?: (event: string, listener: (...args: unknown[]) => void) => unknown
	off?: (event: string, listener: (...args: unknown[]) => void) => unknown
}

/** The restart prompt shown once an update has downloaded. */
export interface UpdaterDialogOptions {
	type: 'info'
	title: string
	message: string
	detail: string
	buttons: string[]
	defaultId: number
	cancelId: number
	noLink: boolean
}

export interface DesktopUpdaterOptions {
	autoUpdater: DesktopAutoUpdater
	app: UpdaterEmitter & { isPackaged: boolean, getVersion (): string }
	dialog: {
		showMessageBox (
			...args: [UpdaterWindow, UpdaterDialogOptions] | [UpdaterDialogOptions]
		): Promise<{ response: number }>
	}
	powerMonitor: UpdaterEmitter
	getWindow: () => UpdaterWindow | null | undefined
	timers?: Pick<typeof globalThis, 'setTimeout' | 'clearTimeout' | 'setInterval' | 'clearInterval'>
}

/**
 * Configure background checks without exposing update authority to the
 * renderer. Returns a function that stops every timer and listener; an
 * unpackaged development build gets a no-op.
 */
export declare const startDesktopUpdater: (options: DesktopUpdaterOptions) => () => void
