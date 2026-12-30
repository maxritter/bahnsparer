import { useState } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { SettingsView, VersionSetting } from '../../src/components/SettingsView.js'
import { APP_STORE_REVIEW_URL, PLAY_STORE_URL, REVIEW_KEY } from '../../src/lib/app-review.js'
import type { BahnsparerDesktopBridge } from '../../src/lib/desktop.js'
import type { SyncSettingsProps } from '../../src/components/SyncSettings.js'
import { defaultSettings, type Settings } from '../../src/lib/settings.js'
import type { Traveller } from '../../src/lib/types.js'
import type { OperatorProvider } from '../../src/lib/operators.js'
import { choosePreference, THEME_KEY } from '../../src/lib/theme.js'

const { openShareSheet, shareApp, channel } = vi.hoisted(() => ({
	openShareSheet: vi.fn(async () => 'shared'),
	shareApp: vi.fn(() => ({ title: 'Bahnsparer', text: 'App', url: 'https://bahnsparer.de/#laden' })),
	channel: { value: 'unknown' as string },
}))

vi.mock('../../src/lib/share.js', () => ({
	openShareSheet,
	shareApp,
	shareButtonLabel: (outcome: string | null, idle: string, copied: string) =>
		outcome === 'copied' ? copied : outcome === 'unavailable' ? 'Teilen nicht möglich' : idle,
	socialShareLinks: (target: { text: string, url: string }) => [
		{ id: 'whatsapp', label: 'WhatsApp', href: `https://wa.me/?text=${encodeURIComponent(`${target.text}\n${target.url}`)}` },
		{ id: 'telegram', label: 'Telegram', href: 'https://t.me/share/url?url=x' },
		{ id: 'x', label: 'X', href: 'https://x.com/intent/post?text=x' },
		{ id: 'facebook', label: 'Facebook', href: 'https://www.facebook.com/sharer/sharer.php?u=x' },
	],
}))
vi.mock('../../src/lib/app-distribution.js', () => ({
	appDistribution: vi.fn(async () => channel.value),
}))

const FLIX: OperatorProvider = {
	id: 'flix',
	name: 'FlixTrain',
	serves: () => null,
	blocks: () => null,
	day: async () => [],
	bookingLink: () => ({ href: 'https://www.flixtrain.de/', precision: 'route-day' }),
}

const MAV: OperatorProvider = {
	...FLIX,
	id: 'mav',
	name: 'MÁV',
	role: 'journey-seller',
	surfaces: { dayList: true, calendar: false, background: false },
}

const TICKET_SELLERS = [
	{ id: 'pkp', name: 'PKP Intercity' },
	{ id: 'cd', name: 'ČD' },
]
const RESERVATION_PROVIDERS = [
	{ id: 'cd', name: 'ČD' },
	{ id: 'oebb-reservation', name: 'ÖBB' },
]

const NOW = new Date('2026-08-18T08:00:00.000Z').getTime()

const renderSettings = (over: {
	sync?: SyncSettingsProps
	platform?: 'android' | 'ios' | 'unsupported'
	state?: 'available' | 'restricted' | 'denied'
	permission?: 'granted' | 'denied' | 'prompt'
	onOpenGuide?: (anchor?: string) => void
	onRequestPermission?: () => void
	onOpenBackgroundSettings?: () => Promise<boolean>
	onResetAll?: () => void
	lastCheckedAt?: number | null
	vouchers?: Settings['defaults']['vouchers']
	backgroundTest?: { run: () => void, busy: boolean, report: { kind: 'ok' | 'warn', text: string } | null }
} = {}) => {
	render(
		<SettingsView
			settings={over.vouchers ? { ...defaultSettings(), defaults: { ...defaultSettings().defaults, vouchers: over.vouchers } } : defaultSettings()}
			sync={over.sync}
			permission={over.permission ?? 'granted'}
			background={{
				platform: over.platform ?? 'unsupported',
				state: over.platform ? (over.state ?? 'available') : 'unsupported',
				powerSaveMode: false,
			}}
			now={NOW}
			lastCheckedAt={over.lastCheckedAt ?? null}
			backgroundTest={over.backgroundTest}
			onChange={vi.fn()}
			onRequestPermission={over.onRequestPermission ?? vi.fn()}
			onOpenBackgroundSettings={over.onOpenBackgroundSettings ?? vi.fn(async () => true)}
			onResetAll={over.onResetAll ?? vi.fn()}
			onReplayTour={vi.fn()}
			onOpenGuide={over.onOpenGuide ?? vi.fn()}
		/>,
	)
}

/** Controlled like App.tsx owns settings; the latest value is readable below the view. */
const SettingsHarness = ({ initial = defaultSettings() }: { initial?: Settings }) => {
	const [settings, setSettings] = useState(initial)
	return (
		<>
		<SettingsView
			settings={settings}
			operators={[FLIX, MAV]}
			ticketSellers={TICKET_SELLERS}
			reservationProviders={RESERVATION_PROVIDERS}
			permission="granted"
			background={{ platform: 'unsupported', state: 'unsupported', powerSaveMode: false }}
			now={NOW}
			onChange={setSettings}
			onRequestPermission={vi.fn()}
			onOpenBackgroundSettings={vi.fn(async () => true)}
			onResetAll={vi.fn()}
			onReplayTour={vi.fn()}
			onOpenGuide={vi.fn()}
		/>
		<pre data-testid="settings">{JSON.stringify(settings)}</pre>
		</>
	)
}

const state = (): Settings => JSON.parse(screen.getByTestId('settings').textContent ?? '') as Settings
const defaults = (): Settings['defaults'] => state().defaults

/** The overview row that opens a sheet, found by its label. */
const row = (label: string): HTMLElement =>
	screen.getByRole('button', { name: new RegExp(`^${label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`) })
const rowValue = (label: string): string => row(label).querySelector('.caption')?.textContent ?? ''

