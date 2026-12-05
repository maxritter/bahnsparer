import { type FormEvent, type MouseEvent, useEffect, useId, useRef, useState } from 'react'
import { daysInRange } from '../lib/calendar.js'
import { formatEuro, formatTimeOfDay, OCCUPANCY_LABELS } from '../lib/filters.js'
import { BAHNCARD_LABELS, PRODUCT_LABELS, shortDate, travellerSummary, WEEKDAYS_SHORT } from '../lib/labels.js'
import { connectionShopLink, dayShopLink } from '../lib/shop-link.js'
import { watchedDays } from '../lib/watch-check.js'
import {
	alertFound, alertPromise, coverage, heldLabel, lastMove, rateLabel, sinceLabel,
	watchDayRows, watchGridCells, watchSeries,
} from '../lib/watch-view.js'
import {
	ALL_PRODUCTS, DEFAULT_REPEAT_WEEKS, MAX_REPEAT_WEEKS, allTravellersHaveDeutschlandTicket, noFilters,
	type FareFilters, type Watch, type WatchConfig,
} from '../lib/types.js'
import { FareGrid } from './FareGrid.js'
import { FilterFields } from './FilterBar.js'
import type { OperatorProvider } from '../lib/operators.js'
import { PriceHistoryChart } from './PriceHistoryChart.js'
import { windowLabel } from './SearchWhen.js'
import { Sheet } from './Sheet.js'
import { WatchResults } from './WatchResults.js'
import { CheckIcon, CopyIcon, ExternalIcon, PauseIcon, PencilIcon, PlayIcon, RepeatIcon, SlidersIcon } from './Icons.js'
import { DeleteDialog } from './DeleteDialog.js'
import { ExternalBookingAction } from './ExternalBookingAction.js'

/** "Mo, Do" for a rule, in week order rather than the order they were tapped. */
const weekdayNames = (weekdays: number[]): string =>
	[...weekdays].sort((a, b) => a - b).map(day => WEEKDAYS_SHORT[day]).join(', ')

/**
 * The days a watch still covers - "11.-17. Sep." for a range, "Fr, 14. Aug."
 * for one day, never "1 Tage".
 */
export const spanLabel = (watch: WatchConfig, today: string): string => {
	if (watch.repeat && watch.repeat.weekdays.length > 0) {
		const count = watchedDays(watch, today).length
		return `Jeden ${weekdayNames(watch.repeat.weekdays)} \u00b7 ${count} ${count === 1 ? 'Termin' : 'Termine'}`
	}
	if (!watch.dates || watch.dates.length === 0) return `N\u00e4chste ${watch.days} Tage`
	const upcoming = watch.dates.filter(isoDay => isoDay >= today).sort((a, b) => a.localeCompare(b))
	if (upcoming.length === 0) {
		const dates = [...watch.dates].sort((a, b) => a.localeCompare(b))
		const last = dates[dates.length - 1]
		return dates.length === 1 ? shortDate(last) : `${dates.length} Termine bis ${shortDate(last)}`
	}
	if (upcoming.length === 1) return shortDate(upcoming[0])
	const first = upcoming[0]
	const last = upcoming[upcoming.length - 1]
	if (daysInRange(first, last).length === upcoming.length) {
		return windowLabel({ kind: 'range', from: first, to: last })
	}
	return `${upcoming.length} Termine ab ${shortDate(first)}`
}

/** "BC 25": the card, without the class the ticket line already states. */
const bahncardShort = (label: string): string =>
	label.replace('BahnCard ', 'BC ').replace(/, \d\. Kl\.$/, '')

/** "1 Erwachsener (BC 25) - 2. Klasse - nur ICE": the fare question, once. */
const optionsLabel = (watch: WatchConfig): string => {
	const cards = watch.options.travellers
		.map(traveller => traveller.bahncard)
		.filter((card): card is NonNullable<typeof card> => card !== null)
	const who = travellerSummary(watch.options.travellers.map(traveller => traveller.type)) +
		(cards.length > 0 ? ` (${bahncardShort(BAHNCARD_LABELS[cards[0]])})` : '')
	const parts = [who, watch.options.firstClass ? '1. Klasse' : '2. Klasse']
	if (watch.options.maxTransfers === 0) parts.push('direkt')
	else if (typeof watch.options.maxTransfers === 'number') parts.push(`max. ${watch.options.maxTransfers} Umst.`)
	if (watch.options.bikeCarriage) parts.push('mit Fahrrad')
	if (watch.options.deutschlandTicketOnly) parts.push('nur D-Ticket')
	if (watch.options.products.length === 1 && watch.options.products[0] === 'ICE') {
		parts.push('nur ICE')
	} else if (watch.options.products.length !== ALL_PRODUCTS.length) {
		parts.push(watch.options.products.map(product => PRODUCT_LABELS[product]).join('/'))
	}
	for (const stop of watch.options.via) parts.push(`\u00fcber ${stop.name}`)
	return parts.join(' \u00b7 ')
}

