import { useEffect, useRef, useState } from 'react'
import { StationInput, type StationInputHandle } from './StationInput.js'
import { SearchOptions } from './SearchOptions.js'
import { ConnectionOptions } from './ConnectionOptions.js'
import { activeFilterChips } from './FilterBar.js'
import { SearchWhen } from './SearchWhen.js'
import { RouteChips } from './RouteChips.js'
import { ConfirmationDialog } from './ConfirmationDialog.js'
import { Sheet } from './Sheet.js'
import { ChevronIcon, CloseIcon, PlusIcon, SwapIcon } from './Icons.js'
import { formatEuro } from '../lib/filters.js'
import { travellerSummary } from '../lib/labels.js'
import {
	ALL_PRODUCTS, LONG_DISTANCE_PRODUCTS, REGIONAL_PRODUCTS, type CalendarCell, type FareFilters, type FareOptions, type Station, type Traveller,
} from '../lib/types.js'
import type { OperatorProvider } from '../lib/operators.js'
import { ALL_WEEKDAYS, scanDays, type SearchWindow } from '../lib/calendar.js'
import type { DbApi } from '../lib/db-api.js'
import type { VendoApi } from '../lib/db-vendo.js'
import type { RouteEntry } from '../lib/history.js'

export interface SearchFormProps {
	api: DbApi
	/** Enables pasting a coordinate or map link into the station fields. */
	vendoApi?: VendoApi
	origin: Station | null
	destination: Station | null
	/**
	 * A second station the traveller would equally accept, when they named one.
	 *
	 * The day's list then prices it too, one request per opened day - the
	 * calendar is deliberately not scanned twice (bahnsparer-db-api.md). On a
	 * round trip this one field covers both directions, because the return leg
	 * is the same pair reversed.
	 */
	altDestination: Station | null
	options: FareOptions
	filters: FareFilters
	defaultOptions: FareOptions
	defaultFilters: FareFilters
	operators: OperatorProvider[]
	compareFirstClass: boolean
	outbound: SearchWindow
	inbound: SearchWindow
	returnTrip: boolean
	scanning: boolean
	progress: SearchProgress | null
	stale: boolean
	routes: RouteEntry[]
	/** First day this app offers for a fare scan: today in Europe/Berlin. */
	earliestDay: string
	/** Last day DB is currently selling, or null before the first search. */
	latestDay: string | null
	onOrigin: (station: Station | null) => void
	onDestination: (station: Station | null) => void
	onAltDestination: (station: Station | null) => void
	onSwap: () => void
	onOptions: (next: FareOptions) => void
	onFilters: (next: FareFilters) => void
	/** Writes the ONE first-class comparison setting the profile also edits. */
	onCompareFirstClass: (next: boolean) => void
	onOutbound: (next: SearchWindow) => void
	onInbound: (next: SearchWindow) => void
	onMode: (kind: SearchWindow['kind']) => void
	onReturnTrip: (on: boolean) => void
	/** `resolved` carries stations the form resolved in this same tap. */
	onSubmit: (resolved?: { origin: Station, destination: Station }) => void
	onPickRoute: (route: RouteEntry) => void
	onTogglePin: (id: string) => void
	onRemoveRecent: (ids: string[]) => void
	onRestoreRecent: (routes: RouteEntry[]) => void
}

export interface SearchProgress {
	leg: 'outbound' | 'inbound'
	done: number
	total: number
}

/** "BC 25", "2 mit BC 50" or "2 mit BahnCard" - the party's cards in two words. */
export const bahnCardSummary = (travellers: Traveller[]): string | null => {
	const cards = travellers.flatMap(traveller => (traveller.bahncard ? [traveller.bahncard] : []))
	if (cards.length === 0) return null
	// The class the card was bought for does not change what it is called.
	const kinds = [...new Set(cards.map(card => card.replace(/_[12]$/, '')))]
	const name = kinds.length === 1
		? kinds[0].replace(/^BCB(\d+)$/, 'BC Business $1').replace(/^BC(\d+)$/, 'BC $1')
		: 'BahnCard'
	return cards.length === travellers.length && kinds.length === 1 ? name : `${cards.length} mit ${name}`
}

