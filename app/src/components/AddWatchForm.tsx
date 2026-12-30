import { useCallback, useId, useRef, useState } from 'react'
import { addDays } from '../lib/calendar.js'
import type { DbApi } from '../lib/db-api.js'
import type { VendoApi } from '../lib/db-vendo.js'
import type { FareFilters, FareOptions, Station, Watch } from '../lib/types.js'
import { parseShopLink } from '../lib/shop-link.js'
import {
	WatchDaysSection, WatchLimitSection, WatchLinkImport, WatchTimesSection,
	type WatchDaysValue, type WatchTimeWindow,
} from './AddWatchFormFields.js'
import { buildWatches, fareOptionsFromLink, watchDaysFromLink } from './AddWatchFormRules.js'
import { useStationSubmit } from './AddWatchFormSubmit.js'
import { PlusIcon } from './Icons.js'
import { Sheet } from './Sheet.js'
import { StationInput } from './StationInput.js'

const initialWatchDays = (earliestDay: string): WatchDaysValue => ({
	mode: 'day',
	day: earliestDay,
	returnDay: addDays(earliestDay, 1),
	from: earliestDay,
	until: addDays(earliestDay, 6),
	alsoReturn: false,
})

const timeWindowFromFilters = (filters: FareFilters): WatchTimeWindow => ({
	departureAfterMinutes: filters.departureAfterMinutes,
	departureBeforeMinutes: filters.departureBeforeMinutes,
	arrivalAfterMinutes: filters.arrivalAfterMinutes,
	arrivalBeforeMinutes: filters.arrivalBeforeMinutes,
})

const useWatchTimeWindow = (filters: FareFilters) => {
	const [times, setTimes] = useState<WatchTimeWindow>(() => timeWindowFromFilters(filters))
	const timeValidity = useRef({ departure: true, arrival: true })
	const [timesValid, setTimesValid] = useState(true)
	const reportTimeValidity = useCallback((key: 'departure' | 'arrival', valid: boolean): void => {
		timeValidity.current = { ...timeValidity.current, [key]: valid }
		setTimesValid(timeValidity.current.departure && timeValidity.current.arrival)
	}, [])
	const reportDepartureValidity = useCallback(
		(valid: boolean) => reportTimeValidity('departure', valid),
		[reportTimeValidity],
	)
	const reportArrivalValidity = useCallback(
		(valid: boolean) => reportTimeValidity('arrival', valid),
		[reportTimeValidity],
	)
	const updateTimes = (patch: Partial<WatchTimeWindow>): void => {
		setTimes(current => ({ ...current, ...patch }))
	}
	const resetTimes = (): void => {
		setTimes(timeWindowFromFilters(filters))
		timeValidity.current = { departure: true, arrival: true }
		setTimesValid(true)
	}
	return {
		times, timesValid, reportDepartureValidity, reportArrivalValidity, updateTimes, resetTimes,
	}
}

const WatchSheetFooter = ({
	error, formId, timesValid, alsoReturn, onClose,
}: {
	error: string | null
	formId: string
	timesValid: boolean
	alsoReturn: boolean
	onClose: () => void
}) => (
	<>
		{error && <p className="error" role="alert">{error}</p>}
		<div className="add-sheet-actions">
			<button type="submit" form={formId} className="is-primary" disabled={!timesValid}>
				{alsoReturn ? 'Beide Richtungen beobachten' : 'Preisalarm anlegen'}
			</button>
			<button type="button" onClick={onClose}>Abbrechen</button>
		</div>
	</>
)

