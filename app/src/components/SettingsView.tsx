import { useEffect, useId, useState, type ReactNode } from 'react'
import { ThemeToggle, useThemePreference } from './ThemeToggle.js'
import { activeFilterChips, FilterFields } from './FilterBar.js'
import { bahnCardSummary } from './SearchForm.js'
import { PRODUCT_LABELS, travellerSummary } from '../lib/labels.js'
import { sortVouchers, voucherLabel } from '../lib/voucher.js'
import type { OperatorProvider } from '../lib/operators.js'
import {
	ALL_PRODUCTS, LONG_DISTANCE_PRODUCTS, REGIONAL_PRODUCTS, type FareFilters, type ProductKey,
} from '../lib/types.js'
import { TravellerEditor } from './TravellerEditor.js'
import { TRANSFER_MINUTES } from './SearchOptions.js'
import { SORT_GROUPS } from './ConnectionPicker.js'
import { buildId, uaVersion } from '../lib/app-version.js'
import { defaultSettings, type Settings } from '../lib/settings.js'
import type { PermissionState } from '../lib/notifications.js'
import { openShareSheet, shareApp, shareButtonLabel, socialShareLinks, type ShareOutcome } from '../lib/share.js'
import { APP_STORE_REVIEW_URL, PLAY_STORE_URL, markReviewOffered } from '../lib/app-review.js'
import { appDistribution, type AppDistribution } from '../lib/app-distribution.js'
import { buildFeedbackHref } from '../lib/feedback-report.js'
import { desktopBridge } from '../lib/desktop.js'
import {
	dbConnected, dbStatusLine, iCloudStatusLine, SyncSettings, type SyncSettingsProps,
} from './SyncSettings.js'
import {
	BackgroundSetup, executionState, executionTitle, notificationState, type BackgroundTest,
} from './BackgroundSetup.js'
import type { BackgroundStatus } from '../lib/background-settings.js'
import { Sheet } from './Sheet.js'
import { CheckIcon, ChevronIcon, CloseIcon, GiftIcon, GridIcon, ListIcon, PlusIcon } from './Icons.js'

interface PriceProviderInfo {
	id: string
	name: string
}

type OperatorSettingInfo = Pick<OperatorProvider, 'id' | 'name' | 'role'>

/** The sheets one level below the overview (PR2, Standardfilter, PR4, Zugarten, PR3, PR5). */
type Panel =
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

const DOT = ' \u00b7 '

/** One titled group of the overview: a small title over one card of rows. */
const Group = ({ title, area, children }: { title: string, area: string, children: ReactNode }) => {
	const id = useId()
	return (
		<section className={`settings-group is-${area}`} aria-labelledby={id}>
			<h2 id={id} className="settings-title">{title}</h2>
			<div className="card settings-card">{children}</div>
		</section>
	)
}

/** An overview row: label, its current value, and what sits at the right edge. */
const Row = ({ label, value, trailing, opens, expanded, onClick }: {
	label: ReactNode
	value?: ReactNode
	trailing?: ReactNode
	opens?: boolean
	expanded?: boolean
	onClick: () => void
}) => (
	<button
		type="button"
		className="disclosure-row"
		aria-haspopup={opens ? 'dialog' : undefined}
		aria-expanded={expanded}
		onClick={onClick}
	>
		<span className="disclosure-row-copy">
			<strong>{label}</strong>
			{value && <span className="caption">{value}</span>}
		</span>
		{trailing ?? <ChevronIcon />}
	</button>
)

/** A row that only states something, for what this platform cannot change. */
const StaticRow = ({ label, value, trailing }: { label: ReactNode, value: ReactNode, trailing?: ReactNode }) => (
	<div className="disclosure-row is-static">
		<span className="disclosure-row-copy">
			<strong>{label}</strong>
			<span className="caption">{value}</span>
		</span>
		{trailing}
	</div>
)

/** A labelled switch with an optional one-line reason underneath. */
const Switch = ({ checked, onChange, label, caption }: {
	checked: boolean
	onChange: (next: boolean) => void
	label: ReactNode
	caption?: ReactNode
}) => (
	<label className="switch option-switch">
		<input type="checkbox" checked={checked} onChange={event => onChange(event.target.checked)} />
		<span>
			{label}
			{caption && <span className="caption">{caption}</span>}
		</span>
	</label>
)

/** A card inside a sheet: a small title, its controls, one explaining line. */
const PanelCard = ({ title, caption, children }: { title: string, caption?: ReactNode, children: ReactNode }) => {
	const id = useId()
	return (
		<section className="card" role="group" aria-labelledby={id}>
			<h3 id={id} className="settings-card-title">{title}</h3>
			{children}
			{caption && <p className="caption">{caption}</p>}
		</section>
	)
}

