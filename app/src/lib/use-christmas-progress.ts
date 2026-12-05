import { useEffect, useState } from 'react'
import { CHRISTMAS_PROGRESS_INTERVAL, fetchChristmasProgress, readChristmasProgress, type ChristmasProgress } from './christmas-progress.js'

export const useChristmasProgress = (enabled: boolean): ChristmasProgress | null => {
	const [progress, setProgress] = useState(readChristmasProgress)
	useEffect(() => {
		if (!enabled) return
		let request: AbortController | null = null
		let lastAttempt = readChristmasProgress()?.checkedAt ?? 0
		const refresh = async (): Promise<void> => {
			if (document.hidden || request || Date.now() - lastAttempt < CHRISTMAS_PROGRESS_INTERVAL) return
			lastAttempt = Date.now()
			const controller = new AbortController()
			request = controller
			const timeout = window.setTimeout(() => controller.abort(), 8_000)
			try {
				const next = await fetchChristmasProgress(controller.signal)
				if (!controller.signal.aborted) setProgress(next)
			} catch {
				// Keep the last valid public total when the connection fails.
			} finally {
				window.clearTimeout(timeout)
				if (request === controller) request = null
			}
		}
		const resume = (): void => { void refresh() }
		resume()
		const timer = window.setInterval(resume, CHRISTMAS_PROGRESS_INTERVAL)
		document.addEventListener('visibilitychange', resume)
		return () => {
			window.clearInterval(timer)
			document.removeEventListener('visibilitychange', resume)
			request?.abort()
		}
	}, [enabled])
	return progress
}