/** A person is a row of chips; type and BahnCard open a list each (2026-09 design). */
const personChips = (sheet: HTMLElement, index: number): HTMLButtonElement[] =>
	[...within(sheet).getByRole('group', { name: `Person ${index}` }).querySelectorAll<HTMLButtonElement>('button[aria-haspopup]')]
const chooseType = async (user: ReturnType<typeof userEvent.setup>, sheet: HTMLElement, index: number, name: string): Promise<void> => {
	await user.click(personChips(sheet, index)[0])
	await user.click(within(sheet).getByRole('option', { name: new RegExp(`^${name}`) }))
}
const chooseCard = async (user: ReturnType<typeof userEvent.setup>, sheet: HTMLElement, index: number, name: string): Promise<void> => {
	await user.click(personChips(sheet, index)[1])
	await user.click(within(sheet).getByRole('option', { name }))
}
const openPanel = async (user: ReturnType<typeof userEvent.setup>, label: string): Promise<HTMLElement> => {
	await user.click(row(label))
	return screen.getByRole('dialog')
}

describe('what settings asks the user to decide', () => {
	it('groups appearance preferences into rows that open sheets', () => {
		render(<SettingsHarness />)
		const group = screen.getByRole('region', { name: 'Darstellung' })
		expect(within(group).getAllByRole('button').map(button => button.querySelector('strong')?.textContent))
			.toEqual(['Farbschema', 'Tagesansicht', 'Sprache'])
		expect(rowValue('Tagesansicht')).toBe('Kalender')
		expect(within(group).queryByRole('button', { name: 'Hell' })).toBeNull()
	})

	it('applies the day view immediately and retains it after closing its sheet', async () => {
		const user = userEvent.setup()
		const initial = defaultSettings()
		render(<SettingsHarness initial={initial} />)
		const sheet = await openPanel(user, 'Tagesansicht')
		expect(within(sheet).getByRole('button', { name: 'Kalender' }).getAttribute('aria-pressed')).toBe('true')
		await user.click(within(sheet).getByRole('button', { name: 'Liste' }))
		expect(state().dayView).toBe('list')
		expect(defaults()).toEqual(initial.defaults)
		expect(screen.getByRole('dialog')).toBe(sheet)
		await user.click(within(sheet).getByRole('button', { name: 'Fertig' }))
		expect(screen.queryByRole('dialog')).toBeNull()
		expect(rowValue('Tagesansicht')).toBe('Liste')
		const reopened = await openPanel(user, 'Tagesansicht')
		expect(within(reopened).getByRole('button', { name: 'Liste' }).getAttribute('aria-pressed')).toBe('true')
		await user.click(within(reopened).getByRole('button', { name: 'Kalender' }))
		expect(state().dayView).toBe('calendar')
	})

	it('keeps the theme row current through sheet and external changes', async () => {
		const user = userEvent.setup()
		localStorage.setItem(THEME_KEY, 'system')
		render(<SettingsHarness />)
		expect(rowValue('Farbschema')).toBe('System')
		const sheet = await openPanel(user, 'Farbschema')
		await user.click(within(sheet).getByRole('button', { name: 'Dunkel' }))
		expect(localStorage.getItem(THEME_KEY)).toBe('dark')
		expect(document.documentElement.dataset.theme).toBe('dark')
		expect(rowValue('Farbschema')).toBe('Dunkel')
		await user.click(within(sheet).getByRole('button', { name: 'Fertig' }))
		act(() => choosePreference('system'))
		expect(rowValue('Farbschema')).toBe('System')
		const reopened = await openPanel(user, 'Farbschema')
		expect(within(reopened).getByRole('button', { name: 'System' }).getAttribute('aria-pressed')).toBe('true')
		expect(within(reopened).getByText('Folgt der Einstellung deines Ger\u00e4ts.')).toBeTruthy()
	})

	// The feedback that drove this: the screen asked for a cache lifetime in
	// minutes and a days-per-background-run budget. Neither is answerable without
	// knowing how DB rate-limits, and the honest answer never varied.
	it('no longer asks about the cache or the background request budget', () => {
		renderSettings()
		expect(screen.queryByText(/zwischenspeicher/i)).toBeNull()
		expect(screen.queryByText(/Hintergrund-Durchlauf/)).toBeNull()
		expect(screen.queryByText(/Abfragen pro Stunde/)).toBeNull()
	})

	it('still asks the things a traveller has an opinion about', async () => {
		const user = userEvent.setup()
		renderSettings()
		expect(screen.getByRole('heading', { name: 'Darstellung' })).toBeTruthy()
		expect(row('Sprache')).toBeTruthy()
		expect(row('Alle lokalen Daten löschen')).toBeTruthy()
		const sheet = await openPanel(user, 'Reisende & Klasse')
		expect(within(sheet).getByRole('button', { name: '1. Klasse' })).toBeTruthy()
		expect(within(sheet).getByRole('checkbox', { name: 'D-Ticket vorhanden für Person 1' })).toBeTruthy()
		expect(within(sheet).getByRole('group', { name: 'Person 1' })).toBeTruthy()
		expect(within(sheet).queryByRole('button', { name: /ändern$/ })).toBeNull()
	})

	it('changes the language from the Darstellung group', async () => {
		const user = userEvent.setup()
		render(<SettingsHarness />)

		const sheet = await openPanel(user, 'Sprache')
		await user.click(within(sheet).getByRole('button', { name: 'English' }))
		expect(state().language).toBe('en')
	})

	// PR1 (2026-08 redesign): every group is one row that names its current
	// value, so the standards are visible without opening anything. There is
	// no Zeitraum setting: a search always opens on one week.
	it('presents every search default as a row with its current value', () => {
		render(<SettingsHarness />)

		expect(rowValue('Reisende & Klasse')).toBe('1 Erwachsener · 2. Klasse · 1. Klasse im Vergleich')
		expect(rowValue('Standardfilter')).toBe('Umweg bis 1 h')
		expect(rowValue('Weitere Anbieter')).toBe('alle aktiv')
		// The value alone, like its neighbours - never a pointer to another place.
		expect(rowValue('Züge & Umstiege')).toBe('alle')
		// The fare ladder loads on demand; Profil must not offer a prefetch knob.
		expect(screen.queryByRole('checkbox', { name: /Tarife/ })).toBeNull()
		expect(screen.queryByText('Zeitraum')).toBeNull()
		expect(screen.queryByText('Suchzeitraum')).toBeNull()
		// The rows above the sheets they open: the search's own defaults before the providers.
		expect(row('Standardfilter').compareDocumentPosition(row('Weitere Anbieter')) & Node.DOCUMENT_POSITION_FOLLOWING)
			.toBeTruthy()
		expect(screen.queryByRole('dialog')).toBeNull()
	})

	it('names only the active filters, never a factory-setting mark', async () => {
		const user = userEvent.setup()
		render(<SettingsHarness />)

		const sheet = await openPanel(user, 'Standardfilter')
		await user.click(within(sheet).getByRole('checkbox', { name: 'Ohne Bus und SEV' }))
		expect(rowValue('Standardfilter')).toBe('Umweg bis 1 h · ohne Bus und SEV')

		await user.click(within(sheet).getByRole('checkbox', { name: 'Ohne Bus und SEV' }))
		expect(rowValue('Standardfilter')).toBe('Umweg bis 1 h')

		await user.click(within(within(sheet).getByRole('group', { name: 'Fahrt über Mitternacht' })).getByRole('button', { name: 'egal' }))
		expect(rowValue('Standardfilter')).toBe('Umweg bis 1 h')
	})

	it('switches a provider off inside Weitere Anbieter and counts it on the row', async () => {
		const user = userEvent.setup()
		render(<SettingsHarness />)

		const sheet = await openPanel(user, 'Weitere Anbieter')
		const group = within(sheet).getByRole('group', { name: 'Im Suchvergleich' })
		const flix = within(group).getByRole('checkbox', { name: 'FlixTrain' }) as HTMLInputElement
		expect(flix.checked).toBe(true)
		await user.click(flix)
		expect(flix.checked).toBe(false)
		expect(rowValue('Weitere Anbieter')).toBe('5 von 6 aktiv')
	})

	it('switches an independent foreign journey source without changing train operators', async () => {
		const user = userEvent.setup()
		render(<SettingsHarness />)

		const sheet = await openPanel(user, 'Weitere Anbieter')
		const group = within(sheet).getByRole('group', { name: 'Eigenständige Auslandssuche' })
		const mav = within(group).getByRole('checkbox', { name: 'MÁV' }) as HTMLInputElement
		expect(mav.checked).toBe(true)
		await user.click(mav)
		expect(mav.checked).toBe(false)
		const flix = within(within(sheet).getByRole('group', { name: 'Im Suchvergleich' }))
			.getByRole('checkbox', { name: 'FlixTrain' }) as HTMLInputElement
		expect(flix.checked).toBe(true)
	})

	it('separates automatic sellers from operators whose trains can be hidden', async () => {
		const user = userEvent.setup()
		render(<SettingsHarness />)

		const sheet = await openPanel(user, 'Weitere Anbieter')
		const tickets = within(sheet).getByRole('group', { name: 'Ticket-Shops beim Buchen' })
		const reservations = within(sheet).getByRole('group', { name: 'Sitzplatz-Reservierung' })
		expect(within(sheet).getByText(/Nur vollständige Preise können die DB-Wahl ersetzen/)).toBeTruthy()
		const pkp = within(tickets).getByRole('checkbox', { name: 'PKP Intercity' }) as HTMLInputElement
		const cdSeat = within(reservations).getByRole('checkbox', { name: 'ČD' }) as HTMLInputElement
		expect(pkp.checked).toBe(true)
		expect(cdSeat.checked).toBe(true)
		await user.click(pkp)
		expect(pkp.checked).toBe(false)
		expect(cdSeat.checked).toBe(true)
		expect(rowValue('Weitere Anbieter')).toBe('5 von 6 aktiv')
	})

	it('counts cards, tickets and the bicycle into the Reisende & Klasse row', async () => {
		const user = userEvent.setup()
		render(<SettingsHarness />)

		const sheet = await openPanel(user, 'Reisende & Klasse')
		await chooseCard(user, sheet, 1, 'BahnCard 25, 2. Kl.')
		await user.click(within(sheet).getByRole('checkbox', { name: 'D-Ticket vorhanden für Person 1' }))
		await user.click(within(sheet).getByRole('checkbox', { name: 'Fahrradmitnahme als Standard' }))
		expect(rowValue('Reisende & Klasse'))
			.toBe('1 Erwachsener · BC 25 · D-Ticket · Fahrrad · 2. Klasse · 1. Klasse im Vergleich')

		await user.click(within(sheet).getByRole('button', { name: 'Person hinzufügen' }))
		expect(rowValue('Reisende & Klasse'))
			.toBe('2 Erwachsene · 1 mit BC 25 · 1 mit D-Ticket · Fahrrad · 2. Klasse · 1. Klasse im Vergleich')
	})

	it('keeps technical source and optional-account explanations out of the profile', () => {
		renderSettings()
		expect(screen.queryByText(/Timetables API/)).toBeNull()
		expect(screen.queryByText(/Bahnsparer-Konto/)).toBeNull()
	})

	it('offers a native app recommendation in the support section', async () => {
		const user = userEvent.setup()
		renderSettings()
		await user.click(screen.getByRole('button', { name: 'Bahnsparer empfehlen' }))
		expect(shareApp).toHaveBeenCalledOnce()
		expect(openShareSheet).toHaveBeenCalledWith(expect.objectContaining({ title: 'Bahnsparer' }))
	})

	it('surfaces a share failure instead of leaving a dead button', async () => {
		openShareSheet.mockResolvedValueOnce('unavailable')
		const user = userEvent.setup()
		renderSettings()
		await user.click(screen.getByRole('button', { name: 'Bahnsparer empfehlen' }))
		expect(screen.getByRole('button', { name: 'Teilen nicht möglich' })).toBeTruthy()
	})

	it('links the App Store review form on an App Store install', async () => {
		channel.value = 'ios-appstore'
		localStorage.removeItem(REVIEW_KEY)
		renderSettings()
		const rate = await screen.findByRole('link', { name: /Bahnsparer bewerten/ })
		expect(rate.getAttribute('href')).toBe(APP_STORE_REVIEW_URL)
		expect(screen.getByRole('region', { name: 'Bahnsparer unterstützen' }).textContent).toContain('Jede Bewertung hilft.')
		fireEvent.click(rate)
		// A used entry retires the automatic invitation.
		await vi.waitFor(() => {
			const raw = localStorage.getItem(REVIEW_KEY)
			expect(raw === null ? null : (JSON.parse(raw) as { promptedAt: number | null }).promptedAt).not.toBeNull()
		})
	})

	it('links the Play listing on a Play install', async () => {
		channel.value = 'android-play'
		renderSettings()
		const rate = await screen.findByRole('link', { name: /Bahnsparer bewerten/ })
		expect(rate.getAttribute('href')).toBe(PLAY_STORE_URL)
	})

	it.each(['ios-testflight', 'android-apk', 'unknown'])(
		'offers no rating entry where no store can take one: %s', async value => {
			channel.value = value
			renderSettings()
			await screen.findByText('Handbuch')
			expect(screen.queryByText(/Bahnsparer bewerten/)).toBeNull()
		},
	)

	it('shows the installed build without an update action', () => {
		render(<VersionSetting build="1.8.0+50" />)
		expect(screen.getByText('1.8.0+50')).toBeTruthy()
		expect(screen.queryByRole('link')).toBeNull()
		expect(screen.queryByText(/Update|verfügbar/)).toBeNull()
	})

	// PR1: the independence statement lives once, at the end of Profil, with the
	// developer credit; the price truth is not dropped with the redesign.
	it('states independence, the price truth and the developer credit once at the end', () => {
		renderSettings()
		const footer = document.querySelector('.profile-footer')
		expect(footer?.textContent).toMatch(/unabhängig von der Deutschen Bahn/i)
		expect(footer?.textContent).toContain('Preise unverbindlich')
		expect(footer?.textContent).toContain('Entwickelt von ')
		expect(screen.getAllByText(/unabhängig von der Deutschen Bahn/i)).toHaveLength(1)
	})
})

