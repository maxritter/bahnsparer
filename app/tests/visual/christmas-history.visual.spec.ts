import { expect, test } from '@playwright/test'
import { openChristmasApp } from '../fixtures/christmas-app.js'
import { expectNoHorizontalOverflow, expectSafeScreenshot } from './layout-guard.js'

const origin = `http://127.0.0.1:${process.env.BAHNSPARER_VISUAL_PORT ?? 49173}`

test.beforeEach(async ({ page }, testInfo) => {
	testInfo.snapshotSuffix = process.platform === 'linux' ? '-linux' : ''
	await openChristmasApp(page, origin, testInfo.project.name.includes('dark'))
	if (testInfo.project.name.includes('large-text')) {
		await page.addStyleTag({ content: '.native-text-probe { font-size: 32px; }' })
		await expect(page.locator('html')).toHaveCSS('--native-text-size', '32px')
	}
})

test('Christmas invitation fits the compact app header with Infos and Ausblenden', async ({ page }, testInfo) => {
	const header = page.locator('.christmas-app-masthead')
	const headerBox = await header.boundingBox()
	await expect(page.getByRole('progressbar', { name: 'Spendenfortschritt' })).toHaveCount(0)
	await expect(page.locator('.christmas-app-progress')).toContainText('935')
	await expect(page.getByRole('button', { name: 'Infos zur Weihnachtsaktion' })).toBeVisible()
	await expect(page.getByRole('button', { name: 'Weihnachtsaktion dauerhaft ausblenden' })).toBeVisible()
	expect(headerBox?.height).toBeLessThanOrEqual(testInfo.project.name.includes('large-text') ? 340 : 128)
	await expect(header.locator('img')).toHaveCount(1)
	await expect(header.locator('.christmas-app-logo')).toBeVisible()
	await expectSafeScreenshot(page, 'christmas-invitation.png')
	await expect(page.getByRole('link', { name: /Spendenaktion ansehen$/ })).toHaveAttribute('href', 'https://www.betterplace.org/spenden/bahnsparer')
})

test('Christmas card keeps its actions and permanent opt-out visible while scrolling', async ({ page }, testInfo) => {
	await page.getByRole('tab', { name: 'Profil', exact: true }).click()
	const row = page.getByRole('button', { name: 'Weihnachtsaktion', exact: true })
	await expect(row).toBeVisible()
	await expectNoHorizontalOverflow(page, 'Christmas Profile entry')
	await row.click()
	const card = page.getByRole('dialog', { name: /Kinder in Not/ })
	const close = card.getByRole('button', { name: 'Schlie\u00dfen' }).first()
	const browser = card.getByRole('link', { name: /Zur (?:Weihnachtsaktion|Aktion)/ })
	const hide = card.getByRole('button', { name: 'Weihnachtsaktion dauerhaft ausblenden' })
	const scroll = card.getByRole('region', { name: /Kinder in Not/ })
	// The scroll viewport clips article text as it moves past the pinned bars.
	await scroll.evaluate(region => { region.dataset.layoutBoundary = '' })
	await expect(close).toBeInViewport()
	await expect(browser).toBeInViewport()
	await expect(hide).toBeInViewport()
	if (testInfo.project.name.includes('large-text')) {
		await expect(card.locator('.christmas-campaign-content')).toHaveCSS('font-size', '32px')
		await expect(browser).toHaveAccessibleName(/Zur Aktion/)
	}
	await expectSafeScreenshot(page, 'christmas-sheet.png')

	const end = card.getByText(/Die drei Bilder im Einstieg/)
	await end.scrollIntoViewIfNeeded()
	await scroll.evaluate(region => { region.scrollTop = region.scrollHeight })
	await expect(close).toBeInViewport()
	await expect(browser).toBeInViewport()
	await expect(hide).toBeInViewport()
	await expect(end).toBeInViewport()
	const endBounds = await end.boundingBox()
	const scrollBounds = await scroll.boundingBox()
	expect((scrollBounds!.y + scrollBounds!.height) - (endBounds!.y + endBounds!.height)).toBeGreaterThanOrEqual(32)
	await expectSafeScreenshot(page, 'christmas-sheet-end.png')
	await close.click()
	await expect(row).toBeFocused()
})

test('Christmas thanks keep the greeting balanced and restore normal branding on December 25', async ({ page }, testInfo) => {
	await page.clock.setFixedTime(new Date('2026-12-16T00:00:00+01:00'))
	await page.reload()
	if (testInfo.project.name.includes('large-text')) {
		await page.addStyleTag({ content: '.native-text-probe { font-size: 32px; }' })
		await expect(page.locator('html')).toHaveCSS('--native-text-size', '32px')
	}
	await expect(page.locator('.christmas-app-greeting')).toBeVisible()
	await expect(page.locator('.christmas-app-thanks')).toContainText('935')
	await expectSafeScreenshot(page, 'christmas-thanks.png')
	await page.clock.setFixedTime(new Date('2026-12-25T00:00:00+01:00'))
	await page.reload()
	await expect(page.locator('.christmas-app-logo')).toHaveCount(0)
	await expectSafeScreenshot(page, 'christmas-normal.png')
})
