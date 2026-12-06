import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { Session, WebContents, WebPreferences } from 'electron'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
	_electron as electron,
	chromium,
	type Browser,
	type ElectronApplication,
	type Page,
} from 'playwright'
import {
	isRetryableDevToolsEndpointError,
	PACKAGED_DEVTOOLS_TIMEOUT_MS,
} from './devtools-endpoint'
import { packagedLaunchArgs, stopPackagedProcess } from './packaged-launch'

const APP_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..')
const PACKAGED_EXECUTABLE = process.env.BAHNSPARER_ELECTRON_EXECUTABLE

/**
 * `getLastWebPreferences` is a real but undocumented WebContents method that
 * Electron's typings omit; the lockdown checks read the preferences through it.
 */
type InspectableWebContents = WebContents & { getLastWebPreferences: () => WebPreferences | null }

describe('Electron app', () => {
	let browser: Browser | undefined
	let desktop: ElectronApplication | undefined
	let packagedProcess: ChildProcessWithoutNullStreams | undefined
	let page: Page
	let profile: string
	const pageErrors: string[] = []

	beforeAll(async () => {
		profile = await mkdtemp(join(tmpdir(), 'bahnsparer-electron-'))
		const profileArg = `--user-data-dir=${profile}`
		if (PACKAGED_EXECUTABLE) {
			const launchArgs = packagedLaunchArgs(process.platform, profile)
			if (process.platform === 'darwin') {
				const appBundle = resolve(dirname(PACKAGED_EXECUTABLE), '../..')
				packagedProcess = spawn('/usr/bin/open', ['-n', '-a', appBundle, '--args', ...launchArgs])
			} else {
				packagedProcess = spawn(PACKAGED_EXECUTABLE, launchArgs)
			}
			const endpoint = await waitForDevToolsEndpoint(profile, packagedProcess)
			browser = await chromium.connectOverCDP(endpoint)
			const context = browser.contexts()[0]
			if (!context) throw new Error('packaged Electron app did not expose a browser context')
			page = context.pages()[0] ?? await context.waitForEvent('page')
		} else {
			desktop = await electron.launch({ args: ['.', profileArg], cwd: APP_ROOT })
			page = await desktop.firstWindow()
		}
		page.on('pageerror', error => pageErrors.push(error.message))
		await page.waitForLoadState('domcontentloaded')
	})

	afterAll(async () => {
		await browser?.close()
		await desktop?.close()
		if (packagedProcess) await stopPackagedProcess(packagedProcess)
		if (profile) {
			await rm(profile, {
				force: true,
				maxRetries: 10,
				recursive: true,
				retryDelay: 100,
			})
		}
	})

	it('loads the shared renderer from the packaged app origin', async () => {
		expect(page.url()).toBe('app://bahnsparer/')
		expect(await page.title()).toBe('Bahnsparer')
		const runtime = await page.evaluate(() => ({
			bridge: Object.keys(window.bahnsparerDesktop ?? {}),
			requireType: typeof globalThis.require,
		}))
		expect(runtime).toEqual({
			bridge: ['request', 'clearCookies', 'sellerCheckout'],
			requireType: 'undefined',
		})
	})

	it.skipIf(Boolean(PACKAGED_EXECUTABLE))('loads Christmas totals through the renderer policy and opens both donation links', async () => {
		if (!desktop) throw new Error('campaign policy test requires the source launcher')
		await desktop.evaluate(({ session, shell }) => {
			const campaign = globalThis as typeof globalThis & {
				__campaignRestoreOpen?: typeof shell.openExternal
				__campaignOpened?: string[]
				__campaignOffline?: boolean
			}
			campaign.__campaignRestoreOpen = shell.openExternal
			campaign.__campaignOpened = []
			shell.openExternal = async url => { campaign.__campaignOpened?.push(url) }
			session.defaultSession.protocol.handle('https', request => {
				if (request.url !== 'https://api.betterplace.org/de/api_v4/fundraising_events/58225.json') return new Response('blocked', { status: 451 })
				return Response.json({ id: 58225, donated_amount_in_cents: 40_500, requested_amount_in_cents: null }, {
					status: campaign.__campaignOffline ? 503 : 200,
					headers: { 'Access-Control-Allow-Origin': '*' },
				})
			})
		})
		try {
			await page.clock.setFixedTime(new Date('2026-11-14T21:00:00+01:00'))
			await page.evaluate(() => {
				const state = JSON.parse(localStorage.getItem('bahnsparer.state') ?? '{}')
				localStorage.setItem('bahnsparer.state', JSON.stringify({ ...state, onboardedAt: Date.now() }))
				localStorage.removeItem('bahnsparer.christmas-progress.58225')
				localStorage.removeItem('bahnsparer.christmas-hidden.58225')
			})
			await page.reload()
			await page.locator('.christmas-app-amount strong').waitFor()
			expect(await page.locator('.christmas-app-progress').innerText()).toContain('405')
			expect(await page.getByRole('progressbar', { name: 'Spendenfortschritt' }).count()).toBe(0)
			await page.getByRole('link', { name: /Spendenaktion ansehen$/ }).click()
			await page.getByRole('button', { name: 'Infos zur Weihnachtsaktion' }).click()
			await page.getByRole('link', { name: /Zur Weihnachtsaktion/ }).click()
			await desktop.evaluate(() => { (globalThis as typeof globalThis & { __campaignOffline?: boolean }).__campaignOffline = true })
			await page.evaluate(() => localStorage.removeItem('bahnsparer.christmas-progress.58225'))
			await page.reload()
			await page.getByRole('link', { name: 'Spendenstand auf betterplace' }).click()
			await expect.poll(() => desktop!.evaluate(() => (globalThis as typeof globalThis & { __campaignOpened?: string[] }).__campaignOpened)).toEqual([
				'https://www.betterplace.org/spenden/bahnsparer',
				'https://bahnsparer.de/weihnachten',
				'https://www.betterplace.org/spenden/bahnsparer',
			])
		} finally {
			await page.clock.setFixedTime(new Date())
			await desktop.evaluate(({ session, shell }) => {
				const campaign = globalThis as typeof globalThis & {
					__campaignRestoreOpen?: typeof shell.openExternal
					__campaignOpened?: string[]
					__campaignOffline?: boolean
				}
				if (campaign.__campaignRestoreOpen) shell.openExternal = campaign.__campaignRestoreOpen
				delete campaign.__campaignRestoreOpen
				delete campaign.__campaignOpened
				delete campaign.__campaignOffline
				session.defaultSession.protocol.unhandle('https')
			})
		}
	})

	/*
	 * DB's bot manager stores its verdict in `_abck` (Domain=.bahn.de, one year)
	 * and Chromium keeps that jar on disk, so a blocked desktop app used to stay
	 * blocked through every restart. This drives the real reset the renderer
	 * calls after a 403 OPS_BLOCKED: seed the jar the way DB does, ask through
	 * the preload bridge, and read the jar back from the main process.
	 */
	it.skipIf(Boolean(PACKAGED_EXECUTABLE))('clears DB bot-manager cookies through the preload bridge', async () => {
		if (!desktop) throw new Error('cookie reset test requires the source launcher')
		await desktop.evaluate(async ({ session }) => {
			await session.defaultSession.cookies.set({
				url: 'https://int.bahn.de/',
				name: '_abck',
				value: 'blocked-verdict',
				domain: '.bahn.de',
				path: '/',
				secure: true,
				expirationDate: Math.floor(Date.now() / 1000) + 31_536_000,
			})
		})
		const seeded = await desktop.evaluate(({ session }) =>
			session.defaultSession.cookies.get({ domain: 'bahn.de' }),
		)
		expect(seeded.map(cookie => cookie.name)).toContain('_abck')

		await page.evaluate(() => window.bahnsparerDesktop?.clearCookies?.())

		const remaining = await desktop.evaluate(({ session }) =>
			session.defaultSession.cookies.get({ domain: 'bahn.de' }),
		)
		expect(remaining).toEqual([])
	})

	it.skipIf(Boolean(PACKAGED_EXECUTABLE))('locks down the Electron main process and renderer', async () => {
		if (!desktop) throw new Error('Electron main-process test requires the source launcher')
		const preferences = await desktop.evaluate(({ BrowserWindow }) =>
			(BrowserWindow.getAllWindows()[0]?.webContents as InspectableWebContents | undefined)
				?.getLastWebPreferences(),
		)
		const devToolsOpened = await desktop.evaluate(async ({ BrowserWindow }) => {
			const contents = BrowserWindow.getAllWindows()[0]?.webContents
			if (!contents) return true
			return await new Promise<boolean>(resolveOpened => {
				const timeout = setTimeout(() => resolveOpened(contents.isDevToolsOpened()), 1_000)
				contents.once('devtools-opened', () => {
					clearTimeout(timeout)
					resolveOpened(true)
				})
				contents.openDevTools()
			})
		})
		expect(preferences).toMatchObject({
			contextIsolation: true,
			nodeIntegration: false,
			sandbox: true,
		})
		expect(devToolsOpened).toBe(false)
		expect(await desktop.evaluate(({ app }) => app.isPackaged)).toBe(false)
	})

	it.skipIf(Boolean(PACKAGED_EXECUTABLE))(
		'prepares seller checkout in an isolated hidden window with authenticated messages and cleanup',
		async () => {
			if (!desktop) throw new Error('seller checkout test requires the source launcher')
			await desktop.evaluate(({ app }) => {
				const handler = (checkoutSession: Session) => {
					let mavLoads = 0
					checkoutSession.protocol.handle('https', async request => {
						const url = new URL(request.url)
						if (url.hostname !== 'jegy.mav.hu' && url.hostname !== 'www.cd.cz') {
							return new Response('blocked', { status: 451 })
						}
						if (url.pathname === '/bejelentkezes') await new Promise(resolve => setTimeout(resolve, 400))
						if (url.hostname === 'jegy.mav.hu' && url.pathname === '/' && mavLoads++ === 0) {
							return new Response('<!doctype html><script>location.replace("/")</script>', {
								headers: { 'Content-Type': 'text/html; charset=utf-8' },
							})
						}
						return new Response('<!doctype html><html><body>Checkout fixture</body></html>', {
							headers: { 'Content-Type': 'text/html; charset=utf-8' },
						})
					})
				}
				const checkoutGlobal = globalThis as typeof globalThis & {
					__bahnsparerCheckoutSessionHandler?: typeof handler
				}
				checkoutGlobal.__bahnsparerCheckoutSessionHandler = handler
				app.on('session-created', handler)
			})

			type CheckoutBridge = {
				openWebView: (options: {
					url: string
					hidden: boolean
					persistWebViewData: boolean
					openBlankTargetInWebView: boolean
				}) => Promise<{ id: string }>
				executeScript: (options: { id: string, code: string }) => Promise<void>
				show: (options: { id: string }) => Promise<void>
				close: (options: { id: string }) => Promise<void>
				onEvent: (listener: (event: unknown) => void) => void
			}
			const opened = await page.evaluate(async () => {
				const checkoutGlobal = window as unknown as typeof window & {
					bahnsparerDesktop?: { sellerCheckout?: CheckoutBridge }
					__sellerCheckoutEvents?: unknown[]
				}
				const checkout = checkoutGlobal.bahnsparerDesktop?.sellerCheckout
				if (!checkout) throw new Error('seller checkout bridge missing')
				checkoutGlobal.__sellerCheckoutEvents = []
				checkout.onEvent(event => checkoutGlobal.__sellerCheckoutEvents?.push(event))
				return checkout.openWebView({
					url: 'https://jegy.mav.hu/',
					hidden: true,
					persistWebViewData: true,
					openBlankTargetInWebView: true,
				})
			})
			expect(opened.id).toMatch(/^[a-f0-9]{32}$/)

			const hidden = await desktop.evaluate(async ({ BrowserWindow, session }) => {
				const child = BrowserWindow.getAllWindows().find(candidate =>
					new URL(candidate.webContents.getURL()).hostname === 'jegy.mav.hu')
				if (!child) throw new Error('checkout window missing')
				const devToolsOpened = await new Promise<boolean>(resolveOpened => {
					const timeout = setTimeout(() => resolveOpened(child.webContents.isDevToolsOpened()), 250)
					child.webContents.once('devtools-opened', () => {
						clearTimeout(timeout)
						resolveOpened(true)
					})
					child.webContents.openDevTools()
				})
				return {
					visible: child.isVisible(),
					devToolsOpened,
					parented: child.getParentWindow() === BrowserWindow.getAllWindows().find(candidate =>
						candidate.webContents.getURL() === 'app://bahnsparer/'),
					isolated: child.webContents.session !== session.defaultSession,
					storagePath: child.webContents.session.storagePath,
					preferences: (child.webContents as InspectableWebContents).getLastWebPreferences(),
					globals: await child.webContents.executeJavaScript(`({
						requireType:typeof globalThis.require,
						mobileAppType:typeof globalThis.mobileApp,
						bridge:Object.keys(globalThis.bahnsparerCheckoutMessage||{})
					})`),
				}
			})
			expect(hidden).toMatchObject({
				visible: false,
				devToolsOpened: false,
				parented: true,
				isolated: true,
				storagePath: null,
				preferences: {
					contextIsolation: true,
					nodeIntegration: false,
					sandbox: true,
					webSecurity: true,
				},
				globals: {
					requireType: 'undefined',
					mobileAppType: 'undefined',
					bridge: ['postMessage'],
				},
			})

			await desktop.evaluate(async ({ BrowserWindow }) => {
				const child = BrowserWindow.getAllWindows().find(candidate =>
					new URL(candidate.webContents.getURL()).hostname === 'jegy.mav.hu')
				await child?.webContents.executeJavaScript(`
					globalThis.bahnsparerCheckoutMessage.postMessage(
						'${'c'.repeat(64)}',
						{detail:{kind:'bahnsparer-seller-ready',providerId:'mav'}}
					)
				`)
			})
			await page.waitForTimeout(50)
			expect(await page.evaluate(() => {
				const checkoutGlobal = window as unknown as { __sellerCheckoutEvents?: unknown[] }
				return checkoutGlobal.__sellerCheckoutEvents?.filter(event =>
					typeof event === 'object' && event !== null &&
					(event as { type?: string }).type === 'messageFromWebview').length
			})).toBe(0)
			await desktop.evaluate(({ BrowserWindow }) => {
				const child = BrowserWindow.getAllWindows().find(candidate =>
					new URL(candidate.webContents.getURL()).hostname === 'jegy.mav.hu')
				void child?.loadURL(
					'https://jegy.mav.hu/bejelentkezes' +
					'?ticketPurchaseInProgress=true&redirect=%2Fjegy%2Fajanlatok%3Fstep%3D5',
				)
			})
			await expect.poll(() => desktop!.evaluate(({ BrowserWindow }) =>
				BrowserWindow.getAllWindows().some(child => child.webContents.getURL().startsWith('https://jegy.mav.hu/') &&
					child.webContents.isLoadingMainFrame()),
			)).toBe(true)
			await page.evaluate(async id => {
				const checkoutGlobal = window as typeof window & {
					bahnsparerDesktop?: { sellerCheckout?: CheckoutBridge }
				}
				const bridge = checkoutGlobal.bahnsparerDesktop?.sellerCheckout
				if (!bridge) throw new Error('seller checkout bridge missing')
				await bridge.executeScript({ id, code: 'globalThis.__prematureCheckoutExecuted = true' })
			}, opened.id)
			await expect.poll(() => desktop!.evaluate(({ BrowserWindow }) =>
				BrowserWindow.getAllWindows().some(child => child.webContents.getURL().includes('/bejelentkezes') &&
					!child.webContents.isLoadingMainFrame()),
			)).toBe(true)
			expect(await desktop.evaluate(async ({ BrowserWindow }) => {
				const child = BrowserWindow.getAllWindows().find(candidate => candidate.webContents.getURL().includes('/bejelentkezes'))
				return child?.webContents.executeJavaScript('globalThis.__prematureCheckoutExecuted === true')
			})).toBe(false)

			await page.evaluate(async id => {
				const checkoutGlobal = window as unknown as typeof window & {
					bahnsparerDesktop?: { sellerCheckout?: CheckoutBridge }
				}
				await checkoutGlobal.bahnsparerDesktop?.sellerCheckout?.executeScript({
					id,
					code: `localStorage.setItem('checkout-secret','discard-me');
						window.mobileApp.postMessage({detail:{kind:'bahnsparer-seller-ready',providerId:'mav'}});
						window.mobileApp.postMessage({detail:{kind:'bahnsparer-seller-ready',providerId:'mav'}});`,
				})
			}, opened.id)
			await expect.poll(async () => page.evaluate(() => {
				const checkoutGlobal = window as unknown as { __sellerCheckoutEvents?: unknown[] }
				return checkoutGlobal.__sellerCheckoutEvents?.filter(event =>
					typeof event === 'object' && event !== null &&
					(event as { type?: string }).type === 'messageFromWebview').length
			})).toBe(1)

			await expect(page.evaluate(async id => {
				const checkoutGlobal = window as unknown as typeof window & {
					bahnsparerDesktop?: { sellerCheckout?: CheckoutBridge }
				}
				await checkoutGlobal.bahnsparerDesktop?.sellerCheckout?.executeScript({
					id, code: 'x'.repeat(256 * 1024 + 1),
				})
			}, opened.id)).rejects.toThrow(/invalid seller checkout script/)

			await page.evaluate(async id => {
				const checkoutGlobal = window as unknown as typeof window & {
					bahnsparerDesktop?: { sellerCheckout?: CheckoutBridge }
				}
				await checkoutGlobal.bahnsparerDesktop?.sellerCheckout?.show({ id })
			}, opened.id)
			expect(await desktop.evaluate(({ BrowserWindow }) =>
				BrowserWindow.getAllWindows().find(candidate =>
					new URL(candidate.webContents.getURL()).hostname === 'jegy.mav.hu')?.isVisible(),
			)).toBe(true)

			await page.evaluate(async id => {
				const checkoutGlobal = window as unknown as typeof window & {
					bahnsparerDesktop?: { sellerCheckout?: CheckoutBridge }
				}
				await checkoutGlobal.bahnsparerDesktop?.sellerCheckout?.close({ id })
			}, opened.id)
			expect(await desktop.evaluate(({ BrowserWindow }) =>
				BrowserWindow.getAllWindows().map(candidate => candidate.webContents.getURL()),
			)).toEqual(['app://bahnsparer/'])

			const untrusted = await desktop.evaluate(async ({ BrowserWindow, app }) => {
				const window = new BrowserWindow({
					show: false,
					webPreferences: {
						contextIsolation: true,
						nodeIntegration: false,
						sandbox: true,
						preload: `${app.getAppPath()}/desktop-dist/preload.cjs`,
					},
				})
				try {
					await window.loadURL('data:text/html,<html><body>untrusted</body></html>')
					return await window.webContents.executeJavaScript(`
						globalThis.bahnsparerDesktop.sellerCheckout.openWebView({
							url:'https://jegy.mav.hu/',hidden:true,persistWebViewData:true,
							openBlankTargetInWebView:true
						}).then(()=>'accepted',error=>String(error&&error.message||error))
					`)
				} finally {
					window.destroy()
				}
			})
			expect(untrusted).toMatch(/untrusted seller checkout IPC sender/)

			await desktop.evaluate(({ app }) => {
				const checkoutGlobal = globalThis as typeof globalThis & {
					__bahnsparerCheckoutSessionHandler?: (checkoutSession: Session) => void
				}
				const handler = checkoutGlobal.__bahnsparerCheckoutSessionHandler
				if (handler) app.removeListener('session-created', handler)
				delete checkoutGlobal.__bahnsparerCheckoutSessionHandler
			})
		},
	)

	it('navigates through the real desktop window', async () => {
		const skip = page.getByRole('button', { name: '\u00dcberspringen' })
		if (await skip.isVisible()) await skip.click()
		const before = await page.getByRole('tablist', { name: 'Bereiche' }).ariaSnapshot({ timeout: 5_000 })
		expect(before).toContain('Preise')
		await page.getByRole('tab', { name: 'Profil' }).click({ timeout: 5_000 })
		await page.getByRole('heading', { name: 'Darstellung' }).waitFor({ timeout: 5_000 })
		const after = await page.getByRole('heading', { name: 'Darstellung' }).ariaSnapshot({ timeout: 5_000 })
		expect(after).toContain('Darstellung')
		expect(pageErrors).toEqual([])
	})
})

const waitForDevToolsEndpoint = async (
	profile: string,
	child: ChildProcessWithoutNullStreams,
): Promise<string> => {
	let stderr = ''
	let exitCode: number | null = null
	child.stderr.on('data', chunk => {
		stderr += chunk.toString()
	})
	child.once('exit', code => {
		exitCode = code
	})
	const activePortFile = join(profile, 'DevToolsActivePort')
	const deadline = Date.now() + PACKAGED_DEVTOOLS_TIMEOUT_MS
	while (Date.now() < deadline) {
		try {
			const [port] = (await readFile(activePortFile, 'utf8')).trim().split(/\r?\n/)
			if (/^\d+$/.test(port)) return `http://127.0.0.1:${port}`
		} catch (error) {
			if (!isRetryableDevToolsEndpointError(error)) throw error
		}
		if (exitCode && process.platform !== 'darwin') {
			throw new Error(`packaged Electron exited before DevTools was ready (${exitCode}):\n${stderr}`)
		}
		await new Promise(resolveWait => setTimeout(resolveWait, 10))
	}
	throw new Error(`packaged Electron DevTools endpoint timed out:\n${stderr}`)
}