/**
 * Every filter the watch carries, as chips.
 *
 * A watch keeps the filters that were active when it was created, and the
 * background check honours them - so a watch made under "Abfahrt ab 06:00"
 * really does only report morning fares. Unsaid, that watch looks like it
 * covers the whole day and its silence reads as a broken background check.
 *
 * All of them, not the five that happened to be listed: a watch filtered to
 * "hoechstens 30 min Umstieg" or "nur Nachtzuege" was silently narrower than
 * its own card claimed, which is the same bug one level quieter.
 */
export const filterChips = (filters: FareFilters): string[] => {
	const parts: string[] = []
	if (filters.departureAfterMinutes !== null) parts.push(`ab ${formatTimeOfDay(filters.departureAfterMinutes)} Uhr`)
	if (filters.departureBeforeMinutes !== null) parts.push(`Abfahrt bis ${formatTimeOfDay(filters.departureBeforeMinutes)} Uhr`)
	if (filters.arrivalAfterMinutes !== null) parts.push(`Ankunft ab ${formatTimeOfDay(filters.arrivalAfterMinutes)} Uhr`)
	if (filters.arrivalBeforeMinutes !== null) parts.push(`an bis ${formatTimeOfDay(filters.arrivalBeforeMinutes)} Uhr`)
	if (filters.maxDurationHours !== null) parts.push(`h\u00f6chstens ${filters.maxDurationHours} h`)
	if (filters.maxTransferWaitMinutes !== null) parts.push(`max. ${filters.maxTransferWaitMinutes} min Wartezeit`)
	if (filters.excludeBus) parts.push('ohne Bus')
	// The word, not the level: "Auslastung bis 2" was a number out of a scale
	// the card never showed.
	if (filters.maxOccupancy !== null) {
		parts.push(`h\u00f6chstens ${OCCUPANCY_LABELS[filters.maxOccupancy] ?? filters.maxOccupancy} Auslastung`)
	}
	if (filters.excludeDisrupted) parts.push('schwere St\u00f6rungen ausgeblendet')
	if (filters.overnight === 'only') parts.push('nur Nachtzug')
	else if (filters.overnight === 'exclude') parts.push('ohne Nachtzug')
	return parts
}

/** The lowest fare a watch has ever recorded, for a watch that is over. */
const lowestEver = (watch: Watch): number | null => {
	let low: number | null = null
	for (const points of Object.values(watch.observations ?? {})) {
		for (const point of points) if (low === null || point.price < low) low = point.price
	}
	return low
}

const nativeMoney = (price: { amount: number, currency: string }): string => {
	const amount = Number.isInteger(price.amount)
		? String(price.amount)
		: price.amount.toFixed(2).replace('.', ',')
	return `${amount} ${price.currency}`
}

/**
 * What a watch says about itself before it is opened (P2): one line with the
 * route and the price, one line with the days and what the price did. Paused
 * and ended watches (P7) collapse to the route and one caption. Also the
 * selector row of the wide layout, where the list only picks (PD1).
 */
