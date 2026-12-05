import { expect, test, type Page } from '@playwright/test'
import { arrivalAlarmIdForLeg } from '../../src/lib/notifications.js'
import { claimNotificationId, type TrackedJourney } from '../../src/lib/journeys.js'
import { delayNotificationId } from '../../src/lib/journey-delay.js'
import { alertNotificationId } from '../../src/lib/watch-check.js'
import { defaultFareOptions, emptyWatchState, noFilters } from '../../src/lib/types.js'

const APP_URL = `http://127.0.0.1:${process.env.BAHNSPARER_E2E_PORT ?? 49174}/`
const NOW = Date.now()
const DAY = new Date(NOW + 2 * 86400_000).toISOString().slice(0, 10)
const ride = (id: string, minutes: number, line: string, to: string): TrackedJourney => ({
	id, createdAt: NOW, farePaidEur: null, lastCheckedAt: null,
	legs: [{
		line, category: 'ICE', number: line.split(' ')[1], from: 'Berlin Hbf', to,
		// No origin id: the real companion stays offline without live-data fixtures.
		fromExtId: null, toExtId: null, cancelled: false, actualArrival: null,
		departure: new Date(NOW + minutes * 60_000).toISOString(),
		arrival: new Date(NOW + (minutes + 120) * 60_000).toISOString(),
	}],
})
const TARGET = ride('notification-target', 120, 'ICE 691', 'Muenchen Hbf')
const OTHER = ride('notification-other', 60, 'ICE 1000', 'Hamburg Hbf')
const ENDED = ride('notification-ended', -1440, 'ICE 802', 'Koeln Hbf')
ENDED.legs[0].actualArrival = new Date(Date.parse(ENDED.legs[0].arrival) + 73 * 60_000).toISOString()
const WATCH = {
	...emptyWatchState(), id: 'notification-watch', createdAt: NOW, threshold: null, days: 1, dates: [DAY],
	origin: { id: 'berlin', name: 'Berlin Hbf', extId: '8011160' },
	destination: { id: 'munich', name: 'Muenchen Hbf', extId: '8000261' },
	options: defaultFareOptions(), filters: noFilters(), knownPrices: { [DAY]: 49.99 },
	observations: { [DAY]: [{ at: NOW, price: 49.99, connection: null }] },
}

/** Exercise the app's real Capacitor listener, with OS delivery held until ready. */
const open = async (page: Page, platform: string, retained: number) => {
	await page.route('**/*', route => new URL(route.request().url()).origin === new URL(APP_URL).origin
		? route.continue() : route.abort('blockedbyclient'))
	await page.addInitScript(({ platform, retained, journeys, watch, now }) => {
		localStorage.clear()
		localStorage.setItem('bahnsparer.state', JSON.stringify({ onboardedAt: now }))
		localStorage.setItem('bahnsparer.journeys', JSON.stringify(journeys))
		localStorage.setItem('bahnsparer.watches', JSON.stringify([watch]))
		const win = window as unknown as Record<string, unknown>
		win.CapacitorCustomPlatform = { name: platform }
		const handlers = new Map<string, (event: unknown) => void>()
		let serial = 0
		let pending: number | null = retained
		const plugins: Record<string, string[]> = {
			Preferences: ['get', 'set', 'remove'],
			App: ['getLaunchUrl', 'addListener', 'removeListener'],
			LocalNotifications: ['checkPermissions', 'getPending', 'schedule', 'cancel', 'addListener', 'removeListener'],
			CapacitorBackgroundRunner: ['dispatchEvent'],
			NativeTheme: ['setTheme', 'getSystemTheme', 'addListener', 'removeListener'],
			BackgroundSettings: ['getStatus'],
			ICloudSync: ['getStatus'],
		}
		win.Capacitor = {
			PluginHeaders: Object.entries(plugins).map(([name, methods]) => ({
				name, methods: methods.map(name => ({ name, rtype: name === 'addListener' ? 'callback' : 'promise' })),
			})),
			nativePromise: async (plugin: string, method: string, options: Record<string, unknown>) => {
				if (method === 'removeListener') { handlers.delete(String(options.callbackId)); return {} }
				if (plugin === 'Preferences') {
					if (method === 'get') return { value: localStorage.getItem(String(options.key)) }
					if (method === 'set') localStorage.setItem(String(options.key), String(options.value))
					return {}
				}
				if (plugin === 'CapacitorBackgroundRunner') {
					if (options.event === 'loadWatches') return { watches: [watch] }
					if (options.event === 'loadJourneys') return { journeys }
					return {}
				}
				if (method === 'checkPermissions') return { display: 'granted' }
				if (method === 'getPending') return { notifications: [] }
				if (method === 'getLaunchUrl') return {}
				if (method === 'getSystemTheme') return { theme: 'light' }
				return {}
			},
			nativeCallback: (plugin: string, _method: string, options: { eventName: string }, callback: (event: unknown) => void) => {
				const id = String(++serial)
				if (plugin === 'LocalNotifications' && options.eventName === 'localNotificationActionPerformed') {
					handlers.set(id, callback)
					if (pending !== null) { const id = pending; pending = null; callback({ notification: { id } }) }
				}
				return Promise.resolve(id)
			},
		}
		win.__tapNotification = (id: number) => {
			for (const callback of handlers.values()) callback({ notification: { id } })
		}
	}, { platform, retained, journeys: [OTHER, TARGET, ENDED], watch: WATCH, now: NOW })
	await page.goto(APP_URL)
}

