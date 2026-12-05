import { expect, test } from '@playwright/test'
import { openChristmasApp } from '../fixtures/christmas-app.js'
import { expectSafeScreenshot } from './layout-guard.js'

const origin = `http://127.0.0.1:${process.env.BAHNSPARER_VISUAL_PORT ?? 49173}`

test.beforeEach(async ({ page }, testInfo) => {
	testInfo.snapshotSuffix = process.platform === 'linux' ? '-linux' : ''
	await openChristmasApp(page, origin, testInfo.project.name.includes('dark'))
	if (testInfo.project.name.includes('large-text')) {
		await page.addStyleTag({ content: '.native-text-probe { font-size: 32px; }' })
		await expect(page.locator('html')).toHaveCSS('--native-text-size', '32px')
	}
})

test('Christmas invitation fits the compact app header', async ({ page }, testInfo) => {
	const header = page.locator('.christmas-app-masthead')
	const headerBox = await header.boundingBox()
	await expect(page.getByRole('progressbar', { name: 'Spendenfortschritt' })).toHaveAttribute('value', '10000')
	expect(headerBox?.height).toBeLessThanOrEqual(testInfo.project.name.includes('large-text') ? 200 : 108)
	await expect(header.locator('img')).toHaveCount(1)
	await expect(header.locator('.christmas-app-logo')).toBeVisible()
	await expectSafeScreenshot(page, 'christmas-invitation.png')
	await expect(page.getByRole('link', { name: /Spendenaktion ansehen$/ })).toHaveAttribute('href', 'https://www.betterplace.org/spenden/bahnsparer')
	await expect(page.locator('.christmas-app-sheet')).toHaveCount(0)
})

test('Christmas thanks keep the greeting balanced and restore normal branding on December 25', async ({ page }, testInfo) => {
	await page.clock.setFixedTime(new Date('2026-12-16T00:00:00+01:00'))
	await page.reload()
	if (testInfo.project.name.includes('large-text')) {
		await page.addStyleTag({ content: '.native-text-probe { font-size: 32px; }' })
		await expect(page.locator('html')).toHaveCSS('--native-text-size', '32px')
	}
	await expect(page.locator('.christmas-app-greeting')).toBeVisible()
	await expect(page.locator('.christmas-app-thanks')).toContainText('100')
	await expectSafeScreenshot(page, 'christmas-thanks.png')
	await page.clock.setFixedTime(new Date('2026-12-25T00:00:00+01:00'))
	await page.reload()
	await expect(page.locator('.christmas-app-logo')).toHaveCount(0)
	await expectSafeScreenshot(page, 'christmas-normal.png')
})
