import { useRef } from 'react'
import { SearchWhen } from './SearchWhen.js'
import { RouteChips } from './RouteChips.js'
import { ALL_PRODUCTS, type FareFilters, type FareOptions, type Station } from '../lib/types.js'
import type { OperatorProvider } from '../lib/operators.js'
import { ALL_WEEKDAYS, scanDays, type SearchWindow } from '../lib/calendar.js'
import type { DbApi } from '../lib/db-api.js'
import type { VendoApi } from '../lib/db-vendo.js'
import type { RouteEntry } from '../lib/history.js'
import { ScanProgress, type SearchProgress } from './SearchFormProgress.js'
import { missingText, useOptionsDraft, useStationSubmit } from './SearchFormState.js'
import { OptionRows, OptionsSheet, QuickOptions, StationFields } from './SearchFormParts.js'

export { ScanProgress, type SearchProgress } from './SearchFormProgress.js'
export {
	bahnCardSummary, cheapestOf, connectionOptionSummary, optionSummary, partySummary, searchFacts, travellerOptionSummary,
} from './SearchFormSummary.js'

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
	onToggleFavoriteRoute?: (origin: Station, destination: Station) => void
	onRemoveRecent: (ids: string[]) => void
	onRestoreRecent: (routes: RouteEntry[]) => void
}

/** The primary action's label: what the search will do, or that it is running. */
const searchLabel = (returnTrip: boolean, outbound: SearchWindow): string => {
	if (returnTrip) {
		return 'Preise f\u00fcr Hin- und R\u00fcckfahrt suchen'
	}
	if (outbound.kind !== 'range') {
		// The label names where the search lands: straight on that one day's
		// connections, no Tag step in between.
		return 'Verbindungen am Reisetag zeigen'
	}
	// The scan asks about every day of the range, so the button's figure and
	// the caption in the date box are the same number by construction.
	const searchDays = scanDays({ from: outbound.from, until: outbound.to }, ALL_WEEKDAYS)
	return searchDays === 1 ? 'Preis f\u00fcr einen Tag suchen' : `Preise f\u00fcr ${searchDays} Tage suchen`
}

const submitLabel = (busy: boolean, stale: boolean, idle: string): string => {
	if (busy) {
		return 'Suche l\u00e4uft ...'
	}
	return stale ? 'Preise neu laden' : idle
}

const isOnlyIce = (options: FareOptions): boolean => options.products.length === 1 && options.products[0] === 'ICE'

/**
 * The two quick shortcuts remember what they replaced, so switching one off
 * restores the train choice or change limit from before.
 */
const useQuickOptions = (options: FareOptions, onOptions: (next: FareOptions) => void) => {
	const previousProducts = useRef<FareOptions['products'] | null>(null)
	const previousTransfers = useRef<number | null>(null)
	const onlyIce = isOnlyIce(options)
	const direct = options.maxTransfers === 0

	const toggleIce = (): void => {
		if (onlyIce) {
			onOptions({ ...options, products: previousProducts.current ?? [...ALL_PRODUCTS] })
			previousProducts.current = null
			return
		}
		previousProducts.current = [...options.products]
		onOptions({ ...options, products: ['ICE'] })
	}
	const toggleDirect = (): void => {
		if (direct) {
			onOptions({ ...options, maxTransfers: previousTransfers.current })
			return
		}
		previousTransfers.current = options.maxTransfers
		onOptions({ ...options, maxTransfers: 0 })
	}
	const forget = (): void => {
		previousProducts.current = null
		previousTransfers.current = null
	}
	return { onlyIce, direct, toggleIce, toggleDirect, forget }
}

/**
 * Route and dates precede two compact option summaries. Each sheet owns a
 * draft; query fields and local filters retain their existing state owners.
 * The result list also keeps its filter-only entry after the search.
 */
export const SearchForm = (props: SearchFormProps) => {
	const quick = useQuickOptions(props.options, props.onOptions)
	const sheet = useOptionsDraft({
		applied: { options: props.options, filters: props.filters, compareFirstClass: props.compareFirstClass },
		onOptions: props.onOptions,
		onFilters: props.onFilters,
		onCompareFirstClass: props.onCompareFirstClass,
		onApplied: quick.forget,
	})
	const stations = useStationSubmit({ origin: props.origin, destination: props.destination, onSubmit: props.onSubmit })
	const busy = props.scanning || stations.resolvingStations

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
		<form className="card search" onSubmit={stations.submit} aria-busy={props.scanning || undefined}>
			<StationFields
				api={props.api}
				vendoApi={props.vendoApi}
				origin={props.origin}
				destination={props.destination}
				altDestination={props.altDestination}
				returnTrip={props.returnTrip}
				missing={stations.missing}
				originField={stations.originField}
				destinationField={stations.destinationField}
				onOrigin={props.onOrigin}
				onDestination={props.onDestination}
				onAltDestination={props.onAltDestination}
				onSwap={props.onSwap}
			/>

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

			<OptionRows
				options={props.options}
				filters={props.filters}
				operators={props.operators}
				compareFirstClass={props.compareFirstClass}
				disabled={props.scanning}
				onOpen={sheet.openOptions}
			/>

			<QuickOptions
				onlyIce={quick.onlyIce}
				direct={quick.direct}
				disabled={props.scanning}
				onToggleIce={quick.toggleIce}
				onToggleDirect={quick.toggleDirect}
			/>

			{stations.missing && <p className="error search-error" role="alert">{missingText(stations.missing)}</p>}
			<button type="submit" className="is-primary is-block search-submit" disabled={busy}>
				{submitLabel(busy, props.stale, searchLabel(props.returnTrip, props.outbound))}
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
			<RouteChips
				routes={props.routes}
				currentRoute={props.origin && props.destination ? { origin: props.origin, destination: props.destination } : null}
				onPick={props.onPickRoute}
				onTogglePin={props.onTogglePin}
				onToggleFavoriteRoute={props.onToggleFavoriteRoute}
				onRemoveRecent={props.onRemoveRecent}
				onRestoreRecent={props.onRestoreRecent}
			/>
		</div>
		</div>

		<OptionsSheet
			panel={sheet.panel}
			draft={sheet.draft}
			draftValid={sheet.draftValid}
			askDiscard={sheet.askDiscard}
			api={props.api}
			operators={props.operators}
			returnTrip={props.returnTrip}
			defaultOptions={props.defaultOptions}
			defaultFilters={props.defaultFilters}
			onDraft={sheet.updateDraft}
			onValidityChange={sheet.setFiltersValid}
			onApply={sheet.applyOptions}
			onClose={sheet.closeOptions}
			onDiscard={sheet.discardOptions}
			onKeep={sheet.keepDraft}
		/>
		</>
	)
}
