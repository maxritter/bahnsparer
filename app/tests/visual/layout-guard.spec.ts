import { expect, test } from '@playwright/test'
import { collectHorizontalOverflows } from './layout-guard.js'

test('layout guard detects text that escapes its owning surface', async ({ page }) => {
	await page.setContent(`
		<div id="root">
			<div class="layout-test-boundary" data-layout-boundary style="width: 7rem">
				<strong style="white-space: nowrap">Ankunft nicht erfasst</strong>
			</div>
		</div>
	`)

	const overflows = await collectHorizontalOverflows(page)
	expect(overflows).toContainEqual(expect.objectContaining({
		kind: 'text',
		text: 'Ankunft nicht erfasst',
		boundary: 'div.layout-test-boundary',
	}))
})

test('layout guard accepts text that wraps inside its surface', async ({ page }) => {
	await page.setContent(`
		<div id="root">
			<div data-layout-boundary style="width: 7rem">
				<strong style="display: block; max-width: 100%; overflow-wrap: anywhere">Ankunft nicht erfasst</strong>
			</div>
		</div>
	`)

	expect(await collectHorizontalOverflows(page)).toEqual([])
})

test('layout guard rejects words fragmented across three or more lines', async ({ page }) => {
	await page.setContent(`
		<div id="root">
			<div data-layout-boundary style="width: 1rem">
				<strong style="display: block; max-width: 100%; overflow-wrap: anywhere">Mittwoch</strong>
			</div>
		</div>
	`)

	const overflows = await collectHorizontalOverflows(page)
	expect(overflows).toContainEqual(expect.objectContaining({
		kind: 'fragmentation',
		text: 'Mittwoch',
	}))
})

test('layout guard ignores adjacent inline text in a normal text flow', async ({ page }) => {
	await page.setContent(`
		<div id="root">
			<p data-layout-boundary style="width: 20rem">
				<span>Gefallen um </span><span style="margin-left: -0.75rem">59,99&nbsp;&euro;</span>
			</p>
		</div>
	`)

	expect(await collectHorizontalOverflows(page)).toEqual([])
})

test('layout guard inspects the active modal instead of its inert backdrop', async ({ page }) => {
	await page.setContent(`
		<div id="root"><p style="position:fixed;inset:0">Text hinter dem Dialog</p></div>
		<dialog><p>Text im Dialog</p></dialog>
	`)
	await page.locator('dialog').evaluate((dialog: HTMLDialogElement) => dialog.showModal())

	expect(await collectHorizontalOverflows(page)).toEqual([])
})

test('layout guard detects labels that collide inside one card', async ({ page }) => {
	await page.setContent(`
		<div id="root">
			<div data-layout-boundary style="position: relative; width: 20rem; height: 5rem">
				<span style="position: absolute; left: 9rem; top: 1rem; white-space: nowrap">Zuverl&auml;ssigkeit</span>
				<span style="position: absolute; left: 13rem; top: 1rem; white-space: nowrap">Auslastung</span>
			</div>
		</div>
	`)

	const overflows = await collectHorizontalOverflows(page)
	expect(overflows).toContainEqual(expect.objectContaining({
		kind: 'collision',
		text: 'Zuverl\u00e4ssigkeit \u2194 Auslastung',
	}))
})