const tap = (page: Page, id: number) => page.evaluate(id => {
	(window as unknown as { __tapNotification: (id: number) => void }).__tapNotification(id)
}, id)

for (const platform of ['android', 'ios']) {
	for (const [kind, id, line] of [
		['arrival', arrivalAlarmIdForLeg(TARGET.legs[0]), 'ICE 691'],
		['delay', delayNotificationId(TARGET.id), 'ICE 691'],
		['arrival after completion', arrivalAlarmIdForLeg(ENDED.legs[0]), 'ICE 802'],
	] as const) {
		test(`${platform} cold ${kind} notification opens its exact live connection`, async ({ page }, testInfo) => {
			await open(page, platform, id)
			await expect(page.getByRole('tab', { name: /Fahrten/ })).toHaveAttribute('aria-selected', 'true')
			const live = page.getByRole('region', { name: 'Reise Live-Begleitung' })
			await expect(live).toBeVisible()
			await expect(live).toContainText(line)
			await expect(live).not.toContainText('ICE 1000')
			if (platform === 'ios' && kind === 'arrival after completion') {
				await page.screenshot({ path: testInfo.outputPath('notification-arrival-history.png'), fullPage: true })
			}
		})
	}

	test(`${platform} warm taps replace live and claim destinations`, async ({ page }) => {
		await open(page, platform, claimNotificationId(ENDED.id))
		await expect(page.getByRole('heading', { name: 'M\u00f6gliche Entsch\u00e4digung' })).toBeVisible()
		await tap(page, arrivalAlarmIdForLeg(OTHER.legs[0]))
		const live = page.getByRole('region', { name: 'Reise Live-Begleitung' })
		await expect(live).toContainText('ICE 1000')
		await tap(page, arrivalAlarmIdForLeg(TARGET.legs[0]))
		await expect(live).toContainText('ICE 691')
		await expect(live).not.toContainText('ICE 1000')
		await live.getByRole('button', { name: 'Einklappen' }).click()
		await expect(live).toHaveCount(0)
		await tap(page, delayNotificationId(TARGET.id))
		await expect(live).toContainText('ICE 691')
		await tap(page, claimNotificationId(ENDED.id))
		await expect(live).toHaveCount(0)
		await expect(page.getByRole('heading', { name: 'M\u00f6gliche Entsch\u00e4digung' })).toBeVisible()
	})

	test(`${platform} fare notifications focus the quoted day and stale journeys stay in Fahrten`, async ({ page }) => {
		await open(page, platform, alertNotificationId(WATCH.id, DAY, 'drop'))
		await expect(page.getByRole('tab', { name: /Preise/ })).toHaveAttribute('aria-selected', 'true')
		await expect(page.locator('[aria-current="true"]')).toContainText('49,99')
		await tap(page, delayNotificationId('deleted'))
		await expect(page.getByRole('tab', { name: /Fahrten/ })).toHaveAttribute('aria-selected', 'true')
		await expect(page.getByRole('region', { name: 'Reise Live-Begleitung' })).toHaveCount(0)
	})
}