export const WatchLines = ({ watch, today, now = Date.now(), compact = false }: {
	watch: Watch
	today: string
	now?: number
	compact?: boolean
}) => {
	const rows = watchDayRows(watch, today, now)
	const series = watchSeries(watch, today)
	const cheapest = rows.find(row => row.cheapest) ?? null
	const move = lastMove(series)
	const title = watch.label || `${watch.origin.name} \u2192 ${watch.destination.name}`
	const provider = cheapest?.observation?.provider
	const span = spanLabel(watch, today)
	const expired = rows.length === 0

	if (compact) {
		const dates = [...(watch.dates ?? [])].sort((a, b) => a.localeCompare(b))
		const last = dates[dates.length - 1]
		const low = lowestEver(watch)
		return (
			<span className="watch-row-copy">
				<strong>{title}</strong>
				<span className="caption">
					{expired
						? (
							<>
								abgelaufen
								{last && <> {'\u00b7'} letzter Termin {shortDate(last)}</>}
								{low !== null && <> {'\u00b7'} Tiefstpreis war {formatEuro(low)}&nbsp;&euro;</>}
							</>
						)
						: (
							<>
								{span} {'\u00b7'} pausiert
								{cheapest?.observation && <> {'\u00b7'} zuletzt {formatEuro(cheapest.observation.price)}&nbsp;&euro;</>}
							</>
						)}
				</span>
			</span>
		)
	}

	return (
		<>
			<span className="watch-row-line">
				<strong className="watch-row-title">{title}</strong>
				{cheapest?.observation
					? (
						<strong className="num watch-row-price">
							{provider?.approximation && '\u2248 '}{formatEuro(cheapest.observation.price)}&nbsp;&euro;
						</strong>
					)
					: <span className="caption watch-row-none">Noch kein Preis</span>}
			</span>
			<span className="watch-row-line">
				<span className="caption">
					{span}
					{provider
						? <> {'\u00b7'} {provider.name}{provider.originalPrice && <> {'\u00b7'} {nativeMoney(provider.originalPrice)}</>}</>
						: watch.threshold !== null && <> {'\u00b7'} Limit {formatEuro(watch.threshold)}&nbsp;&euro;</>}
				</span>
				{move
					? (
						<span className={`caption watch-row-delta${move.delta < 0 ? ' is-down' : ''}`}>
							{move.delta < 0 ? '\u25bc' : '\u25b2'} {formatEuro(Math.abs(move.delta))}&nbsp;&euro;
						</span>
					)
					: provider?.approximation
						? <span className="caption watch-row-delta">{rateLabel(provider.approximation.observedOn, today)}</span>
						: cheapest?.observation && <span className="caption watch-row-delta">unver&auml;ndert</span>}
			</span>
		</>
	)
}

export type WatchPanel = 'results' | 'filters'

/**
 * One price alert (2026-08 design, P2-P5, P7): the watched price is the
 * biggest figure on the card, the limit a quiet line, the travel days the
 * search calendar's own grid, and maintenance one row of tools at the foot.
 *
 * Everything on it is derived from `watch.observations` - what the background
 * run actually found - so the card has no fare logic of its own to get wrong.
 */
