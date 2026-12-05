import { describe, expect, it } from 'vitest'
import { buildFeedbackHref } from '../../src/lib/feedback-report.js'

const bodyOf = (href: string): string => decodeURIComponent(href.split('&body=')[1] ?? '')

describe('feedback mail', () => {
	it('opens a local draft with only the app environment', () => {
		const href = buildFeedbackHref({
			version: '1.20.0+1061',
			distribution: 'android-play',
			userAgent: 'Android',
		})
		expect(href).toContain('subject=Bahnsparer%20Feedback')
		const body = bodyOf(href)
		expect(body).toContain('Was m\u00f6chtest du mitteilen?\n\n\n---')
		expect(body).toContain('Version: 1.20.0+1061')
		expect(body).not.toContain('Strecke:')
	})

	it('flattens line breaks from environment values instead of creating mail fields', () => {
		const body = bodyOf(buildFeedbackHref({
			version: '1.20.0\nBcc: attacker@example.test',
			userAgent: 'Android\r\nCc: attacker@example.test',
		}))
		expect(body).toContain('Version: 1.20.0 Bcc: attacker@example.test')
		expect(body).not.toContain('\nBcc:')
		expect(body).not.toContain('\nCc:')
	})
})
