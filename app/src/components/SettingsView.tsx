import { useEffect, useState, type ReactNode } from 'react'
import { ThemeToggle, useThemePreference } from './ThemeToggle.js'
import { buildId, uaVersion } from '../lib/app-version.js'
import type { Settings } from '../lib/settings.js'
import type { PermissionState } from '../lib/notifications.js'
import { openShareSheet, shareApp, type ShareOutcome } from '../lib/share.js'
import { appDistribution, type AppDistribution } from '../lib/app-distribution.js'
import { buildFeedbackHref } from '../lib/feedback-report.js'
import { desktopBridge } from '../lib/desktop.js'
import type { OperatorProvider } from '../lib/operators.js'
import type { SyncSettingsProps } from './SyncSettings.js'
import { BackgroundSetup, type BackgroundTest } from './BackgroundSetup.js'
import type { BackgroundStatus } from '../lib/background-settings.js'
import { Sheet } from './Sheet.js'
import { DataGroup, HelpGroup, LookGroup, NotificationGroup, SearchGroup } from './SettingsViewGroups.js'
import {
	DataPanel, DayViewPanel, EMPTY_VOUCHER_DRAFT, FiltersPanel, LanguagePanel, ProductsPanel, ProvidersPanel, SortPanel,
	TravellersPanel, VoucherSettings, type PriceProviderKey, type VoucherDraft,
} from './SettingsViewPanels.js'
import { ProfileFooter, ProfileTop } from './SettingsViewSupport.js'
import { hiddenAfter } from './SettingsViewValues.js'

interface PriceProviderInfo {
	id: string
	name: string
}

type OperatorSettingInfo = Pick<OperatorProvider, 'id' | 'name' | 'role'>

/** The sheets one level below the overview (PR2, Standardfilter, PR4, Zugarten, PR3, PR5). */
export type Panel =
	'travellers' | 'filters' | 'sort' | 'providers' | 'products' | 'theme' | 'dayView' | 'language' | 'notifications' | 'data'

const PANEL_TITLES: Record<Panel, string> = {
	travellers: 'Reisende & Klasse',
	filters: 'Standardfilter',
	sort: 'Standardsortierung',
	providers: 'Weitere Anbieter',
	products: 'Z\u00fcge & Umstiege',
	theme: 'Farbschema',
	dayView: 'Tagesansicht',
	language: 'Sprache',
	notifications: 'Benachrichtigungen',
	data: 'Daten & Sync',
}

const sheetTitle = (panel: Panel | null, sync: SyncSettingsProps | undefined): string => {
	if (panel === null) {
		return ''
	}
	if (panel === 'data' && sync?.platform !== 'ios') {
		return sync ? 'DB-Konto' : 'DB-Gutscheine'
	}
	return PANEL_TITLES[panel]
}

const activeCount = (providers: readonly { id: string }[], hidden: readonly string[]): number =>
	providers.filter(provider => !hidden.includes(provider.id)).length

export { VersionSetting } from './SettingsViewGroups.js'

/**
 * Everything the user can decide once instead of on every search (PR1, 2026-08
 * design): every group is one card of rows, and every row carries its current
 * value, so the standards are visible without opening anything. The expert
 * options sit exactly one sheet deeper.
 *
 * Deliberately no Zeitraum setting: a search always opens on one week and is
 * extended in the date fields. The request budget, cache lifetime and
 * days-per-run are constants; nobody can answer those without first learning
 * how DB rate-limits.
 */
