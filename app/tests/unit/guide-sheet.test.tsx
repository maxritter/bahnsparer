import { render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { GuideSheet } from '../../src/components/GuideSheet.js'
import { AppLanguageProvider } from '../../src/lib/i18n.js'

describe('the in-app guide', () => {
	it('gives its close button the spoken German label', () => {
		render(<GuideSheet onClose={vi.fn()} />)

		const button = screen.getByRole('button', { name: 'Anleitung schlie\u00dfen' })
		expect(button.getAttribute('aria-label')).toBe('Anleitung schlie\u00dfen')
	})

	it('opens the page in the theme and language of the app', () => {
		document.documentElement.dataset.theme = 'dark'
		render(
			<AppLanguageProvider locale="en">
				<GuideSheet anchor="daten" onClose={vi.fn()} />
			</AppLanguageProvider>,
		)
		delete document.documentElement.dataset.theme

		const frame = document.querySelector('iframe')
		expect(frame?.getAttribute('src')).toBe(
			'https://bahnsparer.de/handbuch?embed=true&theme=dark&lang=en#daten',
		)
	})
})
