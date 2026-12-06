import { PRODUCT_LABELS } from '../lib/labels.js'
import {
	ALL_PRODUCTS, LONG_DISTANCE_PRODUCTS, REGIONAL_PRODUCTS, canHoldDeutschlandTicket,
	type FareOptions, type ProductKey,
} from '../lib/types.js'
import { TravellerEditor } from './TravellerEditor.js'
import type { DbApi } from '../lib/db-api.js'
import { Group, isUnlisted, selectNumber, SwitchRow } from './SearchOptionsParts.js'
import { RouteGroup, TRANSFER_CHOICE_VALUES, TRANSFER_CHOICES } from './SearchOptionsRoute.js'

export { TRANSFER_MINUTES, VIA_DWELL_MINUTES } from './SearchOptionsRoute.js'

type ProductPreset = 'all' | 'long' | 'regional' | 'custom'

const presetOf = (products: ProductKey[]): ProductPreset => {
	const same = (a: ProductKey[]): boolean =>
		a.length === products.length && a.every(product => products.includes(product))
	if (same(ALL_PRODUCTS)) {
		return 'all'
	}
	if (same(LONG_DISTANCE_PRODUCTS)) {
		return 'long'
	}
	if (same(REGIONAL_PRODUCTS)) {
		return 'regional'
	}
	return 'custom'
}

const TrainPresets = ({ preset, onPreset }: { preset: ProductPreset, onPreset: (next: ProductPreset) => void }) => (
	<fieldset className="segmented" aria-label="Zugarten">
		<button type="button" aria-pressed={preset === 'all'} onClick={() => onPreset('all')}>Alle</button>
		<button type="button" aria-pressed={preset === 'long'} onClick={() => onPreset('long')}>Fernverkehr</button>
		<button type="button" aria-pressed={preset === 'regional'} onClick={() => onPreset('regional')}>Nahverkehr</button>
	</fieldset>
)

const productsFor = (preset: ProductPreset): ProductKey[] | null => {
	if (preset === 'all') {
		return [...ALL_PRODUCTS]
	}
	if (preset === 'long') {
		return [...LONG_DISTANCE_PRODUCTS]
	}
	if (preset === 'regional') {
		return [...REGIONAL_PRODUCTS]
	}
	return null
}

const toggledProducts = (products: ProductKey[], product: ProductKey): ProductKey[] => {
	const next = products.includes(product)
		? products.filter(key => key !== product)
		: ALL_PRODUCTS.filter(key => key === product || products.includes(key))
	// An empty product list would ask DB for nothing at all.
	return next.length ? next : [product]
}

const ticketCaption = (holders: number, capable: number): string => (holders > 0 && holders < capable
	? `${holders} von ${capable} Personen \u2013 je Person unter Reisende`
	: 'Berechnet nur die Z\u00fcge, die das Ticket nicht abdeckt.')

type Patch = (part: Partial<FareOptions>) => void

const DeutschlandTicketSwitch = ({ options, patch }: { options: FareOptions, patch: Patch }) => {
	const ticketCapable = options.travellers.filter(canHoldDeutschlandTicket).length
	const ticketHolders = options.travellers.filter(traveller => traveller.deutschlandTicket === true).length
	return (
		<SwitchRow
			checked={ticketHolders > 0}
			onChange={on => patch({
				travellers: options.travellers.map(traveller => ({
					...traveller,
					deutschlandTicket: on && canHoldDeutschlandTicket(traveller),
				})),
			})}
			label="Deutschlandticket vorhanden"
			caption={ticketCaption(ticketHolders, ticketCapable)}
		/>
	)
}

const CompareFirstClassSwitch = ({ checked, onChange }: {
	checked?: boolean
	onChange?: (next: boolean) => void
}) => {
	if (checked === undefined || !onChange) {
		return null
	}
	return (
		<SwitchRow
			checked={checked}
			onChange={onChange}
			label="1. Klasse im Vergleich zeigen"
			caption="zeigt den 1.-Klasse-Preis in der Liste"
		/>
	)
}

const ClassGroup = ({ firstClass, patch, compareFirstClass, onCompareFirstClass }: {
	firstClass: boolean
	patch: Patch
	compareFirstClass?: boolean
	onCompareFirstClass?: (next: boolean) => void
}) => (
	<Group title="Klasse">
		<fieldset className="segmented" aria-label="Klasse">
			<button
				type="button" aria-pressed={!firstClass}
				onClick={() => patch({ firstClass: false })}
			>2. Klasse</button>
			<button
				type="button" aria-pressed={firstClass}
				onClick={() => patch({ firstClass: true, deutschlandTicketOnly: false })}
			>1. Klasse</button>
		</fieldset>
		{/* Only beside a second-class search: in first class there is
		    nothing to compare against. */}
		{!firstClass && <CompareFirstClassSwitch checked={compareFirstClass} onChange={onCompareFirstClass} />}
	</Group>
)

