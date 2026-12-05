import { EventEmitter } from 'node:events'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
	startDesktopUpdater,
	UPDATE_CHECK_DELAY_MS,
	UPDATE_CHECK_INTERVAL_MS,
	UPDATE_RESUME_MIN_AGE_MS,
	UPDATE_RETRY_DELAY_MS,
} from '../../desktop/updater.mjs'

class FakeUpdater extends EventEmitter {
	allowPrerelease = true
	autoDownload = false
	autoInstallOnAppQuit = false
	disableDifferentialDownload = true
	disableWebInstaller = false
	checkForUpdates = vi.fn(async () => undefined)
	quitAndInstall = vi.fn()
}

const fixture = (response = 1, isPackaged = true) => {
	const updater = new FakeUpdater()
	const app = Object.assign(new EventEmitter(), { isPackaged, getVersion: () => '1.8.0' })
	const powerMonitor = new EventEmitter()
	const window = Object.assign(new EventEmitter(), { isDestroyed: () => false })
	const dialog = { showMessageBox: vi.fn(async () => ({ response })) }
	const stop = startDesktopUpdater({
		autoUpdater: updater,
		app,
		dialog,
		powerMonitor,
		getWindow: () => window,
	})
	return { updater, app, powerMonitor, window, dialog, stop }
}

afterEach(() => {
	vi.useRealTimers()
})

describe('desktop updater', () => {
	it('does nothing in an unpackaged development build', () => {
		const { updater } = fixture(1, false)
		expect(updater.listenerCount('update-downloaded')).toBe(0)
		expect(updater.checkForUpdates).not.toHaveBeenCalled()
	})

	it('checks quietly after launch and keeps differential auto-download enabled', async () => {
		vi.useFakeTimers()
		const { updater, stop } = fixture()
		expect(updater.allowPrerelease).toBe(false)
		expect(updater.autoDownload).toBe(true)
		expect(updater.autoInstallOnAppQuit).toBe(true)
		expect(updater.disableDifferentialDownload).toBe(false)
		expect(updater.disableWebInstaller).toBe(true)
		await vi.advanceTimersByTimeAsync(UPDATE_CHECK_DELAY_MS)
		expect(updater.checkForUpdates).toHaveBeenCalledTimes(1)
		stop()
	})

	it('offers a restart after the update has downloaded', async () => {
		vi.useFakeTimers()
		const { updater, dialog, stop } = fixture(0)
		updater.emit('update-downloaded', { version: '1.9.0' })
		await vi.runAllTicks()
		expect(dialog.showMessageBox).toHaveBeenCalledWith(
			expect.anything(),
			expect.objectContaining({ message: 'Bahnsparer 1.9.0 ist bereit.' }),
		)
		expect(updater.quitAndInstall).toHaveBeenCalledWith(true, true)
		stop()
	})

	it('keeps working when the update is left for later', async () => {
		vi.useFakeTimers()
		const { updater, stop } = fixture(1)
		updater.emit('update-downloaded', { version: '1.9.0' })
		await vi.runAllTicks()
		expect(updater.quitAndInstall).not.toHaveBeenCalled()
		expect(updater.autoInstallOnAppQuit).toBe(true)
		stop()
	})

	it('does not start an installer during operating-system shutdown', () => {
		vi.useFakeTimers()
		const { updater, powerMonitor, stop } = fixture()
		powerMonitor.emit('shutdown')
		expect(updater.autoInstallOnAppQuit).toBe(false)
		stop()
	})

	it('stays silent during an outage and retries after fifteen minutes', async () => {
		vi.useFakeTimers()
		const warning = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
		const { updater, dialog, stop } = fixture()
		updater.checkForUpdates
			.mockRejectedValueOnce(new Error('release host unavailable'))
			.mockResolvedValueOnce(undefined)
		await vi.advanceTimersByTimeAsync(UPDATE_CHECK_DELAY_MS)
		expect(updater.checkForUpdates).toHaveBeenCalledTimes(1)
		expect(dialog.showMessageBox).not.toHaveBeenCalled()
		expect(updater.quitAndInstall).not.toHaveBeenCalled()
		await vi.advanceTimersByTimeAsync(UPDATE_RETRY_DELAY_MS - 1)
		expect(updater.checkForUpdates).toHaveBeenCalledTimes(1)
		await vi.advanceTimersByTimeAsync(1)
		expect(updater.checkForUpdates).toHaveBeenCalledTimes(2)
		warning.mockRestore()
		stop()
	})

	it('checks after resume or unlock without repeating a recent check', async () => {
		vi.useFakeTimers()
		const { updater, powerMonitor, stop } = fixture()
		await vi.advanceTimersByTimeAsync(UPDATE_CHECK_DELAY_MS)
		expect(updater.checkForUpdates).toHaveBeenCalledTimes(1)

		powerMonitor.emit('resume')
		await vi.runAllTicks()
		expect(updater.checkForUpdates).toHaveBeenCalledTimes(1)

		await vi.advanceTimersByTimeAsync(UPDATE_RESUME_MIN_AGE_MS)
		powerMonitor.emit('unlock-screen')
		await vi.runAllTicks()
		expect(updater.checkForUpdates).toHaveBeenCalledTimes(2)
		stop()
	})

	it('removes retry and power listeners when the app quits', async () => {
		vi.useFakeTimers()
		const { updater, powerMonitor, stop } = fixture()
		updater.checkForUpdates.mockRejectedValue(new Error('offline'))
		await vi.advanceTimersByTimeAsync(UPDATE_CHECK_DELAY_MS)
		stop()
		powerMonitor.emit('resume')
		powerMonitor.emit('unlock-screen')
		await vi.advanceTimersByTimeAsync(UPDATE_RETRY_DELAY_MS + UPDATE_CHECK_INTERVAL_MS)
		expect(updater.checkForUpdates).toHaveBeenCalledTimes(1)
	})

	it('does not quit when the operating-system dialog cannot be shown', async () => {
		vi.useFakeTimers()
		const warning = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
		const { updater, dialog, stop } = fixture(0)
		dialog.showMessageBox.mockRejectedValueOnce(new Error('window closed'))
		updater.emit('update-downloaded', { version: '1.9.0' })
		await vi.runAllTicks()
		expect(updater.quitAndInstall).not.toHaveBeenCalled()
		warning.mockRestore()
		stop()
	})

	it('contains updater errors instead of surfacing them to the app window', () => {
		vi.useFakeTimers()
		const warning = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
		const { updater, dialog, stop } = fixture()
		expect(() => updater.emit('error', new Error('bad metadata'))).not.toThrow()
		expect(dialog.showMessageBox).not.toHaveBeenCalled()
		warning.mockRestore()
		stop()
	})
})