/** Start a price watch without walking through the price calendar first. */
export const AddWatchForm = ({
	api, vendoApi, options, filters, earliestDay, latestDay, defaultOpen, newId, onCreate,
}: {
	api: DbApi
	vendoApi: VendoApi
	options: FareOptions
	filters: FareFilters
	earliestDay: string
	latestDay: string | null
	defaultOpen?: boolean
	newId: () => string
	onCreate: (watches: Watch[]) => void
}) => {
	const [open, setOpen] = useState(defaultOpen === true)
	const formId = useId()
	const [origin, setOrigin] = useState<Station | null>(null)
	const [destination, setDestination] = useState<Station | null>(null)
	const [days, setDays] = useState<WatchDaysValue>(() => initialWatchDays(earliestDay))
	const [threshold, setThreshold] = useState('')
	const [error, setError] = useState<string | null>(null)
	const [link, setLink] = useState('')
	const [linkError, setLinkError] = useState<string | null>(null)
	const [linkStatus, setLinkStatus] = useState<string | null>(null)
	const [importedOptions, setImportedOptions] = useState<FareOptions | null>(null)
	const {
		times, timesValid, reportDepartureValidity, reportArrivalValidity, updateTimes, resetTimes,
	} = useWatchTimeWindow(filters)

	/*
	 * How far ahead a watch may reach: DB's own sales horizon when a search has
	 * reported one, and no limit at all before that.
	 *
	 * NEVER `MAX_RANGE_DAYS`. That constant is the per-SEARCH request budget -
	 * fourteen days is fourteen `tagesbestpreis` calls in one burst - and it
	 * says nothing about a watch on a NAMED day, which costs one request per
	 * named date however far away that date is. Borrowing it here refused
	 * exactly the traveller this dialog exists for: someone who already knows
	 * they leave on the 18th, told only "Wert muss kleiner oder gleich
	 * <heute+14> sein" by the date field, with no way past it. Reported from
	 * Duesseldorf on 2026-08-19.
	 *
	 * The range mode still caps its own LENGTH below - that one IS a budget,
	 * because a range is one request per day inside it.
	 */
	const ceiling = latestDay

	const updateDays = (patch: Partial<WatchDaysValue>): void => {
		setDays(current => ({ ...current, ...patch }))
	}

	const importLink = (): void => {
		const parsed = parseShopLink(link)
		if (!parsed) {
			setLinkError('Das sieht nicht nach einem bahn.de-Suchlink aus.')
			setLinkStatus(null)
			return
		}
		setOrigin({ id: parsed.origin.id, extId: '', name: parsed.origin.name })
		setDestination({ id: parsed.destination.id, extId: '', name: parsed.destination.name })
		setImportedOptions(fareOptionsFromLink(options, parsed))
		const importedDays = watchDaysFromLink(parsed)
		if (importedDays) {
			updateDays(importedDays)
		}
		setError(null)
		setLinkError(null)
		setLinkStatus(parsed.departure
			? 'Strecke und Reisetage \u00fcbernommen.'
			: 'Strecke und Tarifoptionen \u00fcbernommen.')
		setLink('')
	}

	const create = (origin: Station, destination: Station): void => {
		if (!timesValid) {
			return
		}
		const result = buildWatches({
			origin,
			destination,
			days: { ...days, earliestDay, ceiling },
			threshold,
			options: importedOptions ?? options,
			filters: { ...filters, ...times },
			newId,
		})
		if (!result.ok) {
			setError(result.error)
			return
		}
		onCreate(result.watches)
		setError(null)
		setOpen(false)
	}

	// Typed but never picked still names a station: resolve it on submit, as the
	// search form does (report, 2026-09-21: no list, then "aus der Liste").
	const { originField, destinationField, submit } = useStationSubmit({
		origin, destination, onStations: create, onError: setError,
	})

	const close = (): void => {
		setOpen(false)
		setError(null)
		setLinkError(null)
		setLinkStatus(null)
	}

	return (
		<>
			<button
				type="button"
				className="chip-button hub-add"
				aria-label="Preisalarm hinzuf&uuml;gen"
				aria-haspopup="dialog"
				onClick={() => {
					resetTimes()
					setOpen(true)
				}}
			>
				<PlusIcon />
				Neu
			</button>

			{/* The same sheet Fahrten adds with (F8): the primary action and the
			    error stay in reach in the footer while the fields scroll. */}
			<Sheet
				open={open}
				title="Preisalarm hinzuf&uuml;gen"
				onClose={close}
				footer={(
					<WatchSheetFooter
						error={error}
						formId={formId}
						timesValid={timesValid}
						alsoReturn={days.alsoReturn}
						onClose={close}
					/>
				)}
			>
			<form id={formId} className="add-form" onSubmit={submit}>
				<section className="add-form-section" aria-labelledby="watch-route-title">
					<h3 id="watch-route-title">Strecke</h3>
					<div className="add-route">
						<StationInput
							api={api} vendoApi={vendoApi}
							label="Startbahnhof" placeholder="Von"
							value={origin} onChange={setOrigin}
							ref={originField}
						/>
						<StationInput
							api={api} vendoApi={vendoApi}
							label="Zielbahnhof" placeholder="Nach"
							value={destination} onChange={setDestination}
							ref={destinationField}
						/>
					</div>
				</section>

				<WatchLinkImport
					link={link}
					linkError={linkError}
					linkStatus={linkStatus}
					onLinkChange={next => {
						setLink(next)
						setLinkError(null)
						setLinkStatus(null)
					}}
					onImport={importLink}
				/>

				<WatchDaysSection value={days} earliestDay={earliestDay} ceiling={ceiling} onChange={updateDays} />

				<WatchTimesSection
					value={times}
					rangeMode={days.mode === 'range'}
					onChange={updateTimes}
					onDepartureValidity={reportDepartureValidity}
					onArrivalValidity={reportArrivalValidity}
				/>

				<WatchLimitSection threshold={threshold} onChange={setThreshold} />

			</form>
			</Sheet>
		</>
	)
}