/**
 * One role of providers behind one row (10a, 2026-09-18). The sheet used to
 * open on eighteen switches that are all on from the factory; each role now
 * states how many are active and names the ones switched off, and its switches
 * are one tap away. A role with something off starts open. The open state is
 * the group's own, so switching the last provider back on does not close the
 * group under the finger.
 */
const ProviderGroup = ({ title, caption, names, off, children }: {
	title: string
	caption: ReactNode
	/** Every provider of this role, by display name. */
	names: string[]
	/** The ones switched off, by display name. */
	off: string[]
	children: ReactNode
}) => {
	const [open, setOpen] = useState(off.length > 0)
	const active = names.length - off.length
	const id = useId()
	return (
		<details
			className="card provider-group"
			// The same named group `PanelCard` is, so the role's switches stay
			// announced and findable under their title.
			role="group" aria-labelledby={id}
			open={open}
			onToggle={event => setOpen(event.currentTarget.open)}
		>
			<summary>
				<span className="provider-group-copy">
					<strong id={id} className="settings-card-title">{title}</strong>
					<span className="caption num">
						{`${active} von ${names.length} aktiv`}
						{off.length > 0 && <>{' \u00b7 '}ohne {off.join(', ')}</>}
					</span>
				</span>
				<ChevronIcon />
			</summary>
			{children}
			<p className="caption">{caption}</p>
		</details>
	)
}

const StatusDot = ({ ok }: { ok: boolean }) => (
	<span className={`status-dot${ok ? ' is-ok' : ''}`} aria-hidden="true" />
)

/** "vor 12 min", "vor 3 h", "vor 2 Tagen" - when the last background check ran. */
const agoLabel = (at: number, now: number): string => {
	const minutes = Math.round((now - at) / 60_000)
	if (minutes < 1) return 'gerade eben'
	if (minutes < 60) return `vor ${minutes} min`
	if (minutes < 48 * 60) return `vor ${Math.round(minutes / 60)} h`
	return `vor ${Math.round(minutes / 1440)} Tagen`
}

type ProductPreset = 'all' | 'long' | 'regional' | 'custom'

const presetOf = (products: ProductKey[]): ProductPreset => {
	const same = (a: ProductKey[]): boolean =>
		a.length === products.length && a.every(product => products.indexOf(product) !== -1)
	if (same(ALL_PRODUCTS)) return 'all'
	if (same(LONG_DISTANCE_PRODUCTS)) return 'long'
	if (same(REGIONAL_PRODUCTS)) return 'regional'
	return 'custom'
}