/** "1 Erwachsener - 2. Klasse - 1. Klasse im Vergleich": the query's one line. */
/** "1 Erwachsener · BC 25 · 2. Klasse" - who travels, as a mark of its own (Tag head, T3). */
export const partySummary = (options: FareOptions): string => [
	travellerSummary(options.travellers.map(traveller => traveller.type)),
	bahnCardSummary(options.travellers),
	options.firstClass ? '1. Klasse' : '2. Klasse',
].filter((part): part is string => part !== null && part !== '').join(' \u00b7 ')

/** The search-shaping facts that change which prices a day shows: train choice and changes. */
const trainChoiceSummary = (options: FareOptions): string | null => {
	if (options.products.length === 1 && options.products[0] === 'ICE') return 'nur ICE'
	if (options.products.length === LONG_DISTANCE_PRODUCTS.length && options.products.every(product => LONG_DISTANCE_PRODUCTS.includes(product))) return 'Fernverkehr'
	if (options.products.length > 0 && options.products.every(product => REGIONAL_PRODUCTS.includes(product))) return 'Nur Nahverkehr'
	return options.products.length < ALL_PRODUCTS.length ? 'Zugauswahl angepasst' : null
}

export const searchFacts = (options: FareOptions): string[] => [
	trainChoiceSummary(options),
	options.maxTransfers === 0
		? 'direkt'
		: options.maxTransfers !== null
			? `max. ${options.maxTransfers} ${options.maxTransfers === 1 ? 'Umstieg' : 'Umstiege'}`
			: null,
].filter((part): part is string => part !== null)

export const optionSummary = (options: FareOptions, compareFirstClass: boolean): string => [
	// Travellers first: who is going is the summary's subject, the class an
	// attribute of it - the design reads "1 Erwachsener - BC 25 - 2. Klasse".
	travellerSummary(options.travellers.map(traveller => traveller.type)),
	bahnCardSummary(options.travellers),
	options.firstClass ? '1. Klasse' : '2. Klasse',
	!options.firstClass && compareFirstClass ? '1. Klasse im Vergleich' : null,
	trainChoiceSummary(options),
	options.maxTransfers === 0
		? 'direkt'
		: options.maxTransfers !== null
			? `max. ${options.maxTransfers} ${options.maxTransfers === 1 ? 'Umstieg' : 'Umstiege'}`
			: null,
	options.travellers.some(traveller => traveller.deutschlandTicket === true)
		? `${options.travellers.filter(traveller => traveller.deutschlandTicket === true).length} mit D-Ticket`
		: null,
	options.bikeCarriage ? 'Fahrrad' : null,
	options.deutschlandTicketOnly ? 'nur D-Ticket' : null,
	options.arriveBy ? 'nach Ankunft' : null,
	...options.via.map(stop => `\u00fcber ${stop.name}`),
].filter(Boolean).join(' \u00b7 ')

export const travellerOptionSummary = (options: FareOptions, compareFirstClass: boolean): string => [
	partySummary(options),
	!options.firstClass && compareFirstClass ? '1. Klasse im Vergleich' : null,
	options.travellers.some(person => person.deutschlandTicket) ? `${options.travellers.filter(person => person.deutschlandTicket).length} mit D-Ticket` : null,
	options.deutschlandTicketOnly ? 'nur D-Ticket' : null,
	options.bikeCarriage ? 'Fahrrad' : null,
].filter(Boolean).join(' \u00b7 ')

export const connectionOptionSummary = (options: FareOptions, filters: FareFilters, operators: OperatorProvider[]): string => {
	const active = activeFilterChips(filters, operators)
	const detour = active.find(label => label.startsWith('Umweg'))
	const other = active.filter(label => label !== detour)
	return [
		trainChoiceSummary(options) ?? 'Alle Zugarten',
		options.maxTransfers === 0 ? 'direkt' : options.maxTransfers !== null ? `max. ${options.maxTransfers} ${options.maxTransfers === 1 ? 'Umstieg' : 'Umstiege'}` : null,
		options.minTransferMinutes !== null ? `mind. ${options.minTransferMinutes} min Umsteigezeit` : null,
		options.arriveBy ? 'Ankunftssuche' : null,
		...options.via.map(stop => `\u00fcber ${stop.name}${stop.dwellMinutes !== null ? ` (mind. ${stop.dwellMinutes} min)` : ''}`),
		detour,
		other[0],
		other.length > 1 ? `+${other.length - 1}` : null,
	].filter(Boolean).join(' \u00b7 ')
}

