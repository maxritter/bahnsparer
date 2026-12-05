import { useId, useRef, useState } from 'react'
import { addDays, daysInRange, MAX_RANGE_DAYS } from '../lib/calendar.js'
import { longDate } from '../lib/labels.js'
import type { DbApi } from '../lib/db-api.js'
import type { VendoApi } from '../lib/db-vendo.js'
import { emptyWatchState, type FareFilters, type FareOptions, type Station, type Watch } from '../lib/types.js'
import { watchableFilters } from '../lib/watch-check.js'
import { parseShopLink } from '../lib/shop-link.js'
import { PlusIcon } from './Icons.js'
import { Sheet } from './Sheet.js'
import { StationInput, type StationInputHandle } from './StationInput.js'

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
	const [mode, setMode] = useState<'day' | 'range'>('day')
	const [day, setDay] = useState(earliestDay)
	const [returnDay, setReturnDay] = useState(addDays(earliestDay, 1))
	const [from, setFrom] = useState(earliestDay)
	const [until, setUntil] = useState(addDays(earliestDay, 6))
	const [threshold, setThreshold] = useState('')
	const [alsoReturn, setAlsoReturn] = useState(false)
	const [error, setError] = useState<string | null>(null)
	const [link, setLink] = useState('')
	const [linkError, setLinkError] = useState<string | null>(null)
	const [linkStatus, setLinkStatus] = useState<string | null>(null)
	const [importedOptions, setImportedOptions] = useState<FareOptions | null>(null)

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

	/** Last day a range may reach: its own length cap, then DB's sales window. */
	const rangeEnd = (start: string): string => {
		const capped = addDays(start, MAX_RANGE_DAYS - 1)
		return ceiling !== null && ceiling < capped ? ceiling : capped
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
		setImportedOptions({
			...options,
			firstClass: parsed.firstClass,
			travellers: parsed.travellers,
			products: parsed.products,
			bikeCarriage: parsed.bikeCarriage,
			deutschlandTicketOnly: parsed.deutschlandTicketOnly,
			maxTransfers: parsed.maxTransfers,
		})
		if (parsed.departure) {
			const importedDay = parsed.departure.slice(0, 10)
			setMode('day')
			setDay(importedDay)
			setAlsoReturn(parsed.returnDay !== null)
			if (parsed.returnDay) setReturnDay(parsed.returnDay)
		}
		setError(null)
		setLinkError(null)
		setLinkStatus(parsed.departure
			? 'Strecke und Reisetage \u00fcbernommen.'
			: 'Strecke und Tarifoptionen \u00fcbernommen.')
		setLink('')
	}

	// Typed but never picked still names a station: resolve it on submit, as the
	// search form does (report, 2026-09-21: no list, then "aus der Liste").
	const originField = useRef<StationInputHandle>(null)
	const destinationField = useRef<StationInputHandle>(null)
	const resolving = useRef(false)
	const submit = async (event: React.FormEvent): Promise<void> => {
		event.preventDefault()
		if (origin && destination) {
			create(origin, destination)
			return
		}
		if ((!origin && !originField.current?.canResolve()) || (!destination && !destinationField.current?.canResolve())) {
			setError('Bitte Start- und Zielbahnhof aus der Liste auswählen.')
			return
		}
		if (resolving.current) return
		resolving.current = true
		try {
			const [resolvedOrigin, resolvedDestination] = await Promise.all([
				origin ?? originField.current?.resolve() ?? null,
				destination ?? destinationField.current?.resolve() ?? null,
			])
			if (!resolvedOrigin || !resolvedDestination) {
				setError('Bitte Start- und Zielbahnhof aus der Liste ausw\u00e4hlen.')
				return
			}
			create(resolvedOrigin, resolvedDestination)
		} finally {
			resolving.current = false
		}
	}

	const create = (origin: Station, destination: Station): void => {
		if (origin.id === destination.id) {
			setError('Start und Ziel m\u00fcssen verschieden sein.')
			return
		}

		const outboundDates = mode === 'day' ? [day] : daysInRange(from, until)
		// Every day the watch would price, both directions, so a return day past
		// the horizon is caught by the same two rules as an outbound one.
		const allDates = alsoReturn && mode === 'day'
			? [...outboundDates, returnDay]
			: outboundDates
		if (allDates.length === 0 || allDates.some(iso => iso < earliestDay)) {
			setError(`Bitte Reisetage ab ${longDate(earliestDay)} w\u00e4hlen. Vergangene Tage k\u00f6nnen nicht gepr\u00fcft werden.`)
			return
		}
		if (ceiling !== null && allDates.some(iso => iso > ceiling)) {
			setError(`DB verkauft aktuell bis ${longDate(ceiling)}. Sp\u00e4tere Tage sind noch nicht im Verkauf.`)
			return
		}
		if (outboundDates.length > MAX_RANGE_DAYS) {
			setError(`Ein Zeitraum umfasst h\u00f6chstens ${MAX_RANGE_DAYS} Reisetage.`)
			return
		}
		if (alsoReturn && mode === 'day' && returnDay < day) {
			setError('Die R\u00fcckfahrt darf nicht vor der Hinfahrt liegen.')
			return
		}

		const parsed = threshold.trim() === '' ? null : Number(threshold.replace(',', '.'))
		if (parsed !== null && (!Number.isFinite(parsed) || parsed <= 0)) {
			setError('Bitte ein Preislimit gr\u00f6\u00dfer als 0 angeben oder das Feld leer lassen.')
			return
		}

		const make = (fromStation: Station, toStation: Station, dates: string[]): Watch => ({
			id: newId(),
			origin: fromStation,
			destination: toStation,
			options: importedOptions ?? options,
			filters: watchableFilters(filters),
			threshold: parsed,
			days: dates.length,
			dates,
			createdAt: Date.now(),
			...emptyWatchState(),
		})

		const added = [make(origin, destination, outboundDates)]
		if (alsoReturn) {
			const inboundDates = mode === 'day' ? [returnDay] : outboundDates
			added.push(make(destination, origin, inboundDates))
		}
		onCreate(added)
		setError(null)
		setOpen(false)
	}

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
				onClick={() => setOpen(true)}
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
					<>
						{error && <p className="error" role="alert">{error}</p>}
						<div className="add-sheet-actions">
							<button type="submit" form={formId} className="is-primary">
								{alsoReturn ? 'Beide Richtungen beobachten' : 'Preisalarm anlegen'}
							</button>
							<button type="button" onClick={close}>Abbrechen</button>
						</div>
					</>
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

				<details className="disclosure add-import">
					<summary>
						bahn.de-Link &uuml;bernehmen
						<span className="caption">Strecke, Reisetage und Tarifoptionen einf&uuml;gen</span>
					</summary>
					<div className="add-import-panel">
						<label className="add-field">
							bahn.de-Suchlink
							<div className="add-inline-action">
								<input
									type="text"
									value={link}
									placeholder="https://www.bahn.de/..."
									aria-label={'bahn.de-Suchlink f\u00fcr Preisalarm'}
									onChange={event => {
										setLink(event.target.value)
										setLinkError(null)
										setLinkStatus(null)
									}}
								/>
								<button type="button" onClick={importLink} disabled={!link.trim()}>
									&Uuml;bernehmen
								</button>
							</div>
						</label>
						{linkError && <p className="error" role="alert">{linkError}</p>}
						{linkStatus && <p className="caption" role="status">{linkStatus}</p>}
					</div>
				</details>

				<section className="add-form-section" aria-labelledby="watch-days-title">
					<h3 id="watch-days-title">Reisetage</h3>
					<div className="segmented" role="group" aria-label="Zeitraum">
						<button type="button" aria-pressed={mode === 'day'} onClick={() => setMode('day')}>
							Ein Tag
						</button>
						<button type="button" aria-pressed={mode === 'range'} onClick={() => setMode('range')}>
							Zeitraum
						</button>
					</div>

					{mode === 'day'
						? (
							<label className="add-field">
								Reisetag
								<input
									type="date"
									value={day}
									min={earliestDay}
									max={ceiling ?? undefined}
									onChange={event => {
										const next = event.target.value
										setDay(next)
										if (returnDay < next) setReturnDay(next)
									}}
								/>
							</label>
						)
						: (
							<div className="add-date-grid">
								<label className="add-field">
									Fr&uuml;hestens
									<input
										type="date"
										value={from}
										min={earliestDay}
										max={ceiling ?? undefined}
										onChange={event => setFrom(event.target.value)}
									/>
								</label>
								<label className="add-field">
									Sp&auml;testens
									<input
										type="date"
										value={until}
										min={from}
										max={rangeEnd(from)}
										onChange={event => setUntil(event.target.value)}
									/>
								</label>
							</div>
						)}

					<label className="switch add-return">
						<input
							type="checkbox"
							checked={alsoReturn}
							onChange={event => setAlsoReturn(event.target.checked)}
						/>
						<span>
							<strong>R&uuml;ckfahrt mitbeobachten</strong>
							<span className="caption">
								{mode === 'day' ? 'Mit eigenem Reisetag.' : 'Im selben Zeitraum, in Gegenrichtung.'}
							</span>
						</span>
					</label>

					{alsoReturn && mode === 'day' && (
						<label className="add-field add-return-day">
							R&uuml;ckfahrt am
							<input
								type="date"
								value={returnDay}
								min={day}
								max={ceiling ?? undefined}
								onChange={event => setReturnDay(event.target.value)}
							/>
						</label>
					)}
				</section>

				<section className="add-form-section" aria-labelledby="watch-limit-title">
					<h3 id="watch-limit-title">Preislimit <span className="caption">optional</span></h3>
					<label className="add-field">
						<span className="sr-only">Preislimit in Euro, optional</span>
						<span className="input-suffix">
							<input
								type="number"
								inputMode="decimal"
								min="0.01"
								step="0.01"
								value={threshold}
								aria-label="Preislimit in Euro, optional"
								placeholder="Ohne Limit"
								onChange={event => setThreshold(event.target.value)}
							/>
							<span aria-hidden="true">{'\u20ac'}</span>
						</span>
					</label>
					<p className="caption">Ohne Limit meldet die App jeden neuen Tiefstpreis.</p>
				</section>

			</form>
			</Sheet>
		</>
	)
}
