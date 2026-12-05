import { expect, test, type Page } from '@playwright/test'
import { expectNoHorizontalOverflow, expectSafeScreenshot } from './layout-guard.js'

test.beforeEach(async ({}, testInfo) => {
	testInfo.snapshotSuffix = process.platform === 'linux' ? '-linux' : ''
})

const openSetup = async (page: Page, query: string) => {
	await page.goto(`http://127.0.0.1:${process.env.BAHNSPARER_VISUAL_PORT ?? 49173}/tests/visual/onboarding-platform.html?${query}`)
	for (let step = 0; step < 6; step++) await page.getByRole('button', { name: 'Weiter' }).click()
	await expect(page.getByRole('heading', { name: 'Mitteilungen einrichten' })).toBeVisible()
}

test('Android setup shows permission and unrestricted battery guidance', async ({ page }, testInfo) => {
	test.skip(!['phone-light', 'phone-large-text'].includes(testInfo.project.name))
	const largeText = testInfo.project.name === 'phone-large-text'
	await openSetup(page, `platform=android&permission=prompt&largeText=${largeText}`)
	await expect(page.getByText('Nicht gesperrt')).toBeVisible()
	await expect(page.getByText(/Akku → Uneingeschränkt/)).toBeVisible()
	const primary = page.getByRole('button', { name: 'Mitteilungen erlauben' })
	await expect(primary).toBeAttached()
	await expectNoHorizontalOverflow(page, `Android Onboarding ${largeText ? '320 px und 200 %' : 'Telefon'}`)
	await expectSafeScreenshot(page, 'onboarding-android-setup.png')
	if (largeText) {
		await primary.scrollIntoViewIfNeeded()
		await expect(primary).toBeVisible()
		await expectSafeScreenshot(page, 'onboarding-android-setup-action.png')
		await primary.click()
		await expect(primary).toBeEnabled()
		const later = page.getByRole('button', { name: 'Später' })
		await later.scrollIntoViewIfNeeded()
		await expect(later).toBeVisible()
	}
})

test('iOS setup shows available background refresh', async ({ page }, testInfo) => {
	test.skip(testInfo.project.name !== 'phone-light')
	await openSetup(page, 'platform=ios&permission=granted')
	await expect(page.getByText('Aktiv')).toBeVisible()
	await expect(page.getByRole('button', { name: /Los geht/ })).toBeVisible()
	await expectNoHorizontalOverflow(page, 'iOS Onboarding')
	await expectSafeScreenshot(page, 'onboarding-ios-setup.png')
})

test('iOS setup explains Low Power Mode', async ({ page }, testInfo) => {
	test.skip(testInfo.project.name !== 'tablet-light')
	await openSetup(page, 'platform=ios&permission=granted&powerSaveMode=true')
	await expect(page.getByText('Der Stromsparmodus pausiert Prüfungen im Hintergrund.')).toBeVisible()
	await expect(page.getByRole('button', { name: /Los geht/ })).toBeVisible()
	await expectNoHorizontalOverflow(page, 'iOS Onboarding mit Stromsparmodus')
	await expectSafeScreenshot(page, 'onboarding-ios-stromsparmodus.png')
})