const TicketSwitches = ({ options, patch, travellersOnly, ticketSwitch }: {
	options: FareOptions
	patch: Patch
	travellersOnly: boolean
	ticketSwitch: React.ReactNode
}) => (
	<div className="option-group option-switches">
		{travellersOnly && <h3 className="filter-section-title">Tickets &amp; Mitnahme</h3>}
		<SwitchRow
			checked={options.bikeCarriage}
			onChange={bikeCarriage => patch({ bikeCarriage })}
			label="Fahrradmitnahme"
			caption={options.bikeCarriage ? 'Die Fahrradkarte kaufst du beim Anbieter dazu.' : undefined}
		/>
		{/* The ticket lives on the person (TravellerEditor), but behind
		    "Aendern" nobody found it - "gibt es eine Option einzutragen,
		    dass man ein Deutschlandticket besitzt?" (user report, 1.16.0,
		    2026-09-07). This switch sets it for everyone who can hold one;
		    a mixed group keeps its per-person choice and says so. */}
		{!travellersOnly && ticketSwitch}
		<SwitchRow
			checked={options.deutschlandTicketOnly}
			onChange={on => patch({
				deutschlandTicketOnly: on,
				...(on ? { firstClass: false } : {}),
			})}
			label="Nur D-Ticket-Verbindungen"
		/>
		{!travellersOnly && <SwitchRow
			checked={options.arriveBy}
			onChange={arriveBy => patch({ arriveBy })}
			label="Nach Ankunft suchen"
			caption={'z.\u00a0B. bis 14:00 am Ziel sein'}
		/>}
	</div>
)

const TravellerGroups = ({ options, patch, travellersOnly, compareFirstClass, onCompareFirstClass }: {
	options: FareOptions
	patch: Patch
	travellersOnly: boolean
	compareFirstClass?: boolean
	onCompareFirstClass?: (next: boolean) => void
}) => {
	const ticketSwitch = <DeutschlandTicketSwitch options={options} patch={patch} />
	return (
		<>
			<Group title="Reisende">
				{travellersOnly && ticketSwitch}
				<TravellerEditor
					travellers={options.travellers}
					layout={travellersOnly ? 'fields' : 'compact'}
					onChange={travellers => patch({ travellers })}
				/>
			</Group>

			<ClassGroup
				firstClass={options.firstClass}
				patch={patch}
				compareFirstClass={compareFirstClass}
				onCompareFirstClass={onCompareFirstClass}
			/>

			<TicketSwitches options={options} patch={patch} travellersOnly={travellersOnly} ticketSwitch={ticketSwitch} />
		</>
	)
}

const CommonGroup = ({ maxTransfers, preset, patch, onPreset }: {
	maxTransfers: number | null
	preset: ProductPreset
	patch: Patch
	onPreset: (next: ProductPreset) => void
}) => (
	<Group title={'Z\u00fcge & Umstiege'}>
		<label className="filter-field"><span className="caption">Umstiege h&ouml;chstens</span>
			<select value={maxTransfers ?? ''} onChange={event => patch({ maxTransfers: selectNumber(event.target.value) })}>
				{TRANSFER_CHOICES.map(choice => <option key={String(choice.value)} value={choice.value ?? ''}>{choice.value === null ? 'Ohne Limit' : choice.label}</option>)}
				{isUnlisted(TRANSFER_CHOICE_VALUES, maxTransfers) && <option value={maxTransfers}>max. {maxTransfers}</option>}
			</select>
		</label>
		<TrainPresets preset={preset} onPreset={onPreset} />
	</Group>
)

const ProductsGroup = ({ products, preset, productsOnly, onPreset, onToggle }: {
	products: ProductKey[]
	preset: ProductPreset
	productsOnly: boolean
	onPreset: (next: ProductPreset) => void
	onToggle: (product: ProductKey) => void
}) => (
	<Group title={productsOnly ? 'Einzelne Verkehrsmittel' : 'Z\u00fcge'}>
		{!productsOnly && <TrainPresets preset={preset} onPreset={onPreset} />}
		<div className="chips">
			{ALL_PRODUCTS.map(product => (
				<label key={product} className="chip">
					<input
						type="checkbox"
						checked={products.includes(product)}
						onChange={() => onToggle(product)}
					/>
					{PRODUCT_LABELS[product]}
				</label>
			))}
		</div>
	</Group>
)

/**
 * Controlled query fields, composed into the traveller and connection sheets.
 * These change the DB question; local result filters still reuse loaded fares.
 * The parent owns the draft and applies it in one step.
 */
export const SearchOptions = ({ options, api, onChange, compareFirstClass, onCompareFirstClass, section = 'all' }: {
	options: FareOptions
	api: DbApi
	onChange: (next: FareOptions) => void
	/**
	 * The additive first-class check for an opened day. One answer for the
	 * whole app - the profile's default - so the switch here writes that
	 * setting rather than a second copy of it.
	 */
	compareFirstClass?: boolean
	onCompareFirstClass?: (next: boolean) => void
	section?: 'all' | 'travellers' | 'common' | 'route' | 'products'
}) => {
	const patch = (part: Partial<FareOptions>): void => onChange({ ...options, ...part })
	const preset = presetOf(options.products)
	const all = section === 'all'

	const setPreset = (next: ProductPreset): void => {
		const products = productsFor(next)
		if (products) {
			patch({ products })
		}
	}

	return (
		<div className="options">
			{(all || section === 'travellers') && (
				<TravellerGroups
					options={options}
					patch={patch}
					travellersOnly={section === 'travellers'}
					compareFirstClass={compareFirstClass}
					onCompareFirstClass={onCompareFirstClass}
				/>
			)}

			{section === 'common' && (
				<CommonGroup maxTransfers={options.maxTransfers} preset={preset} patch={patch} onPreset={setPreset} />
			)}
			{(all || section === 'products') && (
				<ProductsGroup
					products={options.products}
					preset={preset}
					productsOnly={section === 'products'}
					onPreset={setPreset}
					onToggle={product => patch({ products: toggledProducts(options.products, product) })}
				/>
			)}

			{(all || section === 'route') && (
				<RouteGroup options={options} api={api} routeOnly={section === 'route'} patch={patch} />
			)}
		</div>
	)
}
