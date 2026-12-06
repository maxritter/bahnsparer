import { expect, test } from '@playwright/test'
import { expectSafeScreenshot } from './layout-guard.js'

test.beforeEach(async ({ page }, testInfo) => {
	testInfo.snapshotSuffix = process.platform === 'linux' ? '-linux' : ''
	const largeTextProject = testInfo.project.name.includes('large-text')
	const fixture = testInfo.title.split(' ')[0]
	if (fixture === 'profil-data') {
		await page.addInitScript(() => { Date.now = () => Date.parse('2026-09-30T07:27:50+00:00') })
	}
	await page.addInitScript(({ dark }) => {
		document.documentElement.dataset.theme = dark ? 'dark' : 'light'
	}, {
		dark: testInfo.project.name.includes('dark'),
	})
	await page.goto(`http://127.0.0.1:${process.env.BAHNSPARER_VISUAL_PORT ?? 49173}/tests/visual/component-fixture.html?fixture=${fixture}`)
	if (fixture === 'profil-data' || fixture === 'bahncard-fares') {
		const theme = testInfo.project.name.includes('dark') ? 'dark' : 'light'
		await page.evaluate(theme => { document.documentElement.dataset.theme = theme }, theme)
		await expect(page.locator('html')).toHaveAttribute('data-theme', theme)
	}
	if (largeTextProject) {
		await page.evaluate(() => document.documentElement.style.setProperty('--native-text-size', '32px'))
		await expect(page.locator('html')).toHaveCSS('--native-text-size', '32px')
	}
})