export const SettingsView = ({
	settings, permission, background, operators = [], ticketSellers = [], reservationProviders = [],
	now = Date.now(), lastCheckedAt = null, backgroundTest,
	onChange, onRequestPermission, onOpenBackgroundSettings, onResetAll, onReplayTour, onOpenGuide, sync,
}: {
	settings: Settings
	/** Competing operators, so the defaults can switch each one off. */
	operators?: readonly OperatorSettingInfo[]
	/** Official shops checked for the already selected connection. */
	ticketSellers?: readonly PriceProviderInfo[]
	/** Official shops checked only for a separate seat reservation. */
	reservationProviders?: readonly PriceProviderInfo[]
	permission: PermissionState
	background: BackgroundStatus
	now?: number
	/** The most recent background check across all watches; null until one ran. */
	lastCheckedAt?: number | null
	/** The Preise background test, offered again beside the repair actions; native only. */
	backgroundTest?: BackgroundTest
	onChange: (next: Settings) => void
	onRequestPermission: () => void
	onOpenBackgroundSettings: () => Promise<boolean>
	onResetAll: () => void
	onReplayTour: () => void
	/** Opens the handbook, optionally at a section anchor. */
	onOpenGuide: (anchor?: string) => void
	/** Native data exchange controls; omitted until their platform adapter is ready. */
	sync?: SyncSettingsProps
}) => {
	const [panel, setPanel] = useState<Panel | null>(null)
	const themePreference = useThemePreference()
	const [shareOutcome, setShareOutcome] = useState<ShareOutcome | null>(null)
	const [shareOpen, setShareOpen] = useState(false)

	/**
	 * Same pattern as `build` below: a native call whose answer never changes
	 * while the app runs. Only a store install gets the rating entry; other
	 * distribution channels have no store review to write.
	 */
	const [distribution, setDistribution] = useState<AppDistribution>('unknown')
	useEffect(() => {
		void appDistribution().then(setDistribution)
	}, [])
	const desktop = desktopBridge() !== null

	/**
	 * `version+build`, the desktop version, or null in a browser where there is
	 * no build to name.
	 *
	 * Read once rather than threaded down from App: it is a native call, it
	 * never changes while the app is running, and nothing above this screen has
	 * any use for it. `App.getInfo()` answers on iOS and Android alone, so the
	 * Electron build falls back to the version its own user agent carries -
	 * before that fallback, a desktop feedback mail said "Version: unbekannt".
	 */
	const [build, setBuild] = useState<string | null>(null)
	useEffect(() => {
		void buildId().then(value => setBuild(value ?? uaVersion()))
	}, [])

	// The profile uses the same local, reviewable mail draft as a searched case,
	// just without route data when no search is in scope.
	const feedbackHref = buildFeedbackHref({
		version: build,
		distribution,
		userAgent: globalThis.navigator?.userAgent ?? null,
	})

	const defaults = settings.defaults
	const patchDefaults = (part: Partial<Settings['defaults']>): void =>
		onChange({ ...settings, defaults: { ...defaults, ...part } })
	const setOperator = (providerId: string, enabled: boolean): void => patchDefaults({
		filters: {
			...defaults.filters,
			// Stored as what is HIDDEN, so a provider added later is on by
			// default without migrating stored settings.
			hiddenOperators: hiddenAfter(defaults.filters.hiddenOperators, providerId, enabled),
		},
	})
	const setPriceProvider = (key: PriceProviderKey, providerId: string, enabled: boolean): void =>
		onChange({ ...settings, [key]: hiddenAfter(settings[key], providerId, enabled) })

	// One figure across the three roles: the row says whether anything is
	// switched off, the sheet says what (PR1, 2026-09-18).
	const activeProviders = activeCount(operators, defaults.filters.hiddenOperators)
		+ activeCount(ticketSellers, settings.hiddenTicketSellers)
		+ activeCount(reservationProviders, settings.hiddenReservationProviders)
	const allProviders = operators.length + ticketSellers.length + reservationProviders.length

	// The add form's draft, per sheet opening.
	const [voucherDraft, setVoucherDraft] = useState<VoucherDraft>(EMPTY_VOUCHER_DRAFT)

	const recommend = async (): Promise<void> => {
		const outcome = await openShareSheet(shareApp())
		setShareOutcome(outcome)
	}
	const share = {
		outcome: shareOutcome,
		open: shareOpen,
		onShare: () => {
			if (desktop) {
				setShareOpen(current => !current)
			} else {
				void recommend()
			}
		},
		recommend,
	}

	const vouchers = <VoucherSettings defaults={defaults} patchDefaults={patchDefaults} draft={voucherDraft} onDraft={setVoucherDraft} open={!sync} />

	const panels: Record<Panel, () => ReactNode> = {
		travellers: () => <TravellersPanel defaults={defaults} patchDefaults={patchDefaults} />,
		filters: () => <FiltersPanel defaults={defaults} patchDefaults={patchDefaults} />,
		providers: () => (
			<ProvidersPanel
				settings={settings}
				operators={operators}
				ticketSellers={ticketSellers}
				reservationProviders={reservationProviders}
				setOperator={setOperator}
				setPriceProvider={setPriceProvider}
			/>
		),
		sort: () => <SortPanel defaults={defaults} patchDefaults={patchDefaults} />,
		products: () => <ProductsPanel defaults={defaults} patchDefaults={patchDefaults} />,
		theme: () => <ThemeToggle />,
		dayView: () => <DayViewPanel settings={settings} onChange={onChange} />,
		language: () => <LanguagePanel settings={settings} onChange={onChange} />,
		notifications: () => (
			<BackgroundSetup
				background={background}
				permission={permission}
				test={backgroundTest}
				onRequestPermission={onRequestPermission}
				onOpenSettings={onOpenBackgroundSettings}
				onOpenGuide={() => onOpenGuide('keine-mitteilung')}
			/>
		),
		data: () => <DataPanel sync={sync} vouchers={vouchers} />,
	}

	// Desktop only states that it checks on opening; that note follows the rows
	// that can be used. The native rows keep their place.
	const staticNotifications = background.platform === 'unsupported'
	const notifications = (
		<NotificationGroup
			background={background}
			permission={permission}
			lastCheckedAt={lastCheckedAt}
			now={now}
			onOpen={setPanel}
		/>
	)

	return (
		<div className="settings">
			<div className="settings-column">
				<ProfileTop distribution={distribution} desktop={desktop} share={share} />
				<SearchGroup settings={settings} activeProviders={activeProviders} allProviders={allProviders} onOpen={setPanel} />
				<LookGroup settings={settings} themePreference={themePreference} onOpen={setPanel} />
				<ProfileFooter />
			</div>

			<div className="settings-column">
				{!staticNotifications && notifications}
				<DataGroup sync={sync} voucherCount={defaults.vouchers.length} onOpen={setPanel} onResetAll={onResetAll} />
				{staticNotifications && notifications}
				<HelpGroup feedbackHref={feedbackHref} build={build} onOpenGuide={onOpenGuide} onReplayTour={onReplayTour} />
			</div>

			<Sheet open={panel !== null} title={sheetTitle(panel, sync)} close="done" onClose={() => setPanel(null)}>
				{panel && panels[panel]()}
			</Sheet>
		</div>
	)
}
