import { expect, test } from '@playwright/test'

const appUrl = `http://127.0.0.1:${process.env.BAHNSPARER_E2E_PORT ?? 49174}/`

test('follows the system appearance and keeps explicit choices pinned', async ({ page }) => {
	await page.clock.setFixedTime(new Date('2026-12-25T10:00:00+01:00'))
	await page.emulateMedia({ colorScheme: 'light' })
	await page.route('**/*', async route => {
		if (new URL(route.request().url()).origin === new URL(appUrl).origin) {
			await route.continue()
			return
		}
		await route.abort('blockedbyclient')
	})
	await page.addInitScript(() => {
		localStorage.clear()
		localStorage.setItem('bahnsparer.state', JSON.stringify({ onboardedAt: Date.now() }))
		localStorage.setItem('bahnsparer.theme', 'system')
	})

	await page.goto(appUrl)
	const root = page.locator('html')
	const lightMark = page.locator('.wordmark-mark:not(.is-dark)').first()
	const darkMark = page.locator('.wordmark-mark.is-dark').first()
	await expect(root).toHaveAttribute('data-theme', 'light')
	await expect(lightMark).toBeVisible()
	await expect(darkMark).toBeHidden()

	await page.emulateMedia({ colorScheme: 'dark' })
	await expect(root).toHaveAttribute('data-theme', 'dark')
	await expect(lightMark).toBeHidden()
	await expect(darkMark).toBeVisible()

	await page.getByRole('tab', { name: 'Profil' }).click()
	await expect(page.getByRole('heading', { name: 'Profil' })).toBeVisible()
	await page.getByRole('button', { name: /^Farbschema/ }).click()
	const design = page.getByRole('group', { name: 'Farbschema' })
	await expect(design.getByRole('button', { name: 'System' })).toHaveAttribute('aria-pressed', 'true')

	await design.getByRole('button', { name: 'Hell' }).click()
	await expect(design.getByRole('button', { name: 'Hell' })).toHaveAttribute('aria-pressed', 'true')
	await expect(root).toHaveAttribute('data-theme', 'light')

	await design.getByRole('button', { name: 'Dunkel' }).click()
	await expect(design.getByRole('button', { name: 'Dunkel' })).toHaveAttribute('aria-pressed', 'true')
	await expect(root).toHaveAttribute('data-theme', 'dark')

	await page.emulateMedia({ colorScheme: 'light' })
	await expect(root).toHaveAttribute('data-theme', 'dark')

	await design.getByRole('button', { name: 'System' }).click()
	await expect(design.getByRole('button', { name: 'System' })).toHaveAttribute('aria-pressed', 'true')
	await expect(root).toHaveAttribute('data-theme', 'light')

	await page.emulateMedia({ colorScheme: 'dark' })
	await expect(root).toHaveAttribute('data-theme', 'dark')
})