for (const [fixture, name] of [
	['age', 'vertrag-altersfeld.png'],
	['providers', 'vertrag-anbieterfilter.png'],
	['classes', 'vertrag-anbieterklassen.png'],
	['approximate-operator', 'vertrag-anbieter-umrechnung.png'],
	['provider-calendar', 'vertrag-anbieter-kalender.png'],
	['split', 'vertrag-dticket-split.png'],
	['today-empty', 'vertrag-heute-leer.png'],
	['dticket-purchase', 'vertrag-dticket-kauf.png'],
	['seller-fare', 'vertrag-anbieterfahrpreis.png'],
	['alert', 'preisalarm-ausgeloest.png'],
	['profil-notifications', 'profil-benachrichtigungen.png'],
	['profil-data', 'profil-daten.png'],
	['bahncard-fares', 'vertrag-bahncard-tarife.png'],
] as const) {
	test(`${fixture} contract stays readable`, async ({ page }, testInfo) => {
		const section = page.locator(`[data-fixture="${fixture}"]`)
		await expect(section).toBeVisible()
		if (fixture === 'bahncard-fares') {
			await expect(section.locator('.ladder-price')).toHaveText(['14,99 \u20ac', '18,74 \u20ac', '19,99 \u20ac', '24,99 \u20ac'])
			await expect(section.locator('.ladder-requirement')).toHaveText(['mit BahnCard 25', 'mit BahnCard 25'])
			await expect(section.locator('.ladder li').nth(2).locator('.ladder-requirement')).toHaveCount(0)
			await expect(section.locator('.ladder li').nth(3).locator('.ladder-requirement')).toHaveCount(0)
			const collisions = await section.locator('.ladder-head').evaluateAll(rows => rows.flatMap(row => {
				const label = row.firstElementChild!.getBoundingClientRect()
				const price = row.lastElementChild!.getBoundingClientRect()
				return label.left < price.right && label.right > price.left && label.top < price.bottom && label.bottom > price.top
					? ['label overlaps price'] : []
			}))
			expect(collisions).toEqual([])
		}
		if (fixture === 'split') {
			await expect(section.getByRole('link', { name: /Bei DB buchen: Ticket \d/ })).toHaveCount(2)
			await expect(section).toContainText('Getrennt buchen')
			await expect(section).toContainText('Fahrgastrechte pro Ticket')
			for (const amount of await section.locator('.split-money').all()) {
				await expect(amount).toHaveCSS('white-space', 'nowrap')
			}
			if (!testInfo.project.name.includes('large-text')) {
				const box = await section.locator('.split').boundingBox()
				expect(box?.height).toBeLessThan(300)
			}
		}
		if (fixture === 'providers') {
			const providerTops = await section.locator('.operator-filter .option-row > label')
				.evaluateAll(labels => labels.map(label => Math.round(label.getBoundingClientRect().top)))
			const providerRows = new Set(providerTops).size
			expect(providerRows).toBe(testInfo.project.name.includes('large-text') ? 2 : 1)

			if (!testInfo.project.name.includes('large-text')) {
				const connectionTops = await section.locator('.connection-filter .option-row > label')
					.evaluateAll(labels => labels.slice(0, 2).map(label => Math.round(label.getBoundingClientRect().top)))
				expect(new Set(connectionTops).size).toBe(1)
			}
		}
		if (fixture === 'classes') {
			// An operator row carries no DB measurements, so the vendor, its class
			// and "Direkt" are the whole of what the traveller gets - and the
			// Kennzahl line must not invent an empty reliability or occupancy.
			// The three-anchor row (2026-08) states them under the clock and the
			// duration rather than in one meta line.
			await expect(section.getByRole('group', { name: 'Verbindungswerte' })).toHaveCount(0)
			await expect(section).not.toContainText('nicht verf\u00fcgbar')
			const vendors = await section.locator('.connection-trains').allTextContents()
			expect(vendors).toHaveLength(2)
			expect(vendors[0]).toContain('Business bei Leo Express')
			expect(vendors[1]).toContain('Premium bei GoVolta')
			const transfers = await section.locator('.connection-transfer').allTextContents()
			expect(transfers).toHaveLength(2)
			expect(transfers.every(text => text.includes('Direkt'))).toBe(true)
		}
		if (fixture === 'approximate-operator') {
			await expect(section).toContainText('499 SEK')
			await expect(section).toContainText('ca. 45,03 \u20ac')
			await expect(section).toContainText('EZB-Kurs vom Montag, 24. August')
		}
		if (fixture === 'provider-calendar') {
			await expect(section).toContainText('51')
			await expect(section.locator('.fare-price').nth(2)).toContainText('45')
			await expect(section.locator('.fare-grid .fare-alt').last()).toHaveText('ca.')
			await expect(section.locator('.fare-grid .fare-alt')).toHaveCount(2)
			const selectedCheapest = section.locator('.fare-grid td.is-selected.is-cheapest .fare-cell')
			await expect(selectedCheapest).toHaveCount(1)
			await expect(selectedCheapest).toHaveAttribute('aria-pressed', 'true')
			const palette = await selectedCheapest.evaluate(element => {
				const resolvedColor = (token: string): string => {
					const probe = document.createElement('span')
					probe.style.color = `var(${token})`
					document.body.append(probe)
					const color = getComputedStyle(probe).color
					probe.remove()
					return color
				}
				return {
					background: getComputedStyle(element).backgroundColor,
					cheapestWash: resolvedColor('--cheapest-wash'),
					price: getComputedStyle(element.querySelector('.fare-price') as Element).color,
					cheapest: resolvedColor('--cheapest'),
					selectionRing: getComputedStyle(element).boxShadow,
					brand: resolvedColor('--brand'),
				}
			})
			expect(palette.background).toBe(palette.cheapestWash)
			expect(palette.price).toBe(palette.cheapest)
			expect(palette.selectionRing).toContain(palette.brand)
			expect(palette.selectionRing).toContain('0px 0px 0px 3px inset')
		}
		if (fixture === 'dticket-purchase') {
			await expect(section).toContainText('2 D-Tickets kaufen: 132,00 €')
			const amounts = await section.locator('.num').allTextContents()
			expect(amounts.length).toBeGreaterThan(0)
			expect(amounts.every(amount => /\d, ?\d{2} €/.test(amount))).toBe(true)
		}
		if (fixture === 'seller-fare') {
			await expect(section.getByRole('heading', {
				name: 'Gleiche Fahrt g\u00fcnstiger woanders buchen',
			})).toBeVisible()
			await expect(section).toContainText('25 % günstiger bei PKP Intercity')
			await expect(section).toContainText('Nicht stornierbar. Nicht umbuchbar.')
			await expect(section.getByRole('link', { name: 'Bei PKP Intercity buchen' })).toBeVisible()
		}
		if (fixture === 'profil-notifications') {
			// PR3: one repair action per card, and the ceiling of what is promised.
			await expect(section.getByRole('button', { name: 'In den Systemeinstellungen erlauben' })).toBeVisible()
			await expect(section.getByRole('button', { name: 'Akku-Einstellungen \u00f6ffnen' })).toBeVisible()
			await expect(section.getByRole('button', { name: 'Pr\u00fcfung testen' })).toBeVisible()
			await expect(section).toContainText('Mindestens alle 15 Minuten, wenn das System es zul\u00e4sst')
		}
		if (fixture === 'profil-data') {
			await expect(section).toContainText('max@example.com \u00b7 verbunden')
			await expect(section.getByRole('button', { name: 'Jetzt importieren' })).toBeVisible()
			await expect(section.getByRole('checkbox', { name: /^iCloud-Sync/ })).toBeChecked()
			await expect(section).toContainText('Letzter Import: 18.08.2026, 09:12 \u00b7 2 Fahrten')
			const bonus = section.getByRole('region', { name: 'BahnBonus' })
			await expect(bonus).toContainText('Noch kein Statuslevel')
			await expect(bonus.locator('dd')).toHaveText(['0', '0'])
			await expect(bonus.locator('dt').first()).toHaveCSS('font-size',
				testInfo.project.name.includes('large-text') ? '32px' : '16px')
			await expect(bonus.getByRole('button', { name: 'Kontodaten aktualisieren' })).toBeEnabled()
			await expect(bonus).not.toContainText(/Verfall|Vorgemerkt|Freifahrt/)
		}
		if (fixture === 'alert') {
			// The found line, the price it replaced and exactly one booking action (P4).
			await expect(section.locator('.watch-found')).toContainText('Neuer Tiefstpreis: 15,99')
			await expect(section.locator('.watch-found')).toContainText('1,00 \u20ac unter deinem Limit.')
			await expect(section).toContainText('vorher 17,99')
			await expect(section.getByRole('link', { name: /Bei bahn\.de \u00f6ffnen/ })).toHaveCount(1)
			await expect(section).toContainText('Der Preis ist unverbindlich')
		}
		const block: ScrollLogicalPosition = fixture === 'bahncard-fares' ? 'start' : 'center'
		await section.evaluate((element, position) => element.scrollIntoView({ block: position }), block)
		await expectSafeScreenshot(page, name)
	})
}
