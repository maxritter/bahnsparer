import { describe, expect, it, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { Onboarding } from '../../src/components/Onboarding.js'
import { MAX_RANGE_DAYS } from '../../src/lib/calendar.js'
import type { BackgroundStatus } from '../../src/lib/background-settings.js'

/** Steps to the final panel, however many the tour has. */
const toLastPanel = async (user: ReturnType<typeof userEvent.setup>): Promise<void> => {
	for (;;) {
		const next = screen.queryByRole('button', { name: 'Weiter' })
		if (!next) return
		await user.click(next)
	}
}

/** Steps forward until the named panel is on screen, however many precede it. */
const toPanel = async (user: ReturnType<typeof userEvent.setup>, title: RegExp): Promise<void> => {
	for (;;) {
		if (title.test(screen.getByRole('heading', { level: 2 }).textContent ?? '')) return
		await user.click(screen.getByRole('button', { name: 'Weiter' }))
	}
}

const renderTour = (over: Partial<Parameters<typeof Onboarding>[0]> = {}) => {
	const onDone = vi.fn()
	const onRequestPermission = vi.fn(async () => 'granted' as const)
	const onOpenSettings = vi.fn(async () => true)
	render(
		<Onboarding
			background={{ platform: 'ios', state: 'available', powerSaveMode: false }}
			permission="granted"
			onRequestPermission={onRequestPermission}
			onOpenSettings={onOpenSettings}
			onDone={onDone}
			{...over}
		/>,
	)
	return { onDone, onRequestPermission, onOpenSettings }
}

const background = (over: Partial<BackgroundStatus>): BackgroundStatus => ({
	platform: 'android', state: 'available', powerSaveMode: false, ...over,
}) as BackgroundStatus

describe('the introduction', () => {
	it('walks every step and finishes', async () => {
		const user = userEvent.setup()
		const { onDone } = renderTour()

		// The first panel states the whole product promise, not only the calendar.
		expect(screen.getByRole('heading', { level: 2 }).textContent).toContain('Zeit und Geld sparen')
		await toLastPanel(user)

		// The last panel offers to finish rather than to continue, or somebody
		// taps "Weiter" into a dead end and the tour never records itself as seen.
		expect(screen.queryByRole('button', { name: 'Weiter' })).toBeNull()
		expect(onDone).not.toHaveBeenCalled()
		await user.click(screen.getByRole('button', { name: /Los geht/ }))
		expect(onDone).toHaveBeenCalledTimes(1)
	})

	it('gives the one-person page its own panel, with the feedback address one tap away', async () => {
		const user = userEvent.setup()
		renderTour()
		await toPanel(user, /Von Max Ritter entwickelt/)
		expect(screen.getByText(/Dein Feedback erreicht mich direkt/)).toBeTruthy()
		const mail = screen.getByRole('link', { name: 'mail@maxritter.net' })
		expect(mail.getAttribute('href')).toContain('mailto:mail@maxritter.net')
		// Who built this and how the system is set up are two different pages:
		// the person page carries no setup rows and continues with "Weiter".
		expect(document.querySelector('.background-setup')).toBeNull()
		expect(screen.getByRole('button', { name: 'Weiter' })).toBeTruthy()
	})

	it('ends on the notification page, separate from the person page', async () => {
		const user = userEvent.setup()
		renderTour({ permission: 'prompt' })
		await toLastPanel(user)
		expect(screen.getByRole('heading', { level: 2 }).textContent).toContain('Mitteilungen einrichten')
		expect(screen.queryByRole('link', { name: 'mail@maxritter.net' })).toBeNull()
		expect(document.querySelector('.background-setup')).not.toBeNull()
	})

	it('skips the notification page where the platform cannot honour it', async () => {
		// A desktop browser has neither the permission nor a background scheduler.
		// A page asking to set up notifications there is a promise the platform
		// cannot keep, so the tour ends on the person page instead.
		const user = userEvent.setup()
		renderTour({
			background: { platform: 'unsupported', state: 'unsupported', powerSaveMode: false },
			permission: 'unsupported',
		})
		await toLastPanel(user)
		expect(screen.getByRole('heading', { level: 2 }).textContent).toContain('Von Max Ritter entwickelt')
		expect(screen.queryByText('Mitteilungen einrichten')).toBeNull()
		expect(screen.getByRole('button', { name: /Los geht/ })).toBeTruthy()
	})

	it('draws exactly the days the calendar panel promises', async () => {
		const user = userEvent.setup()
		renderTour()
		await toPanel(user, /Tage vergleichen/)
		expect(screen.getByRole('heading', { level: 2 }).textContent)
			.toContain(`${MAX_RANGE_DAYS} Tage`)
		expect(document.querySelectorAll('.onb-cell')).toHaveLength(MAX_RANGE_DAYS)
	})

	it('can be skipped from the first panel', async () => {
		const user = userEvent.setup()
		const { onDone } = renderTour()
		await user.click(screen.getByRole('button', { name: /berspringen/ }))
		expect(onDone).toHaveBeenCalledTimes(1)
	})

	it('closes on Escape, so it is not a trap for a keyboard or switch user', async () => {
		const user = userEvent.setup()
		const { onDone } = renderTour()
		await user.keyboard('{Escape}')
		expect(onDone).toHaveBeenCalledTimes(1)
	})

	it('offers the notification permission only on the last panel, and only when unasked', async () => {
		const user = userEvent.setup()
		renderTour({ permission: 'prompt' })
		expect(screen.queryByRole('button', { name: /Mitteilungen erlauben/ })).toBeNull()
		await toLastPanel(user)
		expect(screen.getByRole('button', { name: /Mitteilungen erlauben/ })).toBeTruthy()
	})

	it('keeps one setup action and one fail-open exit on the last panel', async () => {
		const user = userEvent.setup()
		renderTour({ permission: 'prompt' })
		await toLastPanel(user)
		expect(screen.getAllByRole('button').map(button => button.textContent)).toEqual([
			'Sp\u00e4ter',
			'Mitteilungen erlauben',
		])
	})

	it('does not ask again once permission is granted', async () => {
		const user = userEvent.setup()
		renderTour({ permission: 'granted' })
		await toLastPanel(user)
		expect(screen.queryByRole('button', { name: /Mitteilungen erlauben/ })).toBeNull()
	})

	it('shows the Android battery choice without adding another action', async () => {
		const user = userEvent.setup()
		const { unmount } = render(
			<Onboarding
				background={background({})}
				permission="granted"
				onRequestPermission={vi.fn(async () => 'granted' as const)}
				onOpenSettings={vi.fn(async () => true)}
				onDone={vi.fn()}
			/>,
		)
		await toLastPanel(user)
		expect(screen.getByText(/Akku/)).toBeTruthy()
		expect(screen.getByText(/Uneingeschr\u00e4nkt/)).toBeTruthy()
		expect(screen.getByText('Nicht gesperrt')).toBeTruthy()
		expect(screen.getAllByRole('button')).toHaveLength(2)
		unmount()
	})

	it('explains iOS background refresh and Low Power Mode', async () => {
		const user = userEvent.setup()
		renderTour({
			background: background({ platform: 'ios', state: 'available', powerSaveMode: true }),
		})
		await toLastPanel(user)
		expect(screen.getByText('Aktiv')).toBeTruthy()
		expect(screen.getByText(/Stromsparmodus/)).toBeTruthy()
		expect(screen.queryByText(/App-Umschalter/)).toBeNull()
	})

	it.each([
		['android', 'restricted', 'Eingeschr\u00e4nkt'],
		['ios', 'denied', 'Ausgeschaltet'],
		['ios', 'restricted', 'Nicht \u00e4nderbar'],
	] as const)('names a blocked %s background state', async (platform, state, label) => {
		const user = userEvent.setup()
		renderTour({ background: background({ platform, state }) })
		await toLastPanel(user)
		expect(screen.getByText(label)).toBeTruthy()
	})

	it('sends denied notification permission to system settings', async () => {
		const user = userEvent.setup()
		const { onOpenSettings } = renderTour({ permission: 'denied' })
		await toLastPanel(user)
		expect(screen.getByText('Blockiert')).toBeTruthy()
		expect(screen.queryByRole('button', { name: 'Mitteilungen erlauben' })).toBeNull()
		await user.click(screen.getByRole('button', { name: 'Systemeinstellungen \u00f6ffnen' }))
		expect(onOpenSettings).toHaveBeenCalledOnce()
	})

	it('reports when the system settings cannot be opened', async () => {
		const user = userEvent.setup()
		const { onDone } = renderTour({
			permission: 'denied',
			onOpenSettings: vi.fn(async () => false),
		})
		await toLastPanel(user)
		await user.click(screen.getByRole('button', { name: 'Systemeinstellungen \u00f6ffnen' }))
		expect(screen.getByRole('alert').textContent).toContain('nicht funktioniert')
		expect(screen.getByRole('alert').textContent).toContain('trotzdem nutzen')
		await user.click(screen.getByRole('button', { name: /Los geht/ }))
		expect(onDone).toHaveBeenCalledOnce()
	})

	it('never lets a failed permission request trap the traveller', async () => {
		const user = userEvent.setup()
		const { onDone } = renderTour({
			permission: 'prompt',
			onRequestPermission: vi.fn(async () => { throw new Error('native bridge unavailable') }),
		})
		await toLastPanel(user)
		await user.click(screen.getByRole('button', { name: 'Mitteilungen erlauben' }))
		expect(screen.getByRole('alert').textContent).toContain('trotzdem nutzen')
		await user.click(screen.getByRole('button', { name: /Los geht/ }))
		expect(onDone).toHaveBeenCalledOnce()
	})

	it('can be skipped from the setup panel even while setup is still open', async () => {
		const user = userEvent.setup()
		const { onDone } = renderTour({ permission: 'prompt' })
		await toLastPanel(user)
		await user.click(screen.getByRole('button', { name: 'Sp\u00e4ter' }))
		expect(onDone).toHaveBeenCalledOnce()
	})

	it('teaches the round trip as its own panel, with both fares and the sum', async () => {
		// The round trip is the reason a traveller books two tickets here rather
		// than two searches on bahn.de, and it is invisible on the first screen.
		const user = userEvent.setup()
		renderTour()
		await user.click(screen.getByRole('button', { name: 'Weiter' }))
		await user.click(screen.getByRole('button', { name: 'Weiter' }))
		expect(screen.getByRole('heading', { level: 2 }).textContent).toContain('Hin- und Rückfahrt')
		expect(screen.getByText(/69,98/)).toBeTruthy()
	})

	it('goes from planning to the price alert without a feature catalogue', async () => {
		// The handbook holds secondary functions. A feature catalogue in the tour
		// made the one required setup step harder to reach.
		const user = userEvent.setup()
		renderTour()
		for (let step = 0; step < 4; step++) {
			await user.click(screen.getByRole('button', { name: 'Weiter' }))
		}
		expect(screen.getByRole('heading', { level: 2 }).textContent).toContain('Preisalarme einrichten')
		expect(screen.queryByText('Weitere Funktionen')).toBeNull()
	})

	// Skip is the escape hatch, so it must be reachable on every panel rather
	// than only on the one the traveller happened to start on.
	it('can be left from any panel', async () => {
		const user = userEvent.setup()
		const { onDone } = renderTour()
		await user.click(screen.getByRole('button', { name: 'Weiter' }))
		await user.click(screen.getByRole('button', { name: /berspringen/ }))
		expect(onDone).toHaveBeenCalledTimes(1)
	})

	it('keeps every panel inside the copy limits the project sets', async () => {
		// An old set ran 165-200 characters and read as a manual. 100 is the limit
		// bahnsparer-voice.md sets for feature copy, 60 for a headline.
		const user = userEvent.setup()
		renderTour()
		for (let step = 0; ; step++) {
			const title = screen.getByRole('heading', { level: 2 }).textContent ?? ''
			expect(title.length, title).toBeLessThanOrEqual(60)
			const body = document.querySelector('.onboarding-body')?.textContent ?? ''
			expect(body.length, body).toBeLessThanOrEqual(100)
			const next = screen.queryByRole('button', { name: 'Weiter' })
			if (!next) break
			await user.click(next)
		}
	})
})
