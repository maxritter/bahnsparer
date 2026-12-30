import type { ReactNode } from 'react'
import { FilterFields } from './FilterBar.js'
import { TravellerEditor } from './TravellerEditor.js'
import { TRANSFER_MINUTES } from './SearchOptions.js'
import { SyncSettings, type SyncSettingsProps } from './SyncSettings.js'
import { CloseIcon, GridIcon, ListIcon, PlusIcon, ChevronIcon } from './Icons.js'
import { PanelCard, ProviderRole, SortOption, Switch } from './SettingsViewParts.js'
import {
	customTransferMinutes, optionalNumber, presetOf, presetProducts, toggledProducts, type ProductPreset,
} from './SettingsViewProducts.js'
import { parseEuro, sortChoices, voucherValue, type Defaults } from './SettingsViewValues.js'
import { PRODUCT_LABELS } from '../lib/labels.js'
import { sortVouchers, voucherLabel } from '../lib/voucher.js'
import type { OperatorProvider } from '../lib/operators.js'
import type { Settings } from '../lib/settings.js'
import { ALL_PRODUCTS } from '../lib/types.js'

export type PatchDefaults = (part: Partial<Defaults>) => void

const SEARCH_DEFAULT_NOTE = 'Standard f\u00fcr neue Suchen. In der Suche \u00e4nderbar.'

export const TravellersPanel = ({ defaults, patchDefaults }: { defaults: Defaults, patchDefaults: PatchDefaults }) => (
	<div className="settings-panel">
		<p className="caption">Standard f&uuml;r neue Suchen und Preisalarme. In der Suche &auml;nderbar.</p>
		<TravellerEditor
			travellers={defaults.travellers}
			onChange={next => patchDefaults({ travellers: next })}
		/>
		<PanelCard title="Klasse">
			<fieldset className="segmented" aria-label="Standardklasse">
				<button
					type="button" aria-pressed={!defaults.firstClass}
					onClick={() => patchDefaults({ firstClass: false })}
				>2. Klasse</button>
				<button
					type="button" aria-pressed={defaults.firstClass}
					onClick={() => patchDefaults({ firstClass: true })}
				>1. Klasse</button>
			</fieldset>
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
)

export const FiltersPanel = ({ defaults, patchDefaults }: { defaults: Defaults, patchDefaults: PatchDefaults }) => (
	<div className="settings-panel">
		<p className="caption">
			{SEARCH_DEFAULT_NOTE}
		</p>
		<FilterFields filters={defaults.filters} onChange={filters => patchDefaults({ filters })} />
	</div>
)

type OperatorSettingInfo = Pick<OperatorProvider, 'id' | 'name' | 'role'>
type PriceProviderInfo = { id: string, name: string }
export type PriceProviderKey = 'hiddenTicketSellers' | 'hiddenReservationProviders'

export const ProvidersPanel = ({ settings, operators, ticketSellers, reservationProviders, setOperator, setPriceProvider }: {
	settings: Settings
	operators: readonly OperatorSettingInfo[]
	ticketSellers: readonly PriceProviderInfo[]
	reservationProviders: readonly PriceProviderInfo[]
	setOperator: (providerId: string, enabled: boolean) => void
	setPriceProvider: (key: PriceProviderKey, providerId: string, enabled: boolean) => void
}) => {
	const hiddenOperators = settings.defaults.filters.hiddenOperators
	const trainOperators = operators.filter(provider => provider.role !== 'journey-seller')
	const journeySellers = operators.filter(provider => provider.role === 'journey-seller')
	return (
		<div className="settings-panel">
			<ProviderRole
				title="Im Suchvergleich"
				caption={<>Aus blendet den Anbieter &uuml;berall aus, auch in Preisalarmen.</>}
				providers={trainOperators}
				hidden={hiddenOperators}
				onToggle={setOperator}
			/>
			<ProviderRole
				title={'Eigenst\u00e4ndige Auslandssuche'}
				caption={<>Sucht passende Auslandsverbindungen auch ohne DB.</>}
				providers={journeySellers}
				hidden={hiddenOperators}
				onToggle={setOperator}
			/>
			<ProviderRole
				title="Ticket-Shops beim Buchen"
				caption={<>Automatisch gepr&uuml;ft. Nur vollst&auml;ndige Preise k&ouml;nnen die DB-Wahl ersetzen.</>}
				providers={ticketSellers}
				hidden={settings.hiddenTicketSellers}
				onToggle={(id, enabled) => setPriceProvider('hiddenTicketSellers', id, enabled)}
			/>
			<ProviderRole
				title="Sitzplatz-Reservierung"
				caption="Separate Reservierungen auf gepr&uuml;ften Routen."
				providers={reservationProviders}
				hidden={settings.hiddenReservationProviders}
				onToggle={(id, enabled) => setPriceProvider('hiddenReservationProviders', id, enabled)}
			/>
		</div>
	)
}

