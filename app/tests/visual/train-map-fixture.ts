import type { Page } from '@playwright/test'

// No external tile requests in deterministic browser/visual tests. The actual
// OpenFreeMap basemap is additionally inspected in the interactive/native pass.
export const mockTrainBasemap = async (page: Page): Promise<void> => {
	await page.route('https://tiles.openfreemap.org/**', async route => {
		const ground = await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--surface-sunken').trim())
		await route.fulfill({
			contentType: 'application/json', body: JSON.stringify({ version: 8, sources: {}, layers: [{
				id: 'ground', type: 'background', paint: { 'background-color': ground },
			}] }),
		})
	})
}