export const cheapestOf = (cells: CalendarCell[]): number | null => {
	let best: number | null = null
	for (const cell of cells) {
		if (cell.past || cell.partial === true || typeof cell.price !== 'number') continue
		if (best === null || cell.price < best) best = cell.price
	}
	return best
}

/**
 * One line and a bar: a range names the direction and answered day count; a
 * fixed date names the connection load without rendering the Tag calendar.
 * While a range loads, the lowest complete day fare so far stands beside the
 * label and moves as days arrive (2026-09 design, S2).
 */
export const ScanProgress = ({ progress, returnTrip, fixedDay = false, cheapest = null }: {
	progress: SearchProgress
	returnTrip: boolean
	fixedDay?: boolean
	/** Lowest complete day fare answered so far, or null before the first one. */
	cheapest?: number | null
}) => {
	const label = fixedDay
		? returnTrip
			? (progress.leg === 'inbound' ? 'R\u00fcckfahrt wird geladen' : 'Hinfahrt wird geladen')
			: 'Verbindungen werden geladen'
		: returnTrip
			? (progress.leg === 'inbound' ? 'R\u00fcckfahrt wird berechnet' : 'Hinfahrt wird berechnet')
			: 'Preise werden berechnet'
	const value = fixedDay ? 'Reisetag wird gepr\u00fcft' : `${progress.done} von ${progress.total} Tagen`
	return (
		<div className="search-progress">
			<p className="search-progress-copy">
				<span className="search-progress-state">
					<strong aria-live="polite">{label}</strong>
					{typeof cheapest === 'number' && (
						<span className="search-progress-best num">
							bisher ab {formatEuro(cheapest)}{'\u00a0\u20ac'}
						</span>
					)}
				</span>
				<span className="num">{value}</span>
			</p>
			<div
				className={`progress${progress.done === 0 ? ' is-indeterminate' : ''}`}
				role="progressbar"
				aria-label={label}
				aria-valuemin={0}
				aria-valuemax={progress.total}
				aria-valuenow={progress.done}
				aria-valuetext={value}
			>
				<span style={progress.done === 0
					? undefined
					: { transform: `scaleX(${progress.done / Math.max(1, progress.total)})` }} />
			</div>
		</div>
	)
}

/**
 * Route and dates precede two compact option summaries. Each sheet owns a
 * draft; query fields and local filters retain their existing state owners.
 * The result list also keeps its filter-only entry after the search.
 */
