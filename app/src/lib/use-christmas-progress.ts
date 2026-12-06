import { useEffect, useState } from 'react'
import { CHRISTMAS_PROGRESS_INTERVAL, fetchChristmasProgress, readChristmasProgress, type ChristmasProgress } from './christmas-progress.js'

const CHRISTMAS_PROGRESS_TIMEOUT = 8000

interface ProgressPoller {
	refresh: () => Promise<void>
	abort: () => void
}

const fetchWithTimeout = async (controller: AbortController, onProgress: (progress: ChristmasProgress) => void): Promise<void> => {
	const timeout = globalThis.setTimeout(() => controller.abort(), CHRISTMAS_PROGRESS_TIMEOUT)
	try {
		const next = await fetchChristmasProgress(controller.signal)
		if (!controller.signal.aborted) {
			onProgress(next)
		}
	} catch {
		// Keep the last valid public total when the connection fails.
	} finally {
		globalThis.clearTimeout(timeout)
	}
}

const createProgressPoller = (onProgress: (progress: ChristmasProgress) => void): ProgressPoller => {
	let request: AbortController | null = null
	let lastAttempt = readChristmasProgress()?.checkedAt ?? 0
	const isDue = (): boolean =>
		!document.hidden && !request && Date.now() - lastAttempt >= CHRISTMAS_PROGRESS_INTERVAL
	const refresh = async (): Promise<void> => {
		if (!isDue()) {
			return
		}
		lastAttempt = Date.now()
		const controller = new AbortController()
		request = controller
		try {
			await fetchWithTimeout(controller, onProgress)
		} finally {
			if (request === controller) {
				request = null
			}
		}
	}
	return {
		refresh,
		abort: () => {
			request?.abort()
		},
	}
}

export const useChristmasProgress = (enabled: boolean): ChristmasProgress | null => {
	const [progress, setProgress] = useState(readChristmasProgress)
	useEffect(() => {
		if (!enabled) {
			return
		}
		const poller = createProgressPoller(setProgress)
		const resume = (): void => {
			void poller.refresh()
		}
		resume()
		const timer = globalThis.setInterval(resume, CHRISTMAS_PROGRESS_INTERVAL)
		document.addEventListener('visibilitychange', resume)
		return () => {
			globalThis.clearInterval(timer)
			document.removeEventListener('visibilitychange', resume)
			poller.abort()
		}
	}, [enabled])
	return progress
}
