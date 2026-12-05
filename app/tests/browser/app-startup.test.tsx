import { cleanup, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, expect, it, vi } from 'vitest'
import { App } from '../../src/App.js'
import { APP_STATE_KEY, emptyAppState, JOURNEYS_KEY, WATCHES_KEY } from '../../src/lib/storage.js'

const startup = vi.hoisted(() => ({
	stateRead: null as Promise<unknown> | null,
	runnerRead: null as Promise<null> | null,
	runnerStarted: false,
	saved: false,
}))
vi.mock('../../src/lib/storage.js', async importOriginal => {
	const actual = await importOriginal<typeof import('../../src/lib/storage.js')>()
	return {
		...actual,
		loadAppState: () => startup.stateRead ?? actual.loadAppState(),
		loadWatchesFromRunner: () => {
			startup.runnerStarted = true
			return startup.runnerRead ?? actual.loadWatchesFromRunner()
		},
		saveAppState: async (state: Parameters<typeof actual.saveAppState>[0]) => {
			startup.saved = true
			return actual.saveAppState(state)
		},
	}
})

afterEach(() => {
	cleanup()
	startup.stateRead = null
	startup.runnerRead = null
	startup.runnerStarted = false
	startup.saved = false
	localStorage.clear()
})

it.each(['state', 'runner'] as const)('keeps an early fixed-day choice while %s startup data arrives', async phase => {
	const saved = { ...emptyAppState(), onboardedAt: 0 }
	localStorage.setItem(APP_STATE_KEY, JSON.stringify(saved))
	localStorage.setItem(WATCHES_KEY, '[]')
	localStorage.setItem(JOURNEYS_KEY, '[]')
	let release = () => {}
	if (phase === 'state') {
		startup.stateRead = new Promise(resolve => { release = () => resolve(saved) })
	} else {
		startup.runnerRead = new Promise(resolve => { release = () => resolve(null) })
	}
	render(<App />)
	if (phase === 'runner') await waitFor(() => expect(startup.runnerStarted).toBe(true))
	const fixed = screen.getByRole('button', { name: 'Fester Tag', exact: true })
	await userEvent.click(fixed)
	expect(fixed.getAttribute('aria-pressed')).toBe('true')
	release()
	await waitFor(() => expect(startup.saved).toBe(true), { timeout: 5000 })
	expect(fixed.getAttribute('aria-pressed')).toBe('true')
	expect(screen.getByRole('button', { name: /^Reisetag ausw/ })).toBeTruthy()
})
