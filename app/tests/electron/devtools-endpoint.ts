const RETRYABLE_READ_ERRORS = new Set(['EBUSY', 'ENOENT'])

// Packaged AppImages can need more than 10 seconds to expose Chromium's port
// on a busy hosted runner. This remains bounded and costs nothing on fast starts.
export const PACKAGED_DEVTOOLS_TIMEOUT_MS = 20_000

/** Return whether reading Electron's DevTools endpoint should be retried. */
export const isRetryableDevToolsEndpointError = (error: unknown): boolean =>
	error instanceof Error &&
	'code' in error &&
	RETRYABLE_READ_ERRORS.has(String(error.code))