describe('the desktop profile', () => {
	beforeEach(() => {
		channel.value = 'unknown'
		window.bahnsparerDesktop = { request: vi.fn() } as unknown as BahnsparerDesktopBridge
	})
	afterEach(() => {
		delete window.bahnsparerDesktop
	})

	it('offers both store pages directly in the support area', () => {
		renderSettings()
		expect(screen.getByRole('link', { name: /App\sStore/ }).getAttribute('href')).toBe(APP_STORE_REVIEW_URL)
		expect(screen.getByRole('link', { name: /Play\sStore/ }).getAttribute('href')).toBe(PLAY_STORE_URL)
	})

	it('offers the social networks beside the copy action', async () => {
		const user = userEvent.setup()
		renderSettings()
		await user.click(await screen.findByRole('button', { name: 'Bahnsparer empfehlen' }))
		expect(screen.getByRole('link', { name: 'WhatsApp' }).getAttribute('href')).toContain('https://wa.me/')
		expect(screen.getByRole('link', { name: 'Telegram' })).toBeTruthy()
		expect(screen.getByRole('link', { name: 'X' })).toBeTruthy()
		expect(screen.getByRole('link', { name: 'Facebook' })).toBeTruthy()
		// The copy action stays, so a traveller without those networks is not stranded.
		await user.click(screen.getByRole('button', { name: 'Link kopieren' }))
		expect(openShareSheet).toHaveBeenCalledWith(expect.objectContaining({ title: 'Bahnsparer' }))
	})
})