export const SearchForm = (props: SearchFormProps) => {
	// Open when a station is already there, so a restored search or a swap does
	// not hide the field holding one of its two destinations.
	const [opened, setOpened] = useState(false)
	const secondStation = opened || props.altDestination !== null
	const setSecondStation = setOpened

	/*
	 * The sheet edits a draft. Uebernehmen hands it over in one step; closing
	 * the sheet any other way keeps the options the card already states.
	 */
	const [panel, setPanel] = useState<'travellers' | 'connections'>('travellers')
	const [draft, setDraft] = useState<{ options: FareOptions, filters: FareFilters, compareFirstClass: boolean } | null>(null)
	const [filtersValid, setFiltersValid] = useState(true)
	const previousProducts = useRef<FareOptions['products'] | null>(null)
	const previousTransfers = useRef<number | null>(null)
	const openOptions = (next: 'travellers' | 'connections'): void => {
		setPanel(next)
		setFiltersValid(true)
		setDraft({ options: props.options, filters: props.filters, compareFirstClass: props.compareFirstClass })
	}
	const draftValid = filtersValid && (draft?.options.travellers.every(person => person.type !== 'JUGENDLICHER' || person.age === undefined || (Number.isInteger(person.age) && person.age >= 15 && person.age <= 26)) ?? true)
	const applyOptions = (): void => {
		if (!draft || !draftValid) return
		props.onOptions(draft.options)
		props.onFilters(draft.filters)
		if (draft.compareFirstClass !== props.compareFirstClass) props.onCompareFirstClass(draft.compareFirstClass)
		setDraft(null)
		setAskDiscard(false)
		previousProducts.current = null
		previousTransfers.current = null
	}
	/*
	 * The X on a changed draft asks first (Max, 2026-09-08): people changed the
	 * party, closed the sheet and never saw the Uebernehmen at its foot.
	 */
	const [askDiscard, setAskDiscard] = useState(false)
	const draftChanged = draft !== null && (
		!filtersValid ||
		JSON.stringify(draft.options) !== JSON.stringify(props.options) ||
		JSON.stringify(draft.filters) !== JSON.stringify(props.filters) ||
		draft.compareFirstClass !== props.compareFirstClass)
	const closeOptions = (): void => {
		if (draftChanged) setAskDiscard(true)
		else setDraft(null)
	}
	const discardOptions = (): void => {
		setAskDiscard(false)
		setDraft(null)
	}

	/*
	 * A search without two resolved stations does not leave the form. The
	 * fields settle on DB's top match by themselves (StationInput), so this
	 * is the rare case of text DB could not match at all - and then the
	 * answer stands where the finger is, above the button, and the field is
	 * marked (Max, 2026-09-17: the alert under the routes went unseen and the
	 * button looked dead).
	 */
	const [missing, setMissing] = useState<{ origin: boolean, destination: boolean } | null>(null)
	useEffect(() => {
		if (missing && (!missing.origin || props.origin) && (!missing.destination || props.destination)) setMissing(null)
	}, [missing, props.origin, props.destination])
	/*
	 * Typed but never picked - the list failed to load, or never showed - is
	 * still a station the traveller named: look it up now and take DB's top
	 * match, as leaving the field would have (report, 2026-09-21: no list
	 * appeared, and the form asked for a pick from it).
	 */
	const originField = useRef<StationInputHandle>(null)
	const destinationField = useRef<StationInputHandle>(null)
	const resolving = useRef(false)
	/** Shown on the button while typed stations are looked up, so the tap is answered. */
	const [resolvingStations, setResolvingStations] = useState(false)
	const submit = async (event: React.FormEvent<HTMLFormElement>): Promise<void> => {
		event.preventDefault()
		if (resolving.current) return
		let origin = props.origin
		let destination = props.destination
		// An empty field cannot resolve: say so in the same tick, without a request.
		const unresolvable = (!origin && !originField.current?.canResolve()) ||
			(!destination && !destinationField.current?.canResolve())
		if (unresolvable) {
			setMissing({ origin: !origin, destination: !destination })
			return
		}
		if (!origin || !destination) {
			resolving.current = true
			setResolvingStations(true)
			try {
				;[origin, destination] = await Promise.all([
					origin ?? originField.current?.resolve() ?? null,
					destination ?? destinationField.current?.resolve() ?? null,
				])
			} finally {
				resolving.current = false
				setResolvingStations(false)
			}
		}
		if (!origin || !destination) {
			setMissing({ origin: !origin, destination: !destination })
			return
		}
		setMissing(null)
		props.onSubmit({ origin, destination })
	}
	const missingText = missing && (missing.origin && missing.destination
		? 'Bitte Start- und Zielbahnhof aus der Liste auswählen.'
		: missing.origin
			? 'Bitte den Startbahnhof aus der Liste auswählen.'
			: 'Bitte den Zielbahnhof aus der Liste auswählen.')

	// The scan asks about every day of the range, so the button's figure and
	// the caption in the date box are the same number by construction.
	const searchDays = props.outbound.kind === 'range'
		? scanDays({ from: props.outbound.from, until: props.outbound.to }, ALL_WEEKDAYS)
		: 0
	const searchLabel = props.returnTrip
		? 'Preise f\u00fcr Hin- und R\u00fcckfahrt suchen'
		: props.outbound.kind === 'range'
			? (searchDays === 1 ? 'Preis f\u00fcr einen Tag suchen' : `Preise f\u00fcr ${searchDays} Tage suchen`)
			// The label names where the search lands: straight on that one day's
			// connections, no Tag step in between.
			: 'Verbindungen am Reisetag zeigen'
	const onlyIce = props.options.products.length === 1 && props.options.products[0] === 'ICE'
	return (
		<>
		{/*
		  * The card keeps the phone's reading width on every screen; from 60 rem
		  * the saved routes stand beside it instead of under the fold (2026-09
		  * design, 5b). Below that the chips follow the form: the form is the
		  * question being asked, the chips are shortcuts to questions asked
		  * before, and above the dates they pushed the primary action below
		  * the fold on a phone.
		  */}
		<div className="search-hub">
		<form className="card search" onSubmit={submit} aria-busy={props.scanning || undefined}>
			{/* One action per row: Tauschen beside Start, Plus beside Ziel,
			    Entfernen beside the second destination (2026-08 design). */}
			<div className="field-row">
				<StationInput
					api={props.api} vendoApi={props.vendoApi} label="Startbahnhof" placeholder="Von"
					value={props.origin} onChange={props.onOrigin}
					invalid={missing?.origin === true}
					ref={originField}
				/>
				<button
					type="button"
					className="icon-button field-action swap"
					aria-label="Start und Ziel tauschen"
					onClick={props.onSwap}
				>
					<SwapIcon />
				</button>
			</div>
			<div className="field-row">
				<StationInput
					api={props.api} vendoApi={props.vendoApi} label="Zielbahnhof" placeholder="Nach"
					value={props.destination} onChange={props.onDestination}
					invalid={missing?.destination === true}
					ref={destinationField}
				/>
				{/* Keep the optional destination discoverable in the empty form. Once
				    its row exists, that row's own Entfernen replaces this action. */}
				{!secondStation
					? (
						<button
							type="button"
							className="icon-button field-action"
							aria-label="Weiteres Ziel hinzuf&uuml;gen"
							onClick={() => setSecondStation(true)}
						>
							<PlusIcon />
						</button>
					)
					: <span className="field-action-space" aria-hidden="true" />}
			</div>

			{secondStation && (
				<div className="field-row">
					<StationInput
						api={props.api} vendoApi={props.vendoApi}
						label="Zweiter Zielbahnhof" placeholder="Oder nach"
						value={props.altDestination} onChange={props.onAltDestination}
					/>
					<button
						type="button"
						className="icon-button field-action"
						aria-label="Zweites Ziel entfernen"
						onClick={() => { setSecondStation(false); props.onAltDestination(null) }}
					>
						<CloseIcon />
					</button>
				</div>
			)}
			{secondStation && props.altDestination && props.destination && (
				<p className="caption">
					Der Kalender zeigt Preise nach {props.destination.name}.
					{' '}Das zweite Ziel erscheint in der Verbindungsliste.
					{props.returnTrip && <> Die R&uuml;ckfahrt startet dann wahlweise in{' '}
						{props.destination.name} oder {props.altDestination.name}.</>}
				</p>
			)}

			<SearchWhen
				outbound={props.outbound}
				inbound={props.inbound}
				returnTrip={props.returnTrip}
				earliestDay={props.earliestDay}
				latestDay={props.latestDay}
				onOutbound={props.onOutbound}
				onInbound={props.onInbound}
				onReturnTrip={props.onReturnTrip}
				onMode={props.onMode}
			/>

			<div className="search-option-rows">
				<button type="button" className="disclosure-row" aria-haspopup="dialog" disabled={props.scanning} onClick={() => openOptions('travellers')}>
					<span className="disclosure-row-copy"><strong>Reisende &amp; Tickets</strong><span className="caption">{travellerOptionSummary(props.options, props.compareFirstClass)}</span></span><ChevronIcon />
				</button>
				<button type="button" className="disclosure-row" aria-haspopup="dialog" disabled={props.scanning} onClick={() => openOptions('connections')}>
					<span className="disclosure-row-copy"><strong>Verbindungen &amp; Filter</strong><span className="caption">{connectionOptionSummary(props.options, props.filters, props.operators)}</span></span><ChevronIcon />
				</button>
			</div>

			{/*
			  * The two shortcuts write through to the same option state the
			  * sheet edits - they are query options, not filters, which is why
			  * they are not in the Filter sheet.
			  */}
			<div className="search-quick-options" role="group" aria-label="Schnellauswahl">
				<label className="chip">
					<input
						type="checkbox"
						checked={onlyIce}
						disabled={props.scanning}
						onChange={() => {
							if (!onlyIce) previousProducts.current = [...props.options.products]
							props.onOptions({ ...props.options, products: onlyIce ? previousProducts.current ?? [...ALL_PRODUCTS] : ['ICE'] })
							if (onlyIce) previousProducts.current = null
						}}
					/>
					Nur ICE
				</label>
				<label className="chip">
					<input
						type="checkbox"
						checked={props.options.maxTransfers === 0}
						disabled={props.scanning}
						onChange={() => {
							if (props.options.maxTransfers !== 0) previousTransfers.current = props.options.maxTransfers
							props.onOptions({ ...props.options, maxTransfers: props.options.maxTransfers === 0 ? previousTransfers.current : 0 })
						}}
					/>
					Nur direkt
				</label>
			</div>

			{missingText && <p className="error search-error" role="alert">{missingText}</p>}
			<button type="submit" className="is-primary is-block search-submit" disabled={props.scanning || resolvingStations}>
				{props.scanning || resolvingStations ? 'Suche l\u00e4uft ...' : props.stale ? 'Preise neu laden' : searchLabel}
			</button>
			{props.scanning && props.outbound.kind === 'day' && (
				<ScanProgress
					progress={props.progress ?? { leg: 'outbound', done: 0, total: 1 }}
					returnTrip={props.returnTrip}
					fixedDay
				/>
			)}
		</form>

		<div className="search-routes">
			<RouteChips routes={props.routes} onPick={props.onPickRoute} onTogglePin={props.onTogglePin}
				onRemoveRecent={props.onRemoveRecent} onRestoreRecent={props.onRestoreRecent} />
		</div>
		</div>

		<Sheet
			open={draft !== null}
			title={panel === 'travellers' ? 'Reisende & Tickets' : 'Verbindungen & Filter'}
			className="search-options-sheet"
			onClose={closeOptions}
			footer={(
				<>
					<button type="button" className="is-primary is-block" onClick={applyOptions} disabled={!draftValid}>
						&Uuml;bernehmen
					</button>
					<p className="caption">{panel === 'travellers' ? 'Der 1.-Klasse-Vergleich gilt auch als Profilstandard.' : 'Zugwahl, Umstiege und Route brauchen eine neue Suche. Filter wirken auf die geladenen Ergebnisse.'}</p>
				</>
			)}
		>
			{draft && panel === 'travellers' && (
				<><SearchOptions
					section="travellers"
					options={draft.options}
					api={props.api}
					onChange={options => setDraft(current => current ? { ...current, options } : null)}
					compareFirstClass={draft.compareFirstClass}
					onCompareFirstClass={compareFirstClass => setDraft(current => current ? { ...current, compareFirstClass } : null)}
				/>{!draftValid && <p className="error" role="alert">Das Alter muss zwischen 15 und 26 Jahren liegen.</p>}</>
			)}
			{draft && panel === 'connections' && <ConnectionOptions
				options={draft.options} filters={draft.filters} defaultOptions={props.defaultOptions} defaultFilters={props.defaultFilters}
				api={props.api} operators={props.operators} returnTrip={props.returnTrip}
				onOptions={options => setDraft(current => current ? { ...current, options } : null)}
				onFilters={filters => setDraft(current => current ? { ...current, filters } : null)}
				onValidityChange={setFiltersValid}
			/>}
		</Sheet>
		<ConfirmationDialog
			open={askDiscard}
			title={'\u00c4nderungen \u00fcbernehmen?'}
			description={'Du hast Reisende oder Optionen ge\u00e4ndert. Ohne \u00dcbernehmen sucht die App weiter mit dem, was die Karte zeigt.'}
			cancelLabel="Verwerfen"
			confirmLabel={'\u00dcbernehmen'}
			confirmDisabled={!draftValid}
			onClose={() => setAskDiscard(false)}
			onCancel={discardOptions}
			onConfirm={applyOptions}
		/>
		</>
	)
}
