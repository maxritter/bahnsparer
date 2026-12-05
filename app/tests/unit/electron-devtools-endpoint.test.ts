import { describe, expect, it } from 'vitest'

import {
	isRetryableDevToolsEndpointError,
	PACKAGED_DEVTOOLS_TIMEOUT_MS,
} from '../electron/devtools-endpoint'

const fileError = (code: string) => Object.assign(new Error(code), { code })

describe('Electron DevTools endpoint', () => {
	it('gives packaged apps a bounded hosted-runner startup window', () => {
		expect(PACKAGED_DEVTOOLS_TIMEOUT_MS).toBe(20_000)
	})

	it('retries temporary Windows locks and a not-yet-created file', () => {
		expect(isRetryableDevToolsEndpointError(fileError('EBUSY'))).toBe(true)
		expect(isRetryableDevToolsEndpointError(fileError('ENOENT'))).toBe(true)
	})

	it('does not hide unrelated read failures', () => {
		expect(isRetryableDevToolsEndpointError(fileError('EACCES'))).toBe(false)
		expect(isRetryableDevToolsEndpointError(new Error('unknown'))).toBe(false)
	})
})