describe('deleting all local data', () => {
	it('confirms inline and only then resets', async () => {
		const user = userEvent.setup()
		const onResetAll = vi.fn()
		renderSettings({ onResetAll })

		expect(screen.queryByRole('button', { name: 'Wirklich alles löschen' })).toBeNull()
		await user.click(row('Alle lokalen Daten löschen'))
		expect(onResetAll).not.toHaveBeenCalled()
		await user.click(screen.getByRole('button', { name: 'Abbrechen' }))
		expect(screen.queryByRole('button', { name: 'Wirklich alles löschen' })).toBeNull()
		expect(onResetAll).not.toHaveBeenCalled()

		await user.click(row('Alle lokalen Daten löschen'))
		await user.click(screen.getByRole('button', { name: 'Wirklich alles löschen' }))
		expect(onResetAll).toHaveBeenCalledOnce()
		expect(screen.queryByRole('button', { name: 'Wirklich alles löschen' })).toBeNull()
	})
})

describe('notifications and background checks', () => {
	it('names the platforms on the web instead of promising checks', () => {
		renderSettings()
		expect(screen.getByText(/gibt es auf Android und iOS/)).toBeTruthy()
		expect(screen.queryByText(/Hintergrundnutzung/)).toBeNull()
		expect(screen.queryByRole('button', { name: /^Mitteilungen/ })).toBeNull()
	})

	it('shows the granted state with the last background check on the overview', () => {
		renderSettings({ platform: 'android', lastCheckedAt: NOW - 12 * 60_000 })
		expect(rowValue('Mitteilungen')).toBe('erlaubt')
		expect(rowValue('Prüfung im Hintergrund')).toBe('uneingeschränkt · zuletzt vor 12 min')
		expect(document.querySelectorAll('.status-dot.is-ok')).toHaveLength(2)
	})

	it('never invents a check that has not happened', () => {
		renderSettings({ platform: 'ios', lastCheckedAt: null })
		expect(rowValue('Aktualisierung im Hintergrund')).toBe('aktiv · noch nicht geprüft')
	})

	// PR3: the two things a phone can get wrong, as two cards with one repair
	// action each. Android pauses apps that go unopened, which silently stops
	// every price check; the app cannot switch that off, so it names the
	// switches and sends anyone who needs the walkthrough to the handbook.
	it('offers one repair action per problem on Android', async () => {
		const user = userEvent.setup()
		const onOpenGuide = vi.fn()
		const onOpenBackgroundSettings = vi.fn(async () => true)
		const run = vi.fn()
		renderSettings({
			platform: 'android', state: 'restricted', permission: 'denied', onOpenGuide, onOpenBackgroundSettings,
			backgroundTest: { run, busy: false, report: null },
		})
		expect(rowValue('Mitteilungen')).toBe('abgelehnt')
		expect(document.querySelectorAll('.status-dot.is-ok')).toHaveLength(0)

		const sheet = await openPanel(user, 'Mitteilungen')
		expect(within(sheet).getByText(/Keine Preis- oder Verspätungsmitteilungen/)).toBeTruthy()
		await user.click(within(sheet).getByRole('button', { name: 'In den Systemeinstellungen erlauben' }))
		expect(onOpenBackgroundSettings).toHaveBeenCalledOnce()

		expect(within(sheet).getByText(/Akku-Optimierung stoppt die Prüfung im Hintergrund/)).toBeTruthy()
		await user.click(within(sheet).getByRole('button', { name: 'Akku-Einstellungen öffnen' }))
		expect(onOpenBackgroundSettings).toHaveBeenCalledTimes(2)
		await user.click(within(sheet).getByRole('button', { name: 'Prüfung testen' }))
		expect(run).toHaveBeenCalledOnce()
		await user.click(within(sheet).getByRole('button', { name: 'Im Handbuch nachlesen' }))
		expect(onOpenGuide).toHaveBeenCalledWith('keine-mitteilung')
		expect(within(sheet).getByText(/Mindestens alle 15 Minuten, wenn das System es zulässt/)).toBeTruthy()
		for (const paragraph of [...sheet.querySelectorAll('p')]) {
			expect(paragraph.textContent?.trim().length ?? 0).toBeLessThanOrEqual(95)
		}
	})

	it('asks for permission directly while the system dialog is still open', async () => {
		const user = userEvent.setup()
		const onRequestPermission = vi.fn()
		renderSettings({ platform: 'android', permission: 'prompt', onRequestPermission })
		const sheet = await openPanel(user, 'Mitteilungen')
		await user.click(within(sheet).getByRole('button', { name: 'Benachrichtigungen erlauben' }))
		expect(onRequestPermission).toHaveBeenCalledOnce()
		expect(within(sheet).queryByRole('button', { name: 'In den Systemeinstellungen erlauben' })).toBeNull()
	})

	it('reports the outcome of a background test where it was started', async () => {
		const user = userEvent.setup()
		renderSettings({
			platform: 'ios',
			backgroundTest: { run: vi.fn(), busy: false, report: { kind: 'ok', text: 'Die Hintergrundprüfung funktioniert auf diesem Gerät.' } },
		})
		const sheet = await openPanel(user, 'Mitteilungen')
		expect(within(sheet).getByText('Die Hintergrundprüfung funktioniert auf diesem Gerät.')).toBeTruthy()
		expect(within(sheet).getByRole('button', { name: 'Systemeinstellungen öffnen' })).toBeTruthy()
		expect(within(sheet).getAllByText('Aktualisierung im Hintergrund').length).toBeGreaterThan(0)
	})
})

