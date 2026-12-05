import { render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { GuideSheet } from '../../src/components/GuideSheet.js'

describe('the in-app guide', () => {
	it('gives its close button the spoken German label', () => {
		render(<GuideSheet onClose={vi.fn()} />)

		const button = screen.getByRole('button', { name: 'Anleitung schlie\u00dfen' })
		expect(button.getAttribute('aria-label')).toBe('Anleitung schlie\u00dfen')
	})
})