export const SortPanel = ({ defaults, patchDefaults }: { defaults: Defaults, patchDefaults: PatchDefaults }) => {
	const { primary, more } = sortChoices()
	const sortOption = (choice: (typeof primary)[number]) => (
		<SortOption
			key={choice.value}
			choice={choice}
			checked={defaults.sort === choice.value}
			onPick={() => patchDefaults({ sort: choice.value })}
		/>
	)
	return (
		<div className="settings-panel">
			<p className="caption">
				Standard f&uuml;r neue Suchen. In der Liste &auml;nderbar.
			</p>
			<div className="sort-options" role="radiogroup" aria-label="Standardsortierung">
				{primary.map(sortOption)}
				<details className="sort-more" open={more.some(choice => choice.value === defaults.sort) || undefined}>
					<summary><span>Weitere Sortierungen</span><span className="caption num">{more.length}</span></summary>
					<fieldset className="sort-group" aria-label="Weitere Sortierungen">
						{more.map(sortOption)}
					</fieldset>
				</details>
			</div>
		</div>
	)
}

const PRESET_BUTTONS: Array<{ preset: ProductPreset, label: string }> = [
	{ preset: 'all', label: 'Alle' },
	{ preset: 'long', label: 'Fernverkehr' },
	{ preset: 'regional', label: 'Nahverkehr' },
]

export const ProductsPanel = ({ defaults, patchDefaults }: { defaults: Defaults, patchDefaults: PatchDefaults }) => {
	const preset = presetOf(defaults.products)
	const setPreset = (next: ProductPreset): void => {
		const products = presetProducts(next)
		if (products) {
			patchDefaults({ products })
		}
	}
	const { maxTransfers, minTransferMinutes } = defaults
	return (
		<div className="settings-panel">
			<p className="caption">{SEARCH_DEFAULT_NOTE}</p>
			<fieldset className="segmented" aria-label="Zugarten">
				{PRESET_BUTTONS.map(button => (
					<button key={button.preset} type="button" aria-pressed={preset === button.preset} onClick={() => setPreset(button.preset)}>{button.label}</button>
				))}
			</fieldset>
			<div className="chips">
				{ALL_PRODUCTS.map(product => (
					<label key={product} className="chip">
						<input
							type="checkbox"
							checked={defaults.products.includes(product)}
							onChange={() => patchDefaults({ products: toggledProducts(defaults.products, product) })}
						/>
						{PRODUCT_LABELS[product]}
					</label>
				))}
			</div>
			<div className="filter-field-row">
				<label className="filter-field">
					<span className="caption">Umstiege h&ouml;chstens</span>
					<select value={maxTransfers ?? ''} onChange={event => patchDefaults({ maxTransfers: optionalNumber(event.target.value) })}>
						<option value="">Ohne Limit</option>
						<option value="0">Direkt</option>
						<option value="1">Maximal 1</option>
						<option value="2">Maximal 2</option>
						{maxTransfers !== null && maxTransfers > 2 && <option value={maxTransfers}>Maximal {maxTransfers}</option>}
					</select>
				</label>
				<label className="filter-field">
					<span className="caption">Mindest-Umsteigezeit</span>
					<select value={minTransferMinutes ?? ''} onChange={event => patchDefaults({ minTransferMinutes: optionalNumber(event.target.value) })}>
						<option value="">DB-Standard</option>
						{TRANSFER_MINUTES.map(minutes => <option key={minutes} value={minutes}>mind. {minutes} min</option>)}
						{customTransferMinutes(minTransferMinutes) && <option value={minTransferMinutes}>mind. {minTransferMinutes} min</option>}
					</select>
				</label>
			</div>
		</div>
	)
}