describe('the version the screen names', () => {
	// A desktop feedback mail said "Version: unbekannt" while its own user agent
	// carried Bahnsparer/1.4.0 (tester report, 2026-08-20). No native build
	// answers in Electron, so the user-agent version is the fallback.
	it('falls back to the desktop user-agent version when no native build answers', async () => {
		const agent = Object.getOwnPropertyDescriptor(window.navigator, 'userAgent')
		Object.defineProperty(window.navigator, 'userAgent', {
			value: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko)'
				+ ' Bahnsparer/1.4.0 Chrome/150.0.7871.224 Electron/43.4.0 Safari/537.36',
			configurable: true,
		})
		try {
			renderSettings()
			expect(await screen.findByText('1.4.0')).toBeTruthy()
			const feedback = screen.getByRole('link', { name: /^Feedback senden/ })
			expect(feedback.getAttribute('href')).toContain(encodeURIComponent('Version: 1.4.0'))
		} finally {
			if (agent) Object.defineProperty(window.navigator, 'userAgent', agent)
			else Reflect.deleteProperty(window.navigator, 'userAgent')
		}
	})
})

describe('every search default writes its Settings field', () => {
	const adult = (over: Partial<Traveller> = {}): Traveller =>
		({ type: 'ERWACHSENER', bahncard: null, deutschlandTicket: false, ...over })

	it('Standardklasse writes defaults.firstClass and hides the comparison switch in 1. Klasse', async () => {
		const user = userEvent.setup()
		render(<SettingsHarness />)
		const sheet = await openPanel(user, 'Reisende & Klasse')
		expect(defaults().firstClass).toBe(false)

		await user.click(within(sheet).getByRole('button', { name: '1. Klasse' }))
		expect(defaults().firstClass).toBe(true)
		expect(defaults().compareFirstClass).toBe(true)
		expect(within(sheet).getByRole('button', { name: '1. Klasse' }).getAttribute('aria-pressed')).toBe('true')
		expect(within(sheet).queryByRole('checkbox', { name: /1\. Klasse im Vergleich zeigen/ })).toBeNull()
		expect(rowValue('Reisende & Klasse')).toBe('1 Erwachsener · 1. Klasse')

		await user.click(within(sheet).getByRole('button', { name: '2. Klasse' }))
		expect(defaults().firstClass).toBe(false)
		expect(within(sheet).getByRole('button', { name: '2. Klasse' }).getAttribute('aria-pressed')).toBe('true')
		expect(within(sheet).getByRole('checkbox', { name: /1\. Klasse im Vergleich zeigen/ })).toBeTruthy()
	})

	it('the comparison switch writes defaults.compareFirstClass in both directions', async () => {
		const user = userEvent.setup()
		render(<SettingsHarness />)
		const sheet = await openPanel(user, 'Reisende & Klasse')
		const comparison = () =>
			within(sheet).getByRole('checkbox', { name: /1\. Klasse im Vergleich zeigen/ }) as HTMLInputElement

		await user.click(comparison())
		expect(defaults().compareFirstClass).toBe(false)
		expect(defaults().firstClass).toBe(false)
		expect(comparison().checked).toBe(false)
		expect(rowValue('Reisende & Klasse')).toBe('1 Erwachsener · 2. Klasse')

		await user.click(comparison())
		expect(defaults().compareFirstClass).toBe(true)
		expect(comparison().checked).toBe(true)
	})

	it('desktop: DB-Gutscheine opens straight onto the voucher form, with no login cue', async () => {
		const user = userEvent.setup()
		renderSettings()
		expect(rowValue('DB-Gutscheine')).toBe('Gutscheine verwalten')
		expect(row('DB-Gutscheine').textContent).not.toMatch(/Verbinden/)
		expect(screen.queryByRole('button', { name: /^DB-Konto/ })).toBeNull()
		const sheet = await openPanel(user, 'DB-Gutscheine')
		expect(within(sheet).getByText('DB-Gutschein').closest('details')!.open).toBe(true)
		expect(within(sheet).getByLabelText('Gutscheinbetrag in Euro')).toBeTruthy()
		expect(screen.getAllByRole('dialog')).toHaveLength(1)
	})

	it('desktop: the static notification note follows the interactive groups; native keeps its order', () => {
		const order = (): string[] => [...document.querySelectorAll('.settings-group')]
			.map(group => group.querySelector('h2')?.textContent ?? '')
		renderSettings()
		const desktop = order()
		expect(desktop.indexOf('Benachrichtigungen')).toBeGreaterThan(desktop.indexOf('Darstellung'))
		expect(desktop.indexOf('Benachrichtigungen')).toBeGreaterThan(desktop.indexOf('Daten'))
		cleanup()
		renderSettings({ platform: 'android' })
		const native = order()
		expect(native.indexOf('Benachrichtigungen')).toBeLessThan(native.indexOf('Daten'))
		// The visual place comes from the shared `order` rule: the native group keeps it.
		expect(document.querySelector('.settings-group.is-system')).toBeTruthy()
		expect(document.querySelector('.settings-group.is-system-static')).toBeNull()
	})

	it.each(['android', 'ios'] as const)('offers iCloud only on iOS and signed-out vouchers: %s', async platform => {
		const user = userEvent.setup()
		const sync: SyncSettingsProps = {
			platform, iCloud: { enabled: false, phase: 'idle', lastSyncedAt: null, message: null },
			db: { phase: 'signedOut', identity: null, summary: null, message: null },
			onEnableICloud: vi.fn(), onRetryICloud: vi.fn(), onDbLogin: vi.fn(), onDbRefresh: vi.fn(), onDbLogout: vi.fn(),
		}
		renderSettings({ platform, sync })
		expect(screen.queryByRole('button', { name: /^iCloud-Sync/ }) !== null).toBe(platform === 'ios')
		expect(row('DB-Konto & Gutscheine').textContent).toMatch(/Nicht verbunden|nicht verbunden/)
		const sheet = await openPanel(user, 'DB-Konto & Gutscheine')
		await user.click(within(sheet).getByText('DB-Gutschein').closest('summary')!)
		expect(within(sheet).getByLabelText('Gutscheinbetrag in Euro')).toBeTruthy()
		expect(within(sheet).getByRole('button', { name: 'Bei DB anmelden' })).toBeTruthy()
		expect(within(sheet).queryByRole('checkbox', { name: /^iCloud-Sync/ }) !== null).toBe(platform === 'ios')
	})

	it('native: the row counts stored vouchers when signed out, and preserves connected or error DB status alongside them', () => {
		const baseSync: SyncSettingsProps = {
			platform: 'android', iCloud: { enabled: false, phase: 'idle', lastSyncedAt: null, message: null },
			db: { phase: 'signedOut', identity: null, summary: null, message: null },
			onEnableICloud: vi.fn(), onRetryICloud: vi.fn(), onDbLogin: vi.fn(), onDbRefresh: vi.fn(), onDbLogout: vi.fn(),
		}
		const vouchers = [{ amount: 20, minimum: 49.99 }, { amount: 10, minimum: 29.99 }]
		renderSettings({ platform: 'android', sync: baseSync, vouchers })
		expect(rowValue('DB-Konto & Gutscheine')).toBe('2 Gutscheine gespeichert')
		expect(row('DB-Konto & Gutscheine').textContent).toMatch(/Verbinden/)
		cleanup()

		renderSettings({
			platform: 'android',
			sync: { ...baseSync, db: { phase: 'signedIn', identity: 'max@example.com', summary: null, message: null } },
			vouchers,
		})
		expect(rowValue('DB-Konto & Gutscheine')).toBe('max@example.com · verbunden · 2 Gutscheine gespeichert')
		cleanup()

		renderSettings({
			platform: 'android',
			sync: { ...baseSync, db: { phase: 'error', identity: null, summary: null, message: null } },
			vouchers: [vouchers[0]],
		})
		expect(rowValue('DB-Konto & Gutscheine')).toBe('Anmeldung fehlgeschlagen · 1 Gutschein gespeichert')
		cleanup()

		// Desktop shows the stored voucher count when present too.
		renderSettings({ vouchers })
		expect(rowValue('DB-Gutscheine')).toBe('2 Gutscheine gespeichert')
	})

	// mydealz request, 2026-09-08: the personal codes DB mails out.
	it('the DB-Gutscheine sheet adds and removes vouchers, largest first, and the row names them', async () => {
		const user = userEvent.setup()
		render(<SettingsHarness />)
		const sheet = await openPanel(user, 'DB-Gutscheine')
		const summary = within(sheet).getByText('DB-Gutschein').closest('summary')!
		expect(summary.textContent).toContain('keine')

		const add = within(sheet).getByRole('button', { name: 'Gutschein' })
		expect((add as HTMLButtonElement).disabled).toBe(true)
		await user.type(within(sheet).getByLabelText('Gutscheinbetrag in Euro'), '10')
		await user.type(within(sheet).getByLabelText('Mindestbestellwert in Euro'), '29,99')
		await user.click(add)
		expect(defaults().vouchers).toEqual([{ amount: 10, minimum: 29.99 }])

		await user.type(within(sheet).getByLabelText('Gutscheinbetrag in Euro'), '20')
		await user.type(within(sheet).getByLabelText('Mindestbestellwert in Euro'), '49.99')
		await user.click(within(sheet).getByRole('button', { name: 'Gutschein' }))
		expect(defaults().vouchers).toEqual([{ amount: 20, minimum: 49.99 }, { amount: 10, minimum: 29.99 }])
		expect(summary.textContent).toContain('20 € ab 49,99 € · 10 € ab 29,99 €')

		await user.click(within(sheet).getByRole('button', { name: 'Gutschein 20 € ab 49,99 € entfernen' }))
		expect(defaults().vouchers).toEqual([{ amount: 10, minimum: 29.99 }])
	})

	it('the Reisende sheet writes type, BahnCard, D-Ticket and age into defaults.travellers', async () => {
		const user = userEvent.setup()
		render(<SettingsHarness />)
		const sheet = await openPanel(user, 'Reisende & Klasse')
		expect(defaults().travellers).toEqual([adult()])

		await chooseType(user, sheet, 1, 'Senior')
		expect(defaults().travellers).toEqual([{ type: 'SENIOR', bahncard: null, deutschlandTicket: false }])

		await chooseCard(user, sheet, 1, 'BahnCard 50, 2. Kl.')
		expect(defaults().travellers).toEqual([{ type: 'SENIOR', bahncard: 'BC50_2', deutschlandTicket: false }])

		// The reported bug: with no box ticked, a D-Ticket offer led the summary.
		// The stored default must be exactly what the box says.
		await user.click(within(sheet).getByRole('checkbox', { name: 'D-Ticket vorhanden für Person 1' }))
		expect(defaults().travellers).toEqual([{ type: 'SENIOR', bahncard: 'BC50_2', deutschlandTicket: true }])
		await user.click(within(sheet).getByRole('checkbox', { name: 'D-Ticket vorhanden für Person 1' }))
		expect(defaults().travellers).toEqual([{ type: 'SENIOR', bahncard: 'BC50_2', deutschlandTicket: false }])

		await chooseType(user, sheet, 1, 'Jugendlicher')
		await user.type(within(sheet).getByLabelText('Alter für Person 1'), '21')
		expect(defaults().travellers).toEqual([
			{ type: 'JUGENDLICHER', bahncard: 'BC50_2', deutschlandTicket: false, age: 21 },
		])
	})

	it('adding and removing a person writes defaults.travellers', async () => {
		const user = userEvent.setup()
		render(<SettingsHarness />)
		const sheet = await openPanel(user, 'Reisende & Klasse')

		await user.click(within(sheet).getByRole('button', { name: 'Person hinzufügen' }))
		expect(defaults().travellers).toEqual([adult(), adult()])
		await chooseType(user, sheet, 2, 'Kind')
		expect(defaults().travellers).toEqual([adult(), { type: 'KIND', bahncard: null, deutschlandTicket: false }])

		await user.click(within(sheet).getByRole('button', { name: 'Person 1 entfernen' }))
		expect(defaults().travellers).toEqual([{ type: 'KIND', bahncard: null, deutschlandTicket: false }])
		expect(rowValue('Reisende & Klasse')).toBe('1 Kind · 2. Klasse · 1. Klasse im Vergleich')
	})

	it('the bicycle switch writes defaults.bikeCarriage', async () => {
		const user = userEvent.setup()
		render(<SettingsHarness />)
		const sheet = await openPanel(user, 'Reisende & Klasse')
		const bike = () => within(sheet).getByRole('checkbox', { name: 'Fahrradmitnahme als Standard' }) as HTMLInputElement
		expect(bike().checked).toBe(false)
		await user.click(bike())
		expect(defaults().bikeCarriage).toBe(true)
		await user.click(bike())
		expect(defaults().bikeCarriage).toBe(false)
	})

	// Ships with overnight excluded, so the row starts on the factory value.
	it('the filter sheet writes defaults.filters', async () => {
		const user = userEvent.setup()
		render(<SettingsHarness />)
		const sheet = await openPanel(user, 'Standardfilter')
		const before = defaultSettings().defaults.filters

		const departure = within(sheet).getByLabelText('Abfahrt frühestens') as HTMLInputElement
		fireEvent.change(departure, { target: { value: '08:00' } })
		fireEvent.blur(departure)
		expect(defaults().filters).toEqual({ ...before, departureAfterMinutes: 480 })
		expect(rowValue('Standardfilter')).toBe('Abfahrt ab 08:00 · Umweg bis 1 h')

		await user.click(within(sheet).getByRole('checkbox', { name: 'Schwere Störungen ausblenden' }))
		expect(defaults().filters).toEqual({ ...before, departureAfterMinutes: 480, excludeDisrupted: true })
		// Hidden operators are the Anbieter sheet's business, never a filter here.
		expect(within(sheet).queryByRole('checkbox', { name: 'FlixTrain' })).toBeNull()
	})

	// NEW in Profil (2026-08 redesign): the transport products, with the same
	// presets the search offers, and the fare ladder switch.
	it('the Zugarten sheet writes defaults.products through presets and chips', async () => {
		const user = userEvent.setup()
		render(<SettingsHarness />)
		const sheet = await openPanel(user, 'Züge & Umstiege')
		const presets = within(sheet).getByRole('group', { name: 'Zugarten' })
		expect(within(presets).getByRole('button', { name: 'Alle' }).getAttribute('aria-pressed')).toBe('true')

		await user.click(within(presets).getByRole('button', { name: 'Fernverkehr' }))
		expect(defaults().products).toEqual(['ICE', 'EC_IC', 'IR'])
		expect(rowValue('Züge & Umstiege')).toBe('nur Fernverkehr')

		await user.click(within(sheet).getByRole('checkbox', { name: 'IR / D' }))
		expect(defaults().products).toEqual(['ICE', 'EC_IC'])
		expect(rowValue('Züge & Umstiege')).toBe('ICE, IC / EC')
		expect(within(presets).getByRole('button', { name: 'Fernverkehr' }).getAttribute('aria-pressed')).toBe('false')

		// Never an empty request: the last chip stays on.
		await user.click(within(sheet).getByRole('checkbox', { name: 'ICE' }))
		await user.click(within(sheet).getByRole('checkbox', { name: 'IC / EC' }))
		expect(defaults().products).toEqual(['EC_IC'])

		await user.click(within(presets).getByRole('button', { name: 'Alle' }))
		expect(defaults().products).toHaveLength(10)
		expect(rowValue('Züge & Umstiege')).toBe('alle')
	})

	it('operator and journey-seller switches share defaults.filters.hiddenOperators', async () => {
		const user = userEvent.setup()
		render(<SettingsHarness />)
		const sheet = await openPanel(user, 'Weitere Anbieter')
		const flix = () => within(within(sheet).getByRole('group', { name: 'Im Suchvergleich' }))
			.getByRole('checkbox', { name: 'FlixTrain' }) as HTMLInputElement
		const mav = () => within(within(sheet).getByRole('group', { name: 'Eigenständige Auslandssuche' }))
			.getByRole('checkbox', { name: 'MÁV' }) as HTMLInputElement

		await user.click(flix())
		expect(defaults().filters.hiddenOperators).toEqual(['flix'])
		await user.click(mav())
		expect(defaults().filters.hiddenOperators).toEqual(['flix', 'mav'])
		expect(flix().checked).toBe(false)
		expect(mav().checked).toBe(false)

		await user.click(flix())
		expect(defaults().filters.hiddenOperators).toEqual(['mav'])
		expect(flix().checked).toBe(true)
		await user.click(mav())
		expect(defaults().filters.hiddenOperators).toEqual([])
		expect(state()).toEqual(defaultSettings())
	})

	it('ticket-seller and reservation switches write their own lists, even for a shared id', async () => {
		const user = userEvent.setup()
		render(<SettingsHarness />)
		const sheet = await openPanel(user, 'Weitere Anbieter')
		const tickets = within(sheet).getByRole('group', { name: 'Ticket-Shops beim Buchen' })
		const reservations = within(sheet).getByRole('group', { name: 'Sitzplatz-Reservierung' })
		const cdTicket = () => within(tickets).getByRole('checkbox', { name: 'ČD' }) as HTMLInputElement
		const cdSeat = () => within(reservations).getByRole('checkbox', { name: 'ČD' }) as HTMLInputElement

		await user.click(cdTicket())
		expect(state().hiddenTicketSellers).toEqual(['cd'])
		expect(state().hiddenReservationProviders).toEqual([])
		expect(cdSeat().checked).toBe(true)

		await user.click(cdSeat())
		expect(state().hiddenTicketSellers).toEqual(['cd'])
		expect(state().hiddenReservationProviders).toEqual(['cd'])

		await user.click(within(tickets).getByRole('checkbox', { name: 'PKP Intercity' }))
		await user.click(within(reservations).getByRole('checkbox', { name: 'ÖBB' }))
		expect(state().hiddenTicketSellers).toEqual(['cd', 'pkp'])
		expect(state().hiddenReservationProviders).toEqual(['cd', 'oebb-reservation'])
		expect(rowValue('Weitere Anbieter')).toBe('2 von 6 aktiv')

		await user.click(cdTicket())
		expect(state().hiddenTicketSellers).toEqual(['pkp'])
		expect(state().hiddenReservationProviders).toEqual(['cd', 'oebb-reservation'])
		expect(cdTicket().checked).toBe(true)
		expect(cdSeat().checked).toBe(false)
		expect(defaults().filters.hiddenOperators).toEqual([])
	})
})

/*
 * Play review, 1.15.0: "Wenn man nicht die empfohlene Sortierung will, muss man
 * manuell jedes mal wieder umstellen." The order now survives the session by
 * itself; this is the row that makes it survive the app being closed.
 */
describe('the default order of the connection list', () => {
	it('reads Empfohlen until another order is chosen', async () => {
		const user = userEvent.setup()
		render(<SettingsHarness />)
		expect(rowValue('Standard\u00adsortierung')).toBe('Empfohlen')

		const sheet = await openPanel(user, 'Standard\u00adsortierung')
		await user.click(within(sheet).getByRole('radio', { name: /^Günstig/ }))

		expect(defaults().sort).toBe('price')
		expect(rowValue('Standard\u00adsortierung')).toBe('Günstig')
	})
})
