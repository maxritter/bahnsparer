import { ChildProcess } from 'node:child_process'
import { describe, expect, it } from 'vitest'
import { packagedLaunchArgs, stopPackagedProcess } from '../electron/packaged-launch'

describe('packaged Electron launch arguments', () => {
	it('disables Chromium SUID sandboxing only for the Linux package test', () => {
		expect(packagedLaunchArgs('linux', '/tmp/profile')).toEqual([
			'--remote-debugging-port=0',
			'--user-data-dir=/tmp/profile',
			'--no-sandbox',
		])
		expect(packagedLaunchArgs('darwin', '/tmp/profile')).not.toContain('--no-sandbox')
		expect(packagedLaunchArgs('win32', 'C:\\profile')).not.toContain('--no-sandbox')
	})

	it('waits for the packaged process to exit before cleanup continues', async () => {
		// An unspawned ChildProcess: exitCode and signalCode start null, and kill
		// reports success without touching a real process.
		const child = new ChildProcess()
		child.kill = () => true
		let stopped = false
		const stopping = stopPackagedProcess(child).then(() => {
			stopped = true
		})

		await Promise.resolve()
		expect(stopped).toBe(false)
		// exitCode is read-only in the typings; Node sets it just before 'exit'.
		Object.defineProperty(child, 'exitCode', { value: 0 })
		child.emit('exit', 0, null)
		await stopping
		expect(stopped).toBe(true)
	})
})