export const DayViewPanel = ({ settings, onChange }: { settings: Settings, onChange: (next: Settings) => void }) => (
	<div className="settings-panel">
		<p className="caption">Standard f&uuml;r neue Suchen mit Zeitraum. Im Schritt Tag &auml;nderbar.</p>
		<fieldset className="segmented is-wrap preference-options" aria-label="Tagesansicht">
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
		</fieldset>
	</div>
)

export const LanguagePanel = ({ settings, onChange }: { settings: Settings, onChange: (next: Settings) => void }) => (
	<div className="settings-panel">
		<p className="caption">Gilt sofort f&uuml;r die ganze App.</p>
		<fieldset className="segmented" aria-label="Sprache">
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
		</fieldset>
	</div>
)

export type VoucherDraft = { amount: string, minimum: string }
export const EMPTY_VOUCHER_DRAFT: VoucherDraft = { amount: '', minimum: '' }

/** The draft as a voucher, or null while it is not a valid one. */
const draftVoucher = (draft: VoucherDraft): { amount: number, minimum: number } | null => {
	const amount = parseEuro(draft.amount)
	const minimum = parseEuro(draft.minimum)
	if (amount === null || amount <= 0 || minimum === null || minimum < 0) {
		return null
	}
	return { amount, minimum }
}

export const VoucherSettings = ({ defaults, patchDefaults, draft, onDraft, open }: {
	defaults: Defaults
	patchDefaults: PatchDefaults
	draft: VoucherDraft
	onDraft: (next: VoucherDraft) => void
	/** Open from the start, where the vouchers are all the panel has to offer. */
	open?: boolean
}) => {
	const voucher = draftVoucher(draft)
	const addVoucher = (): void => {
		if (!voucher) {
			return
		}
		patchDefaults({ vouchers: sortVouchers([...defaults.vouchers, voucher]) })
		onDraft(EMPTY_VOUCHER_DRAFT)
	}
	return (
		<details className="account-vouchers" open={open}>
			<summary>
				<span className="disclosure-row-copy">
					<strong>DB-Gutschein</strong>
					<span className="caption">{voucherValue(defaults)}</span>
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
						{defaults.vouchers.map((item, index) => (
							<li key={`${item.amount}-${item.minimum}-${index}`} className="voucher-row">
								<span className="num">{voucherLabel(item)}</span>
								<button
									type="button"
									className="icon-button"
									aria-label={`Gutschein ${voucherLabel(item)} entfernen`}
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
				<fieldset className="voucher-add" aria-label="Gutschein hinzuf&uuml;gen">
					<label className="field">
						<span className="caption">{'Betrag in \u20ac'}</span>
						<input
							type="text"
							inputMode="decimal"
							placeholder="10"
							value={draft.amount}
							aria-label="Gutscheinbetrag in Euro"
							onChange={event => onDraft({ ...draft, amount: event.target.value })}
						/>
					</label>
					<label className="field">
						<span className="caption">{'ab Bestellwert in \u20ac'}</span>
						<input
							type="text"
							inputMode="decimal"
							placeholder="29,99"
							value={draft.minimum}
							aria-label="Mindestbestellwert in Euro"
							onChange={event => onDraft({ ...draft, minimum: event.target.value })}
						/>
					</label>
					<button type="button" className="chip-button" disabled={!voucher} onClick={addVoucher}>
						<PlusIcon /> Gutschein
					</button>
				</fieldset>
			</div>
		</details>
	)
}

export const DataPanel = ({ sync, vouchers }: { sync?: SyncSettingsProps, vouchers: ReactNode }) => {
	if (sync) {
		return <SyncSettings {...sync} accountContent={vouchers} />
	}
	return (
		<div className="settings-panel">
			<section className="card">
				<h3 className="settings-card-title">DB-Gutscheine</h3>
				<p className="caption">DB-Anmeldung nur in der Android- und iOS-App.</p>
				{vouchers}
			</section>
		</div>
	)
}
