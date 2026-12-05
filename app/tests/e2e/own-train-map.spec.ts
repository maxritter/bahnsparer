import { expect, test } from '@playwright/test'
import { mockTrainBasemap } from '../visual/train-map-fixture.js'

test('own train map loads on demand and returns to the same journey', async ({ page }) => {
	let mapRequests = 0
	page.on('request', request => { if (request.url().startsWith('https://tiles.openfreemap.org/')) mapRequests++ })
	await mockTrainBasemap(page)
	await page.goto(`http://127.0.0.1:${process.env.BAHNSPARER_E2E_PORT ?? 49174}/tests/visual/journey-companion.html`)
	await expect(page.getByRole('group', { name: 'Aktuelle DB-Ankunft in M\u00fcnchen Hbf' })).toBeVisible()
	expect(mapRequests).toBe(0)
	await page.getByRole('button', { name: 'Meinen Zug auf der Karte ansehen' }).click()
	await expect(page.getByRole('region', { name: 'Karte ICE 703' })).toBeVisible()
	await expect(page.locator('.train-map-canvas')).toHaveAttribute('data-map-status', 'ready')
	expect(mapRequests).toBe(1)
	// Regression: the lazy MapLibre CSS must not collapse its container to 0px.
	const ground = await page.locator('.train-map-ground').boundingBox()
	expect(ground?.height).toBeGreaterThan(250)
	await expect(page.getByRole('heading', { name: /Zwischen Halle/ })).toBeVisible()
	await page.getByRole('button', { name: 'Karte vergr\u00f6\u00dfern' }).click()
	await page.getByRole('button', { name: 'Zur Fahrt' }).click()
	await expect(page.getByRole('group', { name: 'Aktuelle DB-Ankunft in M\u00fcnchen Hbf' })).toBeVisible()
	await expect(page.getByRole('button', { name: 'Meinen Zug auf der Karte ansehen' })).toBeVisible()
})

test('a map failure keeps the journey facts and can be retried', async ({ page }) => {
	await page.route('https://tiles.openfreemap.org/**', route => route.abort('failed'))
	await page.goto(`http://127.0.0.1:${process.env.BAHNSPARER_E2E_PORT ?? 49174}/tests/visual/journey-companion.html`)
	await page.getByRole('button', { name: 'Meinen Zug auf der Karte ansehen' }).click()
	await expect(page.getByText('Die Karte konnte nicht geladen werden.')).toBeVisible()
	await expect(page.getByText('N\u00fcrnberg Hbf', { exact: true })).toBeVisible()
	await expect(page.getByText('13:55', { exact: true })).toBeVisible()
	await page.unroute('https://tiles.openfreemap.org/**')
	await mockTrainBasemap(page)
	await page.getByRole('button', { name: 'Erneut versuchen' }).click()
	await expect(page.locator('.train-map-canvas')).toHaveAttribute('data-map-status', 'ready')
	await page.getByRole('button', { name: 'Zur Fahrt' }).click()
	await expect(page.getByRole('button', { name: 'Ankunft teilen' })).toBeVisible()
})

test('a slow map module never delays the journey facts after the first click', async ({ page }) => {
	let release: () => void = () => undefined
	const pending = new Promise<void>(resolve => { release = resolve })
	await page.route('**/src/components/TrainMapCanvas.tsx*', async route => { await pending; await route.fallback() })
	await mockTrainBasemap(page)
	await page.goto(`http://127.0.0.1:${process.env.BAHNSPARER_E2E_PORT ?? 49174}/tests/visual/journey-companion.html`)
	await page.getByRole('button', { name: 'Meinen Zug auf der Karte ansehen' }).click()
	await expect(page.getByRole('region', { name: 'Karte ICE 703' })).toBeVisible({ timeout: 1000 })
	await expect(page.getByText('13:55', { exact: true })).toBeVisible()
	await expect(page.getByRole('button', { name: 'Zur Fahrt' })).toBeVisible()
	await expect(page.getByText('Karte wird geladen.', { exact: true })).toBeVisible()
	release()
	await expect(page.locator('.train-map-canvas')).toHaveAttribute('data-map-status', 'ready')
})

test('the own route does not wait for slow background tiles', async ({ page }) => {
	let release: () => void = () => undefined
	const pending = new Promise<void>(resolve => { release = resolve })
	await page.route('https://tiles.openfreemap.org/styles/**', route => route.fulfill({
		json: { version: 8, sources: { background: { type: 'raster', tiles: ['https://tiles.openfreemap.org/test/{z}/{x}/{y}.png'], tileSize: 256 } },
			layers: [{ id: 'background', type: 'raster', source: 'background' }] },
	}))
	await page.route('https://tiles.openfreemap.org/test/**', async route => { await pending; await route.abort() })
	await page.goto(`http://127.0.0.1:${process.env.BAHNSPARER_E2E_PORT ?? 49174}/tests/visual/journey-companion.html`)
	await page.getByRole('button', { name: 'Meinen Zug auf der Karte ansehen' }).click()
	try {
		await expect(page.locator('.train-map-canvas')).toHaveAttribute('data-map-status', 'ready', { timeout: 2000 })
		await expect(page.getByRole('button', { name: 'Dein Zug', exact: true })).toBeVisible()
		await expect(page.getByText('Karte wird geladen.', { exact: true })).not.toBeVisible()
	} finally {
		release()
	}
})
