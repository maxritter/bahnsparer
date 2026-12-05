import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

const releaseWorkflowPath = resolve(process.cwd(), '../.github/workflows/release.yml')
const newsletterWorkflowPath = resolve(
	process.cwd(),
	'../.github/workflows/release-newsletter.yml',
)

const hasNewsletterWorkflows = existsSync(releaseWorkflowPath) && existsSync(newsletterWorkflowPath)

describe.skipIf(!hasNewsletterWorkflows)('Release newsletter workflow', () => {
	it('keeps newsletter delivery out of the normal release pipeline', async () => {
		const workflow = await readFile(releaseWorkflowPath, 'utf8')

		expect(workflow).not.toContain('notify-testers:')
		expect(workflow).not.toContain('/api/release-notifications')
		expect(workflow).not.toContain('TESTER_NOTIFICATION_TOKEN')
	})

	it('requires a manual dispatch and exact preview or send confirmation', async () => {
		const workflow = await readFile(newsletterWorkflowPath, 'utf8')

		expect(workflow).toContain('workflow_dispatch:')
		expect(workflow).not.toMatch(/\n\s+push:/)
		expect(workflow).not.toMatch(/\n\s+schedule:/)
		expect(workflow).not.toMatch(/\n\s+workflow_call:/)
		expect(workflow).toContain('confirm_send:')
		expect(workflow).toContain('PREVIEW $VERSION')
		expect(workflow).toContain('PREVIEW LEGACY $VERSION')
		expect(workflow).toContain('SEND $VERSION')
		expect(workflow).toContain('SEND LEGACY $VERSION')
		expect(workflow).toContain('docs/newsletters/$VERSION.md')
		expect(workflow).toContain('NEWSLETTER_SUBJECT=')
		expect(workflow).toContain('[Vorschau] $NEWSLETTER_SUBJECT')
		expect(workflow).toContain("'{result, sent, skipped, failed}'")
		expect(workflow).not.toContain('Bahnsparer $VERSION ist da')
	})

	it('keeps previews owner-only and public delivery behind a second mode', async () => {
		const workflow = await readFile(newsletterWorkflowPath, 'utf8')

		expect(workflow).toContain('delivery_mode:')
		expect(workflow).toContain('preview_platform:')
		expect(workflow).toContain('legacy-preview')
		expect(workflow).toContain('legacy-audience')
		expect(workflow).toContain(
			"'{version: $version, note: $note, preview: {platform: $platform}}'",
		)
		expect(workflow).not.toContain('preview_recipient')
		expect(workflow).not.toContain('mail@maxritter.net')
	})

	it('uses the endpoint token without copying the Resend key into GitHub', async () => {
		const workflow = await readFile(newsletterWorkflowPath, 'utf8')

		expect(workflow).toContain('secrets.TESTER_NOTIFICATION_TOKEN')
		expect(workflow).toContain('https://bahnsparer.de/api/release-notifications')
		expect(workflow).not.toContain('RESEND_API_KEY')
	})
})