export const WatchCard = ({
	watch, today, ownsDeutschlandTicket, compact = false, markedDay, openPanel, openNonce, operators = [],
	now = Date.now(), native = true, layout = 'row',
	onRemove, onPatch, onClone,
}: {
	watch: Watch
	/** Competing operators, so a watch can switch each one off. */
	operators?: OperatorProvider[]
	today: string
	ownsDeutschlandTicket: boolean
	/** Paused and ended watches collapse to one line with one action until opened. */
	compact?: boolean
	/** The travel day a tapped notification was about, or null. */
	markedDay?: string | null
	/** A panel the card should open by itself - after a clone, or after an alert. */
	openPanel?: WatchPanel | null
	/** Changes on every fresh instruction, so a repeated one is not a no-op. */
	openNonce?: number
	now?: number
	/** Android or iOS: the only platforms with background checks to promise. */
	native?: boolean
	/** A row that opens in place, or the pane beside the list on a wide screen (PD1). */
	layout?: 'row' | 'pane'
	onRemove: (id: string) => void
	onPatch: (id: string, part: Partial<WatchConfig>) => void
	onClone: (id: string) => void
}) => {
	const watchOwnsDeutschlandTicket = allTravellersHaveDeutschlandTicket(watch.options.travellers) ||
		(watch.options.travellers.every(traveller => traveller.deutschlandTicket === undefined) &&
			ownsDeutschlandTicket)
	const [open, setOpen] = useState(false)
	const [editingLimit, setEditingLimit] = useState(false)
	const [limitDraft, setLimitDraft] = useState('')
	const [limitError, setLimitError] = useState<string | null>(null)
	const [repeatWeeksDraft, setRepeatWeeksDraft] = useState<string | null>(null)
	const [renaming, setRenaming] = useState(false)
	/** A watch without a weekday rule shows the rule's controls only on request. */
	const [repeatOpen, setRepeatOpen] = useState(false)
	const repeatId = useId()
	const [resultsOpen, setResultsOpen] = useState(false)
	const [pickedDay, setPickedDay] = useState<string | null>(null)
	const [filterSheet, setFilterSheet] = useState<'edit' | 'clone' | null>(null)
	const [filterDraft, setFilterDraft] = useState<FareFilters>(watch.filters)
	const card = useRef<HTMLElement | null>(null)
	const panel = useRef<HTMLDivElement | null>(null)
	const arriving = useRef<'card' | 'results' | null>(null)

	// A card told to open opens itself and brings the right thing into view:
	// the found line after an alert, the filter sheet after a clone. That is the
	// whole of the notification hand-off - the alert names a watch and a day.
	useEffect(() => {
		if (!openPanel) return
		setOpen(true)
		if (openPanel === 'filters') {
			setFilterDraft(watch.filters)
			setFilterSheet('clone')
			arriving.current = 'card'
			return
		}
		setPickedDay(markedDay ?? null)
		setResultsOpen(true)
		arriving.current = 'card'
		// The filters are the watch's own; the effect answers an instruction, not
		// a filter change.
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [openPanel, openNonce])

	// Runs after the target has actually rendered, which is the only moment it
	// can be scrolled to. Guarded rather than assumed: jsdom has no scrollIntoView.
	useEffect(() => {
		if (!arriving.current) return
		const target = arriving.current === 'results' ? panel.current ?? card.current : card.current
		arriving.current = null
		if (typeof target?.scrollIntoView === 'function') {
			target.scrollIntoView({ block: 'start', behavior: 'smooth' })
		}
	}, [open, resultsOpen, pickedDay])

	const rows = watchDayRows(watch, today, now)
	const series = watchSeries(watch, today)
	const { priced, total } = coverage(rows)
	const cheapest = rows.find(row => row.cheapest) ?? null
	const move = lastMove(series)
	const route = `${watch.origin.name} \u2192 ${watch.destination.name}`
	const title = watch.label || route
	const expired = total === 0
	const off = watch.paused || expired
	// Not "Termin vorbei": the coverage line already says that, and the two
	// answer different questions - which days, and whether anything still runs.
	const status = expired ? 'Abgelaufen' : watch.paused ? 'Pausiert' : 'Aktiv'
	const chips = filterChips(watch.filters)
	const repeat = watch.repeat
	const weeks = repeat?.weeks ?? DEFAULT_REPEAT_WEEKS
	const span = spanLabel(watch, today)
	const provider = cheapest?.observation?.provider
	const markedRow = markedDay ? rows.find(row => row.isoDay === markedDay) ?? null : null
	const found = markedRow ? alertFound(watch, markedRow) : null
	const single = rows.length === 1
	const cells = single ? [] : watchGridCells(rows, today, { recurring: repeat !== undefined })

	const bookHref = (row: typeof cheapest): string | null => {
		if (!row?.observation || row.observation.provider) return null
		const connection = row.observation.connection
		return connection
			? connectionShopLink(watch.origin, watch.destination, connection.departure, watch.options, {
				direct: connection.changes === 0,
				ownsDeutschlandTicket: watchOwnsDeutschlandTicket,
			})
			: dayShopLink(watch.origin, watch.destination, row.isoDay, watch.options, {
				ownsDeutschlandTicket: watchOwnsDeutschlandTicket,
			})
	}

	/**
	 * Adds or removes one weekday; the last one removed drops the rule. The
	 * controls stay on the card while that happens, so the chip just tapped
	 * does not vanish under the finger.
	 */
	const toggleWeekday = (day: number): void => {
		const current = repeat?.weekdays ?? []
		const next = current.indexOf(day) === -1
			? [...current, day].sort((a, b) => a - b)
			: current.filter(item => item !== day)
		if (next.length === 0) setRepeatOpen(true)
		onPatch(watch.id, next.length === 0 ? { repeat: undefined } : { repeat: { weekdays: next, weeks } })
	}

	const startLimitEdit = (): void => {
		setLimitDraft(watch.threshold === null ? '' : String(watch.threshold))
		setLimitError(null)
		setEditingLimit(true)
	}
	const saveLimit = (event: FormEvent<HTMLFormElement>): void => {
		event.preventDefault()
		const value = limitDraft.trim()
		if (value === '') {
			onPatch(watch.id, { threshold: null })
			setEditingLimit(false)
			setLimitError(null)
			return
		}
		if (!/^\d+(?:[.,]\d{1,2})?$/.test(value)) {
			setLimitError('Gib einen Preis mit h\u00f6chstens zwei Nachkommastellen ein.')
			return
		}
		const threshold = Number(value.replace(',', '.'))
		if (!Number.isFinite(threshold) || threshold <= 0) {
			setLimitError('Das Preislimit muss gr\u00f6\u00dfer als 0 \u20ac sein.')
			return
		}
		onPatch(watch.id, { threshold })
		setEditingLimit(false)
		setLimitError(null)
	}

	const openFilters = (): void => {
		setFilterDraft(watch.filters)
		setFilterSheet('edit')
	}
	const applyFilters = (): void => {
		onPatch(watch.id, { filters: filterDraft })
		setFilterSheet(null)
	}

	const pickDay = (isoDay: string): void => {
		setPickedDay(isoDay)
		setResultsOpen(true)
		arriving.current = 'results'
	}

	/** One tap inside the summary must not also toggle the row. */
	const oneAction = (event: MouseEvent<HTMLButtonElement>, act: () => void): void => {
		event.preventDefault()
		event.stopPropagation()
		act()
	}

	const stateChip = <span className={`watch-state${off ? ' is-off' : ''}`}>{status}</span>

	/** The open card's head (P3): route, the fare question, the state. */
	const head = (
		<span className="watch-row-line is-head">
			<span className="watch-row-copy">
				<strong>{title}</strong>
				<span className="caption">
					{watch.label && <>{route} {'\u00b7'} </>}
					{span} {'\u00b7'} {optionsLabel(watch)}
				</span>
			</span>
			{stateChip}
		</span>
	)

	const collapsed = <WatchLines watch={watch} today={today} now={now} />

	/** A paused or ended watch as one line with exactly one action (P7). */
	const oneLiner = (
		<span className="watch-row-line">
			<WatchLines watch={watch} today={today} now={now} compact />
			{expired
				? (
					<button type="button" className="chip-button" onClick={event => oneAction(event, () => onClone(watch.id))}>
						Duplizieren
					</button>
				)
				: (
					<button type="button" className="chip-button" onClick={event => oneAction(event, () => onPatch(watch.id, { paused: false }))}>
						<PlayIcon /> Weiter
					</button>
				)}
		</span>
	)

	const recurring = repeat !== undefined && repeat.weekdays.length > 0
	const weekdayBlock = (
		<div className="watch-repeat" id={repeatId}>
			<span className="caption is-strong">Wochentage</span>
			<div className="watch-weekdays" role="group" aria-label="Wochentage">
				{WEEKDAYS_SHORT.map((name, day) => (
					<button
						key={name}
						type="button"
						className="chip-button"
						aria-pressed={(repeat?.weekdays ?? []).indexOf(day) !== -1}
						onClick={() => toggleWeekday(day)}
					>
						{name}
					</button>
				))}
			</div>
			<span className="caption">
				{repeat && repeat.weekdays.length > 0
					? <>{weeks} Wochen im Voraus {'\u00b7'} {total} {total === 1 ? 'Termin' : 'Termine'} {'\u00b7'} verl&auml;ngert sich automatisch</>
					: <>Aus {'\u2013'} es gelten die Reisetage oben.</>}
			</span>
			<label className="watch-weeks">
				Wochen im Voraus
				<input
					type="number" inputMode="numeric" min="1" max={MAX_REPEAT_WEEKS} step="1"
					value={repeatWeeksDraft ?? String(weeks)}
					disabled={!repeat}
					aria-label={`Wochen im Voraus f\u00fcr ${title}`}
					onChange={event => {
						const next = event.target.value
						setRepeatWeeksDraft(next)
						if (next === '') return
						const parsed = Number(next)
						if (!repeat || !Number.isFinite(parsed)) return
						const clamped = Math.max(1, Math.min(MAX_REPEAT_WEEKS, Math.round(parsed)))
						onPatch(watch.id, { repeat: { weekdays: repeat.weekdays, weeks: clamped } })
					}}
					onBlur={() => setRepeatWeeksDraft(null)}
				/>
			</label>
			{/* Only at the cap, or while someone types past it: below it the
			    sentence answers a question nobody asked. */}
			{(weeks >= MAX_REPEAT_WEEKS || Number(repeatWeeksDraft ?? 0) > MAX_REPEAT_WEEKS) && (
				<span className="caption">Weiter als {MAX_REPEAT_WEEKS} Wochen im Voraus liegen noch keine Preise vor.</span>
			)}
		</div>
	)

	const priceFact = found && markedRow
		? (
			// The line a tapped alert lands on (P4): what the price did, the day
			// and the price it replaced, one hand-off. The rest of the card stays
			// below it, so nothing is lost by arriving here.
			<>
				<p className="hint watch-found">
					<CheckIcon /> {found.lead}: <strong className="num">{formatEuro(found.price)}&nbsp;&euro;</strong>
					{found.limitNote && <> {'\u00b7'} {found.limitNote}</>}
				</p>
				<div className="watch-fact is-price">
					<span className="watch-fact-copy">
						<span className="caption">{shortDate(markedRow.isoDay)} {'\u00b7'} g&uuml;nstigste Fahrt</span>
						{found.previousPrice !== null && (
							<span className="caption">vorher {formatEuro(found.previousPrice)}&nbsp;&euro;</span>
						)}
					</span>
					<strong className="num watch-fare">{formatEuro(found.price)}&nbsp;&euro;</strong>
				</div>
				{bookHref(markedRow) && (
					<ExternalBookingAction className="book is-block watch-found-book" href={bookHref(markedRow) as string}>
						Bei bahn.de &ouml;ffnen <ExternalIcon />
					</ExternalBookingAction>
				)}
				<span className="caption">
					Der Preis ist unverbindlich {'\u2013'} die DB best&auml;tigt ihn im Checkout.
				</span>
			</>
		)
		: cheapest?.observation
			? (
				<div className="watch-fact is-price">
					<span className="watch-fact-copy">
						<span className="caption">
							{single
								? 'Aktuell g\u00fcnstigste Fahrt'
								: <>{repeat ? 'G\u00fcnstigster Termin' : 'G\u00fcnstigster Tag'} {'\u00b7'} {shortDate(cheapest.isoDay)}</>}
						</span>
						{/*
						  * What the price DID, which is the line idealo's Merkzettel
						  * leads with. "unveraendert seit" in words, never a delta of
						  * 0,00 - nothing has been measured twice yet, and a zero would
						  * claim it had.
						  */}
						{move
							? (
								<span className={`caption watch-delta${move.delta < 0 ? ' is-down' : ''}`}>
									{move.delta < 0 ? '\u25bc' : '\u25b2'} {formatEuro(Math.abs(move.delta))}&nbsp;&euro; {sinceLabel(move.at, now)}
								</span>
							)
							: <span className="caption">unver&auml;ndert {heldLabel(series[series.length - 1].at, now)}</span>}
						{/*
						  * The outcome the traveller otherwise subtracts by hand: how far
						  * the cheapest fare is from the limit (2026-08-30 critique).
						  */}
						{watch.threshold !== null && (
							<span className="caption watch-gap">
								{cheapest.observation.price > watch.threshold
									? <>Noch {formatEuro(cheapest.observation.price - watch.threshold)}&nbsp;&euro; &uuml;ber deinem Limit</>
									: <>{formatEuro(watch.threshold - cheapest.observation.price)}&nbsp;&euro; unter deinem Limit</>}
							</span>
						)}
					</span>
					<strong className="num watch-fare">
						{provider?.approximation && '\u2248 '}{formatEuro(cheapest.observation.price)}&nbsp;&euro;
					</strong>
					{provider && (
						<span className="caption watch-provenance">
							{provider.name}
							{provider.originalPrice && <> {'\u00b7'} {nativeMoney(provider.originalPrice)}</>}
							{provider.approximation && <> {'\u00b7'} {rateLabel(provider.approximation.observedOn, today)}</>}
						</span>
					)}
				</div>
			)
			: (
				<div className="watch-fact is-price">
					<span className="caption">Noch kein Preis erfasst</span>
				</div>
			)

	const limitFact = (
		<div className="watch-fact is-limit">
			{editingLimit
				? (
					<form className="watch-limit-editor" onSubmit={saveLimit}>
						<label>
							Preislimit
							<span className="watch-limit-input">
								<input
									type="text"
									inputMode="decimal"
									value={limitDraft}
									placeholder="ohne Limit"
									aria-label={`Preislimit f\u00fcr ${title}`}
									aria-invalid={limitError !== null}
									autoFocus
									onChange={event => { setLimitDraft(event.target.value); setLimitError(null) }}
								/>
								<span>&euro;</span>
							</span>
						</label>
						{limitError && <p className="error" role="alert">{limitError}</p>}
						<div className="watch-limit-actions">
							<button type="submit" className="is-primary">Speichern</button>
							<button
								type="button"
								onClick={() => { setEditingLimit(false); setLimitError(null) }}
							>
								Abbrechen
							</button>
						</div>
					</form>
				)
				: (
					<>
						<span className="caption watch-limit-line">
							{watch.threshold === null
								? 'Jeder neue Tiefstpreis'
								: <>Dein Limit <strong className="num">{formatEuro(watch.threshold)}&nbsp;&euro;</strong></>}
						</span>
						<button
							type="button"
							className="link-button caption"
							aria-label={watch.threshold === null ? 'Limit setzen' : 'Limit \u00e4ndern'}
							onClick={startLimitEdit}
						>
							{watch.threshold === null ? 'Limit setzen' : '\u00c4ndern'}
						</button>
					</>
				)}
		</div>
	)

	const results = (
		<div className="watch-panel" ref={panel}>
			<WatchResults
				rows={rows}
				origin={watch.origin}
				destination={watch.destination}
				options={watch.options}
				ownsDeutschlandTicket={watchOwnsDeutschlandTicket}
				markedDay={pickedDay ?? markedDay}
				today={today}
			/>
		</div>
	)

	const body = (
		<>
			{/* The manage actions as one row of icon tools under the head (P3,
			    2026-09 audit), each named by its label: pause, duplicate, rename,
			    filters, the weekday rule, and delete at the far end. */}
			<div className="watch-head-tools" role="group" aria-label="Preisalarm verwalten">
				<button
					type="button"
					className="icon-button watch-tool"
					aria-label={watch.paused ? 'Fortsetzen' : 'Pausieren'}
					onClick={() => onPatch(watch.id, { paused: !watch.paused })}
				>
					{watch.paused ? <PlayIcon /> : <PauseIcon />}
				</button>
				<button
					type="button"
					className="icon-button watch-tool"
					aria-label="Duplizieren"
					onClick={() => onClone(watch.id)}
				>
					<CopyIcon />
				</button>
				<button
					type="button"
					className="icon-button watch-tool"
					aria-label="Name &auml;ndern"
					aria-pressed={renaming}
					onClick={() => setRenaming(true)}
				>
					<PencilIcon />
				</button>
				<button
					type="button"
					className="icon-button watch-tool"
					aria-label="Filter bearbeiten"
					aria-haspopup="dialog"
					onClick={openFilters}
				>
					<SlidersIcon />
				</button>
				{/* A commuter's weekdays already sit on the card (P5); everyone
				    else opens the rule from here. */}
				{!recurring && (
					<button
						type="button"
						className="icon-button watch-tool"
						aria-label="Wiederholung"
						aria-expanded={repeatOpen}
						aria-controls={repeatId}
						onClick={() => setRepeatOpen(open => !open)}
					>
						<RepeatIcon />
					</button>
				)}
				<DeleteDialog
					triggerLabel="L&ouml;schen"
					triggerAriaLabel={`${title} l\u00f6schen`}
					triggerClassName="icon-button watch-tool is-danger"
					title="Preisalarm l&ouml;schen?"
					description={`${route} und der bisherige Preisverlauf werden dauerhaft entfernt.`}
					onConfirm={() => onRemove(watch.id)}
				/>
			</div>
			{renaming && (
				<label className="watch-rename-editor">
					<span className="caption">Name</span>
					<input
						type="text"
						autoFocus
						defaultValue={watch.label ?? ''}
						placeholder={`${watch.origin.name} nach ${watch.destination.name}`}
						aria-label="Name dieses Preisalarms"
						onBlur={event => { onPatch(watch.id, { label: event.target.value.trim() || undefined }); setRenaming(false) }}
						onKeyDown={event => { if (event.key === 'Enter') event.currentTarget.blur() }}
					/>
				</label>
			)}

			{chips.length > 0 && (
				<ul className="watch-filters" aria-label="Filter dieses Preisalarms">
					{chips.map(chip => <li key={chip}>{chip}</li>)}
				</ul>
			)}
			{watch.filters.minPunctualPercent !== null && (
				<div className="watch-filter-row is-inert">
					<span className="caption">Nur in der Tagesansicht, nicht im Hintergrund</span>
					<ul className="watch-filters" aria-label="Filter, die im Hintergrund nicht gelten">
						<li>ab {watch.filters.minPunctualPercent}&nbsp;% p&uuml;nktlich</li>
					</ul>
				</div>
			)}

			{/* A commuter's weekdays sit on the card itself (P5); every other
			    watch shows the rule once its head tool asked for it. */}
			{(recurring || repeatOpen) && weekdayBlock}

			<div className="watch-facts">
				{priceFact}
				{limitFact}
			</div>

			{series.length > 0 && (
				<div className="watch-history">
					<PriceHistoryChart series={series} threshold={watch.threshold} now={now} />
				</div>
			)}

			{/* The travel days as the search calendar draws them (P3); a single
			    day skips the grid and lists its one fare directly. Nothing is
			    listed before the first price - the block above already says so. */}
			{single
				? priced > 0 && results
				: rows.length > 0 && (
					<div className="watch-days">
						<FareGrid
							cells={cells}
							markDay={markedDay ?? undefined}
							selectedDay={pickedDay ?? undefined}
							caption="Reisetage"
							action=", Verbindung anzeigen"
							onOpenDay={cell => pickDay(cell.isoDay)}
						/>
						{priced > 0 && (
							<details
								className="disclosure watch-results-group"
								open={resultsOpen}
								onToggle={event => setResultsOpen(event.currentTarget.open)}
							>
								<summary>
									Alle Preise
									<span className="caption">{priced} von {total} Tagen mit Preis</span>
								</summary>
								{results}
							</details>
						)}
					</div>
				)}

			{!found && bookHref(cheapest) && (
				<div className="watch-tools">
					<ExternalBookingAction className="book is-quiet watch-book" href={bookHref(cheapest) as string}>
						<ExternalIcon /> Bei bahn.de &ouml;ffnen
					</ExternalBookingAction>
				</div>
			)}

			<p className="caption watch-promise">{alertPromise(watch, native)}</p>

			{expired && (
				// A dated watch outlives its own trip. Saying so beats a card that
				// silently stops updating and reads as a broken background check.
				<p className="caption">Wird nicht mehr gepr&uuml;ft.</p>
			)}
			{watch.paused && <p className="caption">Wird erst nach dem Fortsetzen wieder gepr&uuml;ft.</p>}

			<Sheet
				open={filterSheet !== null}
				title="Filter"
				action={(
					<button
						type="button"
						className="link-button"
						onClick={() => setFilterDraft(operators.length > 0
							? noFilters()
							: { ...noFilters(), hiddenOperators: filterDraft.hiddenOperators })}
					>
						Zur&uuml;cksetzen
					</button>
				)}
				onClose={() => setFilterSheet(null)}
				footer={(
					<>
						<button type="button" className="is-primary" onClick={applyFilters}>&Uuml;bernehmen</button>
						<p className="caption">Diese Filter gelten auch im Hintergrund.</p>
					</>
				)}
			>
				<p className="caption">
						{filterSheet === 'clone'
							? 'Du bearbeitest eine Kopie; das Original bleibt unver\u00e4ndert.'
							: 'Eine Filter\u00e4nderung startet den Preisverlauf neu.'}
				</p>
				<FilterFields operators={operators} filters={filterDraft} onChange={setFilterDraft} />
			</Sheet>
		</>
	)

	if (layout === 'pane') {
		return (
			<article
				ref={card}
				className={`watch watch-pane${watch.paused ? ' is-paused' : ''}${found ? ' is-alerted' : ''}`}
			>
				{head}
				{body}
			</article>
		)
	}

	return (
		<details
			className={`watch-row${compact ? ' is-compact' : ' is-active'}${found ? ' is-alerted' : ''}`}
			open={open}
			onToggle={event => setOpen(event.currentTarget.open)}
		>
			<summary>{open ? head : compact ? oneLiner : collapsed}</summary>
			<article ref={card} className={`watch watch-row-body${watch.paused ? ' is-paused' : ''}`}>
				{body}
			</article>
		</details>
	)
}