/** The installed build as information, never as an update gate or action. */
export const VersionSetting = ({ build }: { build: string | null }) => (
	<div className="setting-row">
		<span className="disclosure-row-copy">
			<strong>Version</strong>
			<span className="caption num">{build ?? 'Entwicklungsbuild'}</span>
		</span>
	</div>
)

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
	onChange, onRequestPermission, onOpenBackgroundSettings, onResetAll, onReplayTour, onOpenGuide, onOpenCampaign, sync,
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
	onOpenCampaign?: ((trigger: HTMLButtonElement) => void) | undefined
	/** Native data exchange controls; omitted until their platform adapter is ready. */
	sync?: SyncSettingsProps
}) => {
	const [panel, setPanel] = useState<Panel | null>(null)
	const themePreference = useThemePreference()
	const [confirmReset, setConfirmReset] = useState(false)
	const [shareOutcome, setShareOutcome] = useState<ShareOutcome | null>(null)
	const [shareOpen, setShareOpen] = useState(false)

	/**
	 * Same pattern as `build` below: a native call whose answer never changes
	 * while the app runs. Only a store install gets the rating entry; other
	 * distribution channels have no store review to write.
	 */
	const [distribution, setDistribution] = useState<AppDistribution>('unknown')
	useEffect(() => { void appDistribution().then(setDistribution) }, [])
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
	useEffect(() => { void buildId().then(value => setBuild(value ?? uaVersion())) }, [])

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
	const defaultFilters = defaults.filters
	const setOperator = (providerId: string, enabled: boolean): void => patchDefaults({
		filters: {
			...defaultFilters,
			hiddenOperators: enabled
				? defaultFilters.hiddenOperators.filter(id => id !== providerId)
				// Stored as what is HIDDEN, so a provider added later is on by
				// default without migrating stored settings.
				: [...new Set([...defaultFilters.hiddenOperators, providerId])],
		},
	})
	const setPriceProvider = (
		key: 'hiddenTicketSellers' | 'hiddenReservationProviders',
		providerId: string,
		enabled: boolean,
	): void => onChange({
		...settings,
		[key]: enabled
			? settings[key].filter(id => id !== providerId)
			: [...new Set([...settings[key], providerId])],
	})

	// --- The rows' values -------------------------------------------------
	const travellers = defaults.travellers
	const ticketsOn = travellers.filter(traveller => traveller.deutschlandTicket === true).length
	const reisendeValue = [
		travellerSummary(travellers.map(traveller => traveller.type)),
		bahnCardSummary(travellers),
		ticketsOn === 0 ? null : travellers.length === 1 ? 'D-Ticket' : `${ticketsOn} mit D-Ticket`,
		defaults.bikeCarriage ? 'Fahrrad' : null,
		defaults.firstClass ? '1. Klasse' : '2. Klasse',
		!defaults.firstClass && defaults.compareFirstClass ? '1. Klasse im Vergleich' : null,
	].filter(Boolean).join(DOT)

	// Hidden operators are the Anbieter sheet's business: they neither count
	// here nor decide whether the filters are still the factory default.
	const factoryFilters = defaultSettings().defaults.filters
	const factoryDefault = (Object.keys(factoryFilters) as Array<keyof FareFilters>)
		.every(key => key === 'hiddenOperators' || factoryFilters[key] === defaultFilters[key])
	const filterChips = activeFilterChips(defaultFilters)
	const filterValue = filterChips.length === 0
		? 'keine'
		: `${filterChips.join(DOT)}${factoryDefault ? ' (Werkseinstellung)' : ''}`

	const sortChoices = SORT_GROUPS.flatMap(group => group.sorts)
	const primarySorts = sortChoices.filter(choice =>
		(['recommended', 'price', 'duration', 'score'] as readonly string[]).includes(choice.value))
	const moreSorts = sortChoices.filter(choice => !primarySorts.includes(choice))
	const sortValue = sortChoices.find(choice => choice.value === defaults.sort)?.label ?? 'Empfohlen'
	const voucherValue = defaults.vouchers.length === 0
		? 'keine'
		: defaults.vouchers.map(voucherLabel).join(DOT)
	// The add form's draft, per sheet opening.
	const [voucherDraft, setVoucherDraft] = useState<{ amount: string, minimum: string }>({ amount: '', minimum: '' })
	const parseEuro = (raw: string): number | null => {
		const value = Number(raw.replace(',', '.'))
		return raw.trim() !== '' && Number.isFinite(value) ? Number(value.toFixed(2)) : null
	}
	const voucherAmount = parseEuro(voucherDraft.amount)
	const voucherMinimum = parseEuro(voucherDraft.minimum)
	const voucherDraftValid = voucherAmount !== null && voucherAmount > 0 &&
		voucherMinimum !== null && voucherMinimum >= 0
	const addVoucher = (): void => {
		if (!voucherDraftValid || voucherAmount === null || voucherMinimum === null) return
		patchDefaults({ vouchers: sortVouchers([...defaults.vouchers, { amount: voucherAmount, minimum: voucherMinimum }]) })
		setVoucherDraft({ amount: '', minimum: '' })
	}

	const activeOperators = operators.filter(provider => !defaultFilters.hiddenOperators.includes(provider.id)).length
	const activeTicketSellers = ticketSellers.filter(
		provider => !settings.hiddenTicketSellers.includes(provider.id),
	).length
	const activeReservationProviders = reservationProviders.filter(
		provider => !settings.hiddenReservationProviders.includes(provider.id),
	).length
	// One figure across the three roles: the row says whether anything is
	// switched off, the sheet says what (PR1, 2026-09-18).
	const activeProviders = activeOperators + activeTicketSellers + activeReservationProviders
	const allProviders = operators.length + ticketSellers.length + reservationProviders.length
	const anbieterValue = activeProviders === allProviders
		? 'alle aktiv'
		: `${activeProviders} von ${allProviders} aktiv`
	const trainOperators = operators.filter(provider => provider.role !== 'journey-seller')
	const journeySellers = operators.filter(provider => provider.role === 'journey-seller')

	const preset = presetOf(defaults.products)
	// The value only, like the rows above it: where presets also live is the
	// sheet's business, not this row's (PR1, 2026-09 audit).
	const zugartenName = preset === 'all'
		? 'alle'
		: preset === 'long'
			? 'nur Fernverkehr'
			: preset === 'regional'
				? 'nur Nahverkehr'
				: ALL_PRODUCTS.filter(product => defaults.products.indexOf(product) !== -1)
					.map(product => PRODUCT_LABELS[product]).join(', ')
	const zugartenValue = [
		zugartenName,
		defaults.maxTransfers === 0 ? 'direkt' : defaults.maxTransfers !== null ? `max. ${defaults.maxTransfers} ${defaults.maxTransfers === 1 ? 'Umstieg' : 'Umstiege'}` : null,
		defaults.minTransferMinutes !== null ? `mind. ${defaults.minTransferMinutes} min Umsteigezeit` : null,
	].filter(Boolean).join(' \u00b7 ')
	const setPreset = (next: ProductPreset): void => {
		if (next === 'all') patchDefaults({ products: [...ALL_PRODUCTS] })
		else if (next === 'long') patchDefaults({ products: [...LONG_DISTANCE_PRODUCTS] })
		else if (next === 'regional') patchDefaults({ products: [...REGIONAL_PRODUCTS] })
	}
	const toggleProduct = (product: ProductKey): void => {
		const next = defaults.products.indexOf(product) === -1
			? ALL_PRODUCTS.filter(key => key === product || defaults.products.indexOf(key) !== -1)
			: defaults.products.filter(key => key !== product)
		// An empty product list would ask DB for nothing at all.
		patchDefaults({ products: next.length ? next : [product] })
	}

	const nativeNotifications = background.platform !== 'unsupported'
	const notification = notificationState(permission)
	const execution = executionState(background)
	const lastCheck = lastCheckedAt === null ? 'noch nicht gepr\u00fcft' : `zuletzt ${agoLabel(lastCheckedAt, now)}`

	const recommend = async (): Promise<void> => {
		const outcome = await openShareSheet(shareApp())
		setShareOutcome(outcome)
	}

	const vouchers = (
		<details className="account-vouchers">
			<summary>
				<span className="disclosure-row-copy">
					<strong>DB-Gutschein</strong>
					<span className="caption">{voucherValue}</span>
				</span>
				<ChevronIcon />
			</summary>
			<p className="caption">Manuell in Bahnsparer hinterlegt.</p>
			<div className="settings-panel">
				<p className="caption">
					{'Die App verrechnet den gr\u00f6\u00dften passenden DB-Gutschein. Code und G\u00fcltigkeit pr\u00fcfst du bei bahn.de.'}
				</p>
				{defaults.vouchers.length > 0 && (
					<ul className="voucher-list" aria-label="DB-Gutscheine">
						{defaults.vouchers.map((voucher, index) => (
							<li key={`${voucher.amount}-${voucher.minimum}-${index}`} className="voucher-row">
								<span className="num">{voucherLabel(voucher)}</span>
								<button
									type="button"
									className="icon-button"
									aria-label={`Gutschein ${voucherLabel(voucher)} entfernen`}
									onClick={() => patchDefaults({
										vouchers: defaults.vouchers.filter((_, i) => i !== index),
									})}
								>
									<CloseIcon />
								</button>
							</li>
						))}
					</ul>
				)}
				<div className="voucher-add" role="group" aria-label="Gutschein hinzuf&uuml;gen">
					<label className="field">
						<span className="caption">{'Betrag in \u20ac'}</span>
						<input
							type="text"
							inputMode="decimal"
							placeholder="10"
							value={voucherDraft.amount}
							aria-label="Gutscheinbetrag in Euro"
							onChange={event => setVoucherDraft({ ...voucherDraft, amount: event.target.value })}
						/>
					</label>
					<label className="field">
						<span className="caption">{'ab Bestellwert in \u20ac'}</span>
						<input
							type="text"
							inputMode="decimal"
							placeholder="29,99"
							value={voucherDraft.minimum}
							aria-label="Mindestbestellwert in Euro"
							onChange={event => setVoucherDraft({ ...voucherDraft, minimum: event.target.value })}
						/>
					</label>
					<button type="button" className="chip-button" disabled={!voucherDraftValid} onClick={addVoucher}>
						<PlusIcon /> Gutschein
					</button>
				</div>
			</div>
		</details>
	)

	return (
		<div className="settings">
			<div className="settings-column">
				{onOpenCampaign ? (
					<button type="button" className="profile-campaign disclosure-row" aria-haspopup="dialog"
						onClick={event => onOpenCampaign(event.currentTarget)}>
						<GiftIcon />
						<span>Weihnachtsaktion</span>
						<ChevronIcon />
					</button>
				) : (
				<section className="profile-support" aria-labelledby="profile-support-title">
					<div className="profile-support-copy">
					<h3 id="profile-support-title">Bahnsparer unterst&uuml;tzen<span aria-hidden="true">.</span></h3>
					<p>
						{distribution === 'ios-appstore' || distribution === 'android-play' || desktop
							? 'Jede Bewertung hilft.'
							: 'Empfehlen hilft.'}
					</p>
					</div>
					<div className="profile-support-actions">
					{(distribution === 'ios-appstore' || distribution === 'android-play') && (
						<a className="book" aria-label="Bahnsparer bewerten" href={distribution === 'ios-appstore' ? APP_STORE_REVIEW_URL : PLAY_STORE_URL}
							target="_blank" rel="noopener noreferrer" onClick={() => { void markReviewOffered() }}>
							Bewerten
						</a>
					)}
					{desktop && (
						<>
								<a className="book" href={APP_STORE_REVIEW_URL} target="_blank" rel="noopener noreferrer"
									onClick={() => { void markReviewOffered() }}>App&nbsp;Store &ouml;ffnen</a>
								<a className="book is-quiet" href={PLAY_STORE_URL} target="_blank" rel="noopener noreferrer"
									onClick={() => { void markReviewOffered() }}>Play&nbsp;Store &ouml;ffnen</a>
						</>
					)}
					<button type="button" className="book is-quiet"
						aria-label={shareButtonLabel(shareOutcome, 'Bahnsparer empfehlen', 'Link kopiert')}
						aria-expanded={desktop ? shareOpen : undefined}
						onClick={() => {
							if (desktop) setShareOpen(current => !current)
							else void recommend()
						}}>
						{shareButtonLabel(shareOutcome, 'Empfehlen', 'Link kopiert')}
					</button>
					</div>
					{desktop && <p className="caption">Bewerten geht am Ger&auml;t mit der App. Die Links &ouml;ffnen die Store-Seiten im Browser.</p>}
					{desktop && shareOpen && (
						<div className="settings-confirm" role="group" aria-label="Bahnsparer empfehlen">
							<div className="settings-confirm-actions">
								{socialShareLinks(shareApp()).map(link => (
									<a key={link.id} className="book is-quiet" href={link.href} target="_blank" rel="noopener noreferrer">
										{link.label}
									</a>
								))}
								<button type="button" onClick={() => void recommend()}>Link kopieren</button>
							</div>
						</div>
					)}
				</section>
				)}

				<Group title="Suchstandards" area="search">
					<Row label={<>Reisende &amp; Klasse</>} value={reisendeValue} opens onClick={() => setPanel('travellers')} />
					<Row label="Standardfilter" value={filterValue} opens onClick={() => setPanel('filters')} />
					{/* A soft hyphen: at 200 % text the one long word cannot wrap and
					    would run under the chevron (visual guard, 2026-09-08). */}
					<Row label={'Standard\u00adsortierung'} value={sortValue} opens onClick={() => setPanel('sort')} />
					<Row label="Weitere Anbieter" value={anbieterValue} opens onClick={() => setPanel('providers')} />
					<Row label={'Z\u00fcge & Umstiege'} value={zugartenValue} opens onClick={() => setPanel('products')} />
					{/*
					  * There is deliberately no "load every fare tier automatically"
					  * switch. It would ask the traveller to decide something whose
					  * only difference is a DB request per opened connection, and
					  * "Alle Tarife" already loads them the moment anyone wants them.
					  */}
				</Group>

				<Group title="Darstellung" area="look">
					<Row
						label="Farbschema"
						value={themePreference === 'system' ? 'System' : themePreference === 'dark' ? 'Dunkel' : 'Hell'}
						opens
						onClick={() => setPanel('theme')}
					/>
					<Row
						label="Tagesansicht"
						value={settings.dayView === 'list' ? 'Liste' : 'Kalender'}
						opens
						onClick={() => setPanel('dayView')}
					/>
					<Row
						label="Sprache"
						value={settings.language === 'en' ? 'English' : 'Deutsch'}
						opens
						onClick={() => setPanel('language')}
					/>
				</Group>

				{/* The independence statement lives once, here, with the credit. */}
				<footer className="footer profile-footer">
					<p className="caption">
						Unabh&auml;ngig von der Deutschen Bahn und allen Anbietern. Keine Anmeldung,
						{' '}keine Zahlungsdaten. Preise unverbindlich; Buchung beim Anbieter.
					</p>
					<p className="caption">
						Entwickelt von{' '}
						<a href="https://www.maxritter.net/" target="_blank" rel="noreferrer">Max Ritter</a>.
						{DOT}
						<a href="https://www.instagram.com/bahnsparer" target="_blank" rel="noreferrer">Instagram</a>
						{DOT}
						<a href="https://www.linkedin.com/in/rittermax/" target="_blank" rel="noreferrer">LinkedIn</a>
						{DOT}
						<a href="https://bahnsparer.de/datenschutz" target="_blank" rel="noreferrer">Datenschutz</a>
						{DOT}
						<a href="https://bahnsparer.de/impressum" target="_blank" rel="noreferrer">Impressum</a>
					</p>
				</footer>
			</div>

			<div className="settings-column">
				<Group title="Benachrichtigungen" area="system">
					{nativeNotifications
						? (
							<>
								<Row
									label="Mitteilungen"
									value={notification.word}
									trailing={<StatusDot ok={notification.tone === 'ready'} />}
									opens
									onClick={() => setPanel('notifications')}
								/>
								<Row
									label={executionTitle(background)}
									value={`${execution.word}${DOT}${lastCheck}`}
									trailing={<StatusDot ok={execution.tone === 'ready'} />}
									opens
									onClick={() => setPanel('notifications')}
								/>
							</>
						)
						: (
							<StaticRow
								label={<>Mitteilungen &amp; Hintergrund</>}
								value={<>gibt es auf Android und iOS &ndash; dieser Desktop pr&uuml;ft beim &Ouml;ffnen</>}
							/>
						)}
				</Group>

				{/*
				  * Export and import went. Nobody carried a backup file to a new phone,
				  * and the two buttons plus a hidden file input were the busiest part of
				  * a screen that is meant to be scanned.
				  *
				  * Deleting stayed. It is the only way to clear what the app stores, and
				  * an app whose whole claim is "everything stays on this device" does not
				  * get to hide the control that empties it.
				  */}
				<Group title="Daten" area="data">
					<Row
						label="DB-Konto"
						value={sync ? dbStatusLine(sync.db) : 'Gutscheine verwalten'}
						trailing={sync && !dbConnected(sync.db) ? <span className="caption setting-cue">Verbinden</span> : undefined}
						opens
						onClick={() => setPanel('data')}
					/>
					{sync?.platform === 'ios' && (
						<Row label="iCloud-Sync" value={iCloudStatusLine(sync.iCloud)} opens onClick={() => setPanel('data')} />
					)}
					<Row
						label={<>Alle lokalen Daten l&ouml;schen</>}
						trailing={<span className="caption setting-cue is-danger">L&ouml;schen &hellip;</span>}
						expanded={confirmReset}
						onClick={() => setConfirmReset(current => !current)}
					/>
					{confirmReset && (
						<div className="settings-confirm" role="group" aria-label={'Alle lokalen Daten l\u00f6schen?'}>
							<p className="caption">
								Preisalarme, Fahrten, gespeicherte Routen und Einstellungen werden auf diesem
								{' '}Ger&auml;t{sync?.platform === 'ios' ? ' und in iCloud' : ''} gel&ouml;scht.
								{sync && <> Die DB-Anmeldung wird getrennt. Dein DB-Konto bleibt unver&auml;ndert.</>}
							</p>
							<div className="settings-confirm-actions">
								<button type="button" className="is-danger" onClick={() => { onResetAll(); setConfirmReset(false) }}>
									Wirklich alles l&ouml;schen
								</button>
								<button type="button" className="link-button caption" onClick={() => setConfirmReset(false)}>Abbrechen</button>
							</div>
						</div>
					)}
				</Group>




				<Group title="Hilfe & App" area="help">
					<Row label="Handbuch" onClick={() => onOpenGuide()} />
					{/*
					  * There was no way to reach anyone from inside the app. Without a
					  * store listing there is no review thread either, so a bug someone
					  * hits on their phone had nowhere to go.
					  */}
					<a className="disclosure-row" href={feedbackHref}>
						<span className="disclosure-row-copy">
							<strong>Feedback senden</strong>
							<span className="caption">Version und Ger&auml;t sind schon eingetragen</span>
						</span>
						<ChevronIcon />
					</a>
					<Row label="Tour wiederholen" onClick={onReplayTour} />
					<Row label="Datenschutz" onClick={() => onOpenGuide('daten')} />
					<VersionSetting build={build} />
				</Group>
			</div>

			<Sheet open={panel !== null} title={panel === 'data' && sync?.platform !== 'ios' ? 'DB-Konto' : panel ? PANEL_TITLES[panel] : ''} close="done" onClose={() => setPanel(null)}>
				{panel === 'travellers' && (
					<div className="settings-panel">
						<p className="caption">Standard f&uuml;r neue Suchen und Preisalarme. In der Suche &auml;nderbar.</p>
						<TravellerEditor
							travellers={travellers}
							onChange={next => patchDefaults({ travellers: next })}
						/>
						<PanelCard title="Klasse">
							<div className="segmented" role="group" aria-label="Standardklasse">
								<button
									type="button" aria-pressed={!defaults.firstClass}
									onClick={() => patchDefaults({ firstClass: false })}
								>2. Klasse</button>
								<button
									type="button" aria-pressed={defaults.firstClass}
									onClick={() => patchDefaults({ firstClass: true })}
								>1. Klasse</button>
							</div>
							{/* Only beside a second-class default: in first class there is
							    nothing to compare against. */}
							{!defaults.firstClass && (
								<Switch
									checked={defaults.compareFirstClass}
									onChange={compareFirstClass => patchDefaults({ compareFirstClass })}
									label="1. Klasse im Vergleich zeigen"
									caption="zeigt den 1.-Klasse-Preis in jeder neuen Suche"
								/>
							)}
							<Switch
								checked={defaults.bikeCarriage}
								onChange={bikeCarriage => patchDefaults({ bikeCarriage })}
								label="Fahrradmitnahme als Standard"
							/>
						</PanelCard>
					</div>
				)}

				{panel === 'filters' && (
					<div className="settings-panel">
						<p className="caption">
							Standard f&uuml;r neue Suchen. In der Suche &auml;nderbar.
						</p>
						<FilterFields filters={defaultFilters} onChange={filters => patchDefaults({ filters })} />
					</div>
				)}

				{panel === 'providers' && (
					<div className="settings-panel">
						<ProviderGroup
							title="Im Suchvergleich"
							caption={<>Aus blendet den Anbieter &uuml;berall aus, auch in Preisalarmen.</>}
							names={trainOperators.map(provider => provider.name)}
							off={trainOperators.filter(provider => defaultFilters.hiddenOperators.includes(provider.id)).map(provider => provider.name)}
						>
							{trainOperators.map(provider => (
								<Switch
									key={provider.id}
									checked={!defaultFilters.hiddenOperators.includes(provider.id)}
									onChange={enabled => setOperator(provider.id, enabled)}
									label={provider.name}
								/>
							))}
						</ProviderGroup>
						<ProviderGroup
							title={'Eigenst\u00e4ndige Auslandssuche'}
							caption={<>Sucht passende Auslandsverbindungen auch ohne DB.</>}
							names={journeySellers.map(provider => provider.name)}
							off={journeySellers.filter(provider => defaultFilters.hiddenOperators.includes(provider.id)).map(provider => provider.name)}
						>
							{journeySellers.map(provider => (
								<Switch
									key={provider.id}
									checked={!defaultFilters.hiddenOperators.includes(provider.id)}
									onChange={enabled => setOperator(provider.id, enabled)}
									label={provider.name}
								/>
							))}
						</ProviderGroup>
						<ProviderGroup
							title="Ticket-Shops beim Buchen"
							caption={<>Automatisch gepr&uuml;ft. Nur vollst&auml;ndige Preise k&ouml;nnen die DB-Wahl ersetzen.</>}
							names={ticketSellers.map(provider => provider.name)}
							off={ticketSellers.filter(provider => settings.hiddenTicketSellers.includes(provider.id)).map(provider => provider.name)}
						>
							{ticketSellers.map(provider => (
								<Switch
									key={provider.id}
									checked={!settings.hiddenTicketSellers.includes(provider.id)}
									onChange={enabled => setPriceProvider('hiddenTicketSellers', provider.id, enabled)}
									label={provider.name}
								/>
							))}
						</ProviderGroup>
						<ProviderGroup
							title="Sitzplatz-Reservierung"
							caption="Separate Reservierungen auf gepr&uuml;ften Routen."
							names={reservationProviders.map(provider => provider.name)}
							off={reservationProviders.filter(provider => settings.hiddenReservationProviders.includes(provider.id)).map(provider => provider.name)}
						>
							{reservationProviders.map(provider => (
								<Switch
									key={provider.id}
									checked={!settings.hiddenReservationProviders.includes(provider.id)}
									onChange={enabled => setPriceProvider('hiddenReservationProviders', provider.id, enabled)}
									label={provider.name}
								/>
							))}
						</ProviderGroup>
					</div>
				)}

				{panel === 'sort' && (
					<div className="settings-panel">
						<p className="caption">
							Standard f&uuml;r neue Suchen. In der Liste &auml;nderbar.
						</p>
						<div className="sort-options" role="radiogroup" aria-label="Standardsortierung">
							{primarySorts.map(choice => (
								<button
									key={choice.value}
									type="button"
									role="radio"
									className="sort-option"
									aria-checked={defaults.sort === choice.value}
									onClick={() => patchDefaults({ sort: choice.value })}
								>
									<span className="sort-option-copy">
										<strong>{choice.label}</strong>
										<span className="caption">{choice.hint}</span>
									</span>
									{defaults.sort === choice.value && <CheckIcon />}
								</button>
							))}
							<details className="sort-more" open={moreSorts.some(choice => choice.value === defaults.sort) || undefined}>
								<summary><span>Weitere Sortierungen</span><span className="caption num">{moreSorts.length}</span></summary>
								<div className="sort-group" role="group" aria-label="Weitere Sortierungen">
									{moreSorts.map(choice => (
										<button
											key={choice.value}
											type="button"
											role="radio"
											className="sort-option"
											aria-checked={defaults.sort === choice.value}
											onClick={() => patchDefaults({ sort: choice.value })}
										>
											<span className="sort-option-copy">
												<strong>{choice.label}</strong>
												<span className="caption">{choice.hint}</span>
											</span>
											{defaults.sort === choice.value && <CheckIcon />}
										</button>
									))}
								</div>
							</details>
						</div>
					</div>
				)}


			{panel === 'products' && (
					<div className="settings-panel">
						<p className="caption">Standard f&uuml;r neue Suchen. In der Suche &auml;nderbar.</p>
						<div className="segmented" role="group" aria-label="Zugarten">
							<button type="button" aria-pressed={preset === 'all'} onClick={() => setPreset('all')}>Alle</button>
							<button type="button" aria-pressed={preset === 'long'} onClick={() => setPreset('long')}>Fernverkehr</button>
							<button type="button" aria-pressed={preset === 'regional'} onClick={() => setPreset('regional')}>Nahverkehr</button>
						</div>
						<div className="chips">
							{ALL_PRODUCTS.map(product => (
								<label key={product} className="chip">
									<input
										type="checkbox"
										checked={defaults.products.indexOf(product) !== -1}
										onChange={() => toggleProduct(product)}
									/>
									{PRODUCT_LABELS[product]}
								</label>
							))}
						</div>
						<div className="filter-field-row">
							<label className="filter-field">
								<span className="caption">Umstiege h&ouml;chstens</span>
								<select value={defaults.maxTransfers ?? ''} onChange={event => patchDefaults({ maxTransfers: event.target.value === '' ? null : Number(event.target.value) })}>
									<option value="">Ohne Limit</option>
									<option value="0">Direkt</option>
									<option value="1">Maximal 1</option>
									<option value="2">Maximal 2</option>
									{defaults.maxTransfers !== null && defaults.maxTransfers > 2 && <option value={defaults.maxTransfers}>Maximal {defaults.maxTransfers}</option>}
								</select>
							</label>
							<label className="filter-field">
								<span className="caption">Mindest-Umsteigezeit</span>
								<select value={defaults.minTransferMinutes ?? ''} onChange={event => patchDefaults({ minTransferMinutes: event.target.value === '' ? null : Number(event.target.value) })}>
									<option value="">DB-Standard</option>
									{TRANSFER_MINUTES.map(minutes => <option key={minutes} value={minutes}>mind. {minutes} min</option>)}
									{defaults.minTransferMinutes !== null && !TRANSFER_MINUTES.some(minutes => minutes === defaults.minTransferMinutes) && <option value={defaults.minTransferMinutes}>mind. {defaults.minTransferMinutes} min</option>}
								</select>
							</label>
						</div>
					</div>
				)}

				{panel === 'theme' && <ThemeToggle />}

				{panel === 'dayView' && (
					<div className="settings-panel">
						<p className="caption">Standard f&uuml;r neue Suchen mit Zeitraum. Im Schritt Tag &auml;nderbar.</p>
						<div className="segmented is-wrap preference-options" role="group" aria-label="Tagesansicht">
							<button
								type="button"
								aria-pressed={settings.dayView === 'calendar'}
								onClick={() => onChange({ ...settings, dayView: 'calendar' })}
							><GridIcon />Kalender</button>
							<button
								type="button"
								aria-pressed={settings.dayView === 'list'}
								onClick={() => onChange({ ...settings, dayView: 'list' })}
							><ListIcon />Liste</button>
						</div>
					</div>
				)}

				{panel === 'language' && (
					<div className="settings-panel">
						<p className="caption">Gilt sofort f&uuml;r die ganze App.</p>
						<div className="segmented" role="group" aria-label="Sprache">
							<button
								type="button"
								aria-pressed={settings.language === 'de'}
								onClick={() => onChange({ ...settings, language: 'de' })}
							>Deutsch</button>
							<button
								type="button"
								aria-pressed={settings.language === 'en'}
								onClick={() => onChange({ ...settings, language: 'en' })}
							>English</button>
						</div>
					</div>
				)}

				{panel === 'notifications' && (
					<BackgroundSetup
						background={background}
						permission={permission}
						test={backgroundTest}
						onRequestPermission={onRequestPermission}
						onOpenSettings={onOpenBackgroundSettings}
						onOpenGuide={() => onOpenGuide('keine-mitteilung')}
					/>
				)}

				{panel === 'data' && (sync
					? <SyncSettings {...sync} accountContent={vouchers} />
					: <div className="settings-panel">
						<section className="card">
							<h3 className="settings-card-title">DB-Konto</h3>
							<p className="caption">DB-Anmeldung nur in der Android- und iOS-App.</p>
							{vouchers}
						</section>
					</div>)}
			</Sheet>
		</div>
	)
}
