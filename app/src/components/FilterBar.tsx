import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { formatTimeOfDay, parseTimeOfDay, OCCUPANCY_LABELS } from '../lib/filters.js'
import { hasActiveFilters, noFilters, type FareFilters } from '../lib/types.js'
import type { OperatorProvider } from '../lib/operators.js'

/** The word behind each filter step, shared by the bar, the sheet and the chips. */
const EXTRA_DURATION_STEPS = [30, 60, 120, 180]
const DURATION_HOUR_STEPS = [2, 3, 4, 5, 6, 8, 10, 12, 24]
const OCCUPANCY_STEPS = [1, 2, 3]
const PUNCTUAL_STEPS = [50, 60, 70, 80]
const SCORE_STEPS = [40, 50, 60, 70]
const WAIT_STEPS = [10, 20, 30, 60]
const withStoredStep = (steps: readonly number[], current: number | null): number[] =>
	current !== null && !steps.includes(current) ? [...steps, current].sort((a, b) => a - b) : [...steps]
const ignoreValidity = (): void => undefined

const longerLabel = (minutes: number): string =>
	minutes < 60 ? `${minutes} min l\u00e4nger` : `${minutes / 60} h l\u00e4nger`

/** One active filter: its chip label and the filters with exactly it cleared. */
export interface ActiveFilterEntry {
	key: keyof FareFilters
	label: string
	without: FareFilters
}

/**
 * Every active filter as a chip, each removable on its own (2026-08 design).
 *
 * ALL of them, in the bar's own wording - a chip row that lists five of eleven
 * filters makes the hidden six read as inactive. `filterChips` in WatchCard is
 * deliberately not this function: it describes the subset a background check
 * honours, and merging the two would let a watch promise a filter the run
 * ignores.
 */
export const activeFilterEntries = (
	filters: FareFilters,
	operators: OperatorProvider[] = [],
): ActiveFilterEntry[] => {
	const entries: ActiveFilterEntry[] = []
	const add = (key: keyof FareFilters, label: string, cleared: Partial<FareFilters>): void => {
		entries.push({ key, label, without: { ...filters, ...cleared } })
	}
	if (filters.departureAfterMinutes !== null || filters.departureBeforeMinutes !== null) {
		const label = filters.departureAfterMinutes !== null && filters.departureBeforeMinutes !== null
			? `Abfahrt ${formatTimeOfDay(filters.departureAfterMinutes)}\u2013${formatTimeOfDay(filters.departureBeforeMinutes)}`
			: filters.departureAfterMinutes !== null
				? `Abfahrt ab ${formatTimeOfDay(filters.departureAfterMinutes)}`
				: `Abfahrt bis ${formatTimeOfDay(filters.departureBeforeMinutes)}`
		add(filters.departureAfterMinutes !== null ? 'departureAfterMinutes' : 'departureBeforeMinutes', label, {
			departureAfterMinutes: null,
			departureBeforeMinutes: null,
		})
	}
	if (filters.arrivalAfterMinutes !== null || filters.arrivalBeforeMinutes !== null) {
		const label = filters.arrivalAfterMinutes !== null && filters.arrivalBeforeMinutes !== null
			? `Ankunft ${formatTimeOfDay(filters.arrivalAfterMinutes)}\u2013${formatTimeOfDay(filters.arrivalBeforeMinutes)}`
			: filters.arrivalAfterMinutes !== null
				? `Ankunft ab ${formatTimeOfDay(filters.arrivalAfterMinutes)}`
				: `Ankunft bis ${formatTimeOfDay(filters.arrivalBeforeMinutes)}`
		add(filters.arrivalAfterMinutes !== null ? 'arrivalAfterMinutes' : 'arrivalBeforeMinutes', label, {
			arrivalAfterMinutes: null,
			arrivalBeforeMinutes: null,
		})
	}
	if (filters.maxDurationHours !== null) {
		add('maxDurationHours', `h\u00f6chstens ${filters.maxDurationHours} h`, { maxDurationHours: null })
	}
	if (filters.maxExtraDurationMinutes !== null) {
		const detour = filters.maxExtraDurationMinutes
		add('maxExtraDurationMinutes', `Umweg bis ${detour < 60 ? `${detour} min` : `${detour / 60} h`}`, { maxExtraDurationMinutes: null })
	}
	if (filters.maxTransferWaitMinutes !== null) {
		add('maxTransferWaitMinutes', `max. ${filters.maxTransferWaitMinutes} min Wartezeit`, { maxTransferWaitMinutes: null })
	}
	if (filters.maxOccupancy !== null) {
		add('maxOccupancy', `h\u00f6chstens ${OCCUPANCY_LABELS[filters.maxOccupancy] ?? filters.maxOccupancy} Auslastung`, { maxOccupancy: null })
	}
	if (filters.minPunctualPercent !== null) {
		add('minPunctualPercent', `mind. ${filters.minPunctualPercent} % p\u00fcnktlich`, { minPunctualPercent: null })
	}
	if (filters.minScore !== null) {
		add('minScore', `Zuverl\u00e4ssigkeit mind. ${filters.minScore} %`, { minScore: null })
	}
	if (filters.overnight === 'only') add('overnight', 'mit Tageswechsel', { overnight: 'any' })
	else if (filters.overnight === 'exclude') add('overnight', 'ohne Tageswechsel', { overnight: 'any' })
	if (filters.excludeBus) add('excludeBus', 'ohne Bus und SEV', { excludeBus: false })
	if (filters.excludeDisrupted) add('excludeDisrupted', 'schwere St\u00f6rungen ausgeblendet', { excludeDisrupted: false })
	const hiddenProviders = operators.filter(provider => filters.hiddenOperators.includes(provider.id))
	if (hiddenProviders.length > 0) {
		add('hiddenOperators', `${operators.length - hiddenProviders.length}/${operators.length} weitere Anbieter`, { hiddenOperators: [] })
	}
	return entries
}

/** The chip labels alone, for callers that only count or list them. */
export const activeFilterChips = (
	filters: FareFilters,
	operators: OperatorProvider[] = [],
): string[] => activeFilterEntries(filters, operators).map(entry => entry.label)

const TimeWindowFields = ({ label, after, before, onChange, onValidityChange }: {
	label: 'Abfahrt' | 'Ankunft'
	after: number | null
	before: number | null
	onChange: (after: number | null, before: number | null) => void
	onValidityChange: (valid: boolean) => void
}) => {
	const [from, setFrom] = useState(formatTimeOfDay(after))
	const [to, setTo] = useState(formatTimeOfDay(before))
	const [invalid, setInvalid] = useState(false)
	const applied = useRef({ after, before })
	const mounted = useRef(false)

	useEffect(() => {
		// A committed bound can arrive after the next field was edited. Do not
		// replace that newer draft when the parent echoes our own commit.
		if (mounted.current && applied.current.after === after && applied.current.before === before) return
		mounted.current = true
		applied.current = { after, before }
		setFrom(formatTimeOfDay(after))
		setTo(formatTimeOfDay(before))
		setInvalid(false)
		onValidityChange(true)
	}, [after, before, onValidityChange])

	const validate = (start: string, end: string): boolean => {
		const nextAfter = parseTimeOfDay(start)
		const nextBefore = parseTimeOfDay(end)
		const malformed = (start !== '' && nextAfter === null) || (end !== '' && nextBefore === null)
		const reversed = nextAfter !== null && nextBefore !== null && nextBefore <= nextAfter
		const valid = !malformed && !reversed
		setInvalid(!valid)
		onValidityChange(valid)
		return valid
	}
	const commit = (): void => {
		if (!validate(from, to)) return
		const nextAfter = parseTimeOfDay(from)
		const nextBefore = parseTimeOfDay(to)
		applied.current = { after: nextAfter, before: nextBefore }
		onChange(nextAfter, nextBefore)
	}

	return (
		<div className={`filter-time-window${after !== null || before !== null ? ' is-set' : ''}`}>
			<strong>{label}</strong>
			<div className="filter-field-row">
				<label className={`filter-field${after !== null ? ' is-set' : ''}`}>
					<span className="caption">Von</span>
					<input
						type="time" step="60" className="num"
						aria-label={`${label} fr\u00fchestens`}
						aria-invalid={invalid || undefined}
						value={from}
						onChange={event => { setFrom(event.target.value); validate(event.target.value, to) }}
						onBlur={commit}
					/>
				</label>
				<label className={`filter-field${before !== null ? ' is-set' : ''}`}>
					<span className="caption">Bis</span>
					<input
						type="time" step="60" className="num"
						aria-label={`${label} sp\u00e4testens`}
						aria-invalid={invalid || undefined}
						value={to}
						onChange={event => { setTo(event.target.value); validate(from, event.target.value) }}
						onBlur={commit}
					/>
				</label>
			</div>
			{invalid && <p className="error" role="alert">&bdquo;Bis&ldquo; muss nach &bdquo;Von&ldquo; liegen.</p>}
		</div>
	)
}

/**
 * Frequent decisions first, with all criteria on the same scroll surface.
 * Every valid control writes through `onChange` at once;
 * the caller decides whether that is a draft or the list.
 *
 * Not `FilterBar`: Preise and Profil keep the labelled bar, and one component
 * serving two layouts would carry both sets of markup for each of them.
 */
export const FilterFields = ({ filters, operators = [], onChange, onValidityChange, afterTimes, returnTrip = false, resetKey = 0 }: {
	filters: FareFilters
	operators?: OperatorProvider[]
	/** Retained in the public prop shape while callers migrate off preset bands. */
	windows?: Array<{ from: string, to: string }>
	onChange: (next: FareFilters) => void
	onValidityChange?: (valid: boolean) => void
	afterTimes?: ReactNode
	returnTrip?: boolean
	resetKey?: number
}) => {
	const patch = (part: Partial<FareFilters>) => onChange({ ...filters, ...part })
	const numberOrNull = (raw: string): number | null => (raw === '' ? null : Number(raw))
	const durationSteps = filters.maxDurationHours !== null && !DURATION_HOUR_STEPS.includes(filters.maxDurationHours)
		? [...DURATION_HOUR_STEPS, filters.maxDurationHours].sort((left, right) => left - right)
		: DURATION_HOUR_STEPS
	const hasHidden = operators.some(provider => filters.hiddenOperators.includes(provider.id))
	const timeValidity = useRef({ departure: true, arrival: true })
	const reportValidity = useCallback((key: 'departure' | 'arrival', valid: boolean): void => {
		timeValidity.current = { ...timeValidity.current, [key]: valid }
		onValidityChange?.(timeValidity.current.departure && timeValidity.current.arrival)
	}, [onValidityChange])
	const reportDepartureValidity = useCallback(
		(valid: boolean) => reportValidity('departure', valid),
		[reportValidity],
	)
	const reportArrivalValidity = useCallback(
		(valid: boolean) => reportValidity('arrival', valid),
		[reportValidity],
	)
	return (
		<div className="filter-fields">
			<div className="filter-primary" aria-label={'H\u00e4ufige Filter'}>
				<h3 className="filter-section-title">Fahrzeit</h3>
				<label className={`filter-field${filters.maxExtraDurationMinutes !== null ? ' is-set' : ''}`}>
					<span className="caption">Umweg h&ouml;chstens</span>
					<select
						aria-label="Maximale zus&auml;tzliche Fahrzeit gegen&uuml;ber der schnellsten passenden Verbindung"
						value={filters.maxExtraDurationMinutes === null ? '' : String(filters.maxExtraDurationMinutes)}
						onChange={event => patch({ maxExtraDurationMinutes: numberOrNull(event.target.value) })}
					>
						<option value="">Ohne Limit</option>
						{withStoredStep(EXTRA_DURATION_STEPS, filters.maxExtraDurationMinutes).map(minutes => <option key={minutes} value={minutes}>{longerLabel(minutes)}</option>)}
					</select>
				</label>
				<p className="caption">L&auml;nger als die schnellste ansonsten passende Verbindung dieses Tages.</p>
				<div className="filter-field-row">
					<label className={`filter-field${filters.maxDurationHours !== null ? ' is-set' : ''}`}>
						<span className="caption">Dauer h&ouml;chstens</span>
						<select
							aria-label="Maximale Fahrzeit"
							value={filters.maxDurationHours === null ? '' : String(filters.maxDurationHours)}
							onChange={event => patch({ maxDurationHours: numberOrNull(event.target.value) })}
						>
							<option value="">egal</option>
							{durationSteps.map(hours => (
								<option key={hours} value={hours}>{hours} h</option>
							))}
						</select>
					</label>
					<label className={`filter-field${filters.maxTransferWaitMinutes !== null ? ' is-set' : ''}`}>
						<span className="caption">Wartezeit h&ouml;chstens</span>
						<select
							aria-label="Maximale Wartezeit beim Umsteigen"
							value={filters.maxTransferWaitMinutes === null ? '' : String(filters.maxTransferWaitMinutes)}
							onChange={event => patch({ maxTransferWaitMinutes: numberOrNull(event.target.value) })}
						>
							<option value="">egal</option>
							{withStoredStep(WAIT_STEPS, filters.maxTransferWaitMinutes).map(minutes => (
								<option key={minutes} value={minutes}>{minutes} min</option>
							))}
						</select>
					</label>
				</div>
				<h3 className="filter-section-title">Uhrzeiten</h3>
				{returnTrip && <p className="caption">Die Uhrzeiten gelten f&uuml;r Hin- und R&uuml;ckfahrt.</p>}
				<TimeWindowFields
					key={`departure-${resetKey}`}
					label="Abfahrt"
					after={filters.departureAfterMinutes}
					before={filters.departureBeforeMinutes}
					onChange={(after, before) => patch({ departureAfterMinutes: after, departureBeforeMinutes: before })}
					onValidityChange={reportDepartureValidity}
				/>
				<TimeWindowFields
					key={`arrival-${resetKey}`}
					label="Ankunft"
					after={filters.arrivalAfterMinutes}
					before={filters.arrivalBeforeMinutes}
					onChange={(after, before) => patch({ arrivalAfterMinutes: after, arrivalBeforeMinutes: before })}
					onValidityChange={reportArrivalValidity}
				/>
			</div>
			{afterTimes}
			<section className="filter-flat-section" aria-label={'Qualit\u00e4t und Fahrtbedingungen'}>
			<h3 className="filter-section-title">Qualit&auml;t</h3>
			<div className="filter-field-row">
				<label className={`filter-field${filters.minScore !== null ? ' is-set' : ''}`}>
					<span className="caption">Zuverl&auml;ssigkeit mind.</span>
					<select
						aria-label="Zuverl&auml;ssigkeit mindestens"
						value={filters.minScore === null ? '' : String(filters.minScore)}
						onChange={event => patch({ minScore: numberOrNull(event.target.value) })}
					>
						<option value="">egal</option>
						{withStoredStep(SCORE_STEPS, filters.minScore).map(score => (
							<option key={score} value={score}>{score} %</option>
						))}
					</select>
				</label>
				<label className={`filter-field${filters.minPunctualPercent !== null ? ' is-set' : ''}`}>
					<span className="caption">P&uuml;nktlichkeit je Zug mind.</span>
					<select
						aria-label="P&uuml;nktlichkeit je Zug mindestens"
						value={filters.minPunctualPercent === null ? '' : String(filters.minPunctualPercent)}
						onChange={event => patch({ minPunctualPercent: numberOrNull(event.target.value) })}
					>
						<option value="">egal</option>
						{withStoredStep(PUNCTUAL_STEPS, filters.minPunctualPercent).map(percent => (
							<option key={percent} value={percent}>{percent} %</option>
						))}
					</select>
				</label>
			</div>
			<div className="filter-segment" role="group" aria-label="Auslastung h&ouml;chstens">
				<span className="caption is-strong">Auslastung h&ouml;chstens</span>
				<div className="segmented">
					{[null, ...withStoredStep(OCCUPANCY_STEPS, filters.maxOccupancy)].map(level => (
						<button
							key={level ?? 'any'}
							type="button"
							aria-pressed={filters.maxOccupancy === level}
							onClick={() => patch({ maxOccupancy: level })}
						>
							{level === null ? 'egal' : OCCUPANCY_LABELS[level]}
						</button>
					))}
				</div>
			</div>
			<h3 className="filter-section-title">Fahrtbedingungen</h3>
			<div className="filter-segment" role="group" aria-label="Fahrt &uuml;ber Mitternacht">
				<span className="caption is-strong">Fahrt &uuml;ber Mitternacht</span>
				<div className="segmented">
					{([['any', 'egal'], ['only', 'nur'], ['exclude', 'ohne']] as const).map(([value, label]) => (
						<button
							key={value}
							type="button"
							aria-pressed={filters.overnight === value}
							onClick={() => patch({ overnight: value })}
						>
							{label}
						</button>
					))}
				</div>
			</div>
			<label className="switch option-switch">
				<input
					type="checkbox"
					checked={filters.excludeBus}
					onChange={event => patch({ excludeBus: event.target.checked })}
				/>
				<span><span>Ohne Bus und SEV</span></span>
			</label>
			<label className="switch option-switch" title="Nur Meldungen, die DB selbst als schwerwiegend einstuft">
				<input
					type="checkbox"
					checked={filters.excludeDisrupted}
					onChange={event => patch({ excludeDisrupted: event.target.checked })}
				/>
				<span><span>Schwere St&ouml;rungen ausblenden</span></span>
			</label>
			{operators.length > 0 && <h3 className="filter-section-title">Anbieter</h3>}
			{operators.map(provider => {
				const active = !filters.hiddenOperators.includes(provider.id)
				return (
					<label key={provider.id} className="switch option-switch">
						<input
							type="checkbox"
							checked={active}
							aria-label={`${provider.name} vergleichen`}
							onChange={event => onChange({
								...filters,
								hiddenOperators: event.target.checked
									? filters.hiddenOperators.filter(id => id !== provider.id)
									// Stored as what is HIDDEN, so a provider added later is on
									// by default without migrating existing settings.
									: [...new Set([...filters.hiddenOperators, provider.id])],
							})}
						/>
						<span>
							<span>{provider.name} vergleichen</span>
							<span className="caption">aus schaltet auch DB-gespiegelte Z&uuml;ge ab</span>
						</span>
					</label>
				)
			})}
			{hasHidden && (
				<button
					type="button"
					className="is-quiet"
					onClick={() => onChange({ ...filters, hiddenOperators: [] })}
				>
					Alle Anbieter aktivieren
				</button>
			)}
			{/*
			  * Both of these need the delay table, which the Background Runner does
			  * not carry, so `watchableFilters` strips them from a stored watch. The
			  * note is what stops a watch quietly promising something the run does
			  * not do - same rule as the watch card's day coverage.
			  */}
			{(filters.minPunctualPercent !== null || filters.minScore !== null) && (
				<p className="caption">
					{filters.minPunctualPercent !== null && filters.minScore !== null
						? 'P\u00fcnktlichkeit und Zuverl\u00e4ssigkeit gelten'
						: filters.minScore !== null
							? 'Zuverl\u00e4ssigkeit gilt'
							: 'P\u00fcnktlichkeit gilt'}
					{' in der Tagesansicht. Ein Preisalarm pr\u00fcft das nicht mit.'}
				</p>
			)}
			</section>
		</div>
	)
}

/**
 * The instant half of the controls.
 *
 * None of these trigger a new scan: the fare data already in memory carries
 * every connection's duration, times, products and expected occupancy, so
 * changing a filter is a recompute rather than another few dozen API requests.
 * Anything that would need DB to answer lives in SearchOptions instead.
 */
/**
 * One switch per competing operator, driven by the registry.
 *
 * Generated rather than hardcoded, so a provider added later gets its switch
 * for free - and so this file never learns the name "FlixTrain".
 */
export const OperatorFilter = ({
	operators, filters, onChange, withReset = false, hideLegend = false,
}: {
	operators: OperatorProvider[]
	filters: FareFilters
	onChange: (next: FareFilters) => void
	withReset?: boolean
	hideLegend?: boolean
}) => {
	if (operators.length === 0) return null
	const setProvider = (providerId: string, active: boolean): void => {
		onChange({
			...filters,
			hiddenOperators: active
				? filters.hiddenOperators.filter(id => id !== providerId)
				// Stored as what is HIDDEN, so a provider added later is on by
				// default without migrating existing settings.
				: [...new Set([...filters.hiddenOperators, providerId])],
		})
	}
	const hasHidden = operators.some(provider => filters.hiddenOperators.includes(provider.id))
	return (
		<fieldset className="option-group operator-filter">
			<legend className={hideLegend ? 'sr-only' : undefined}>Zus&auml;tzliche Verbindungen</legend>
			<p className="caption">Verbindungen ohne diese Anbieter bleiben sichtbar.</p>
			<div className="option-row">
				{operators.map(provider => {
					const active = !filters.hiddenOperators.includes(provider.id)
					return (
						<label key={provider.id} title={`Verbindungen von ${provider.name} einbeziehen`}>
							<input
								type="checkbox"
								checked={active}
								onChange={event => setProvider(provider.id, event.target.checked)}
							/>
							<span>{provider.name}</span>
						</label>
					)
				})}
			</div>
			{withReset && hasHidden && (
				<button
					type="button"
					className="is-quiet"
					onClick={() => onChange({ ...filters, hiddenOperators: [] })}
				>
					Alle Anbieter aktivieren
				</button>
			)}
		</fieldset>
	)
}

export const FilterBar = ({
	filters, operators = [], showReset = true, withCommonSelects = true, onChange,
}: {
	filters: FareFilters
	/** Competing operators to offer a switch for. Empty hides the group. */
	operators?: OperatorProvider[]
	/** A containing dialog may own the single reset action. */
	showReset?: boolean
	/**
	 * False when the caller renders night, bus and disruption itself - Profil
	 * shows them as chips above the bar (2026-08 redesign), and a second
	 * control for the same three filters in one disclosure is the drift this
	 * component exists to prevent.
	 */
	withCommonSelects?: boolean
	onChange: (next: FareFilters) => void
}) => {
	const patch = (part: Partial<FareFilters>) => onChange({ ...filters, ...part })

	const numberOrNull = (raw: string): number | null => {
		const trimmed = raw.trim()
		if (!trimmed) return null
		const parsed = Number(trimmed)
		return Number.isFinite(parsed) && parsed >= 0 ? parsed : null
	}

	return (
		<div className="filters-body">
			<fieldset className="option-group connection-filter">
				<legend>Verbindungen</legend>
				<div className="option-row">
				<TimeWindowFields
					label="Abfahrt"
					after={filters.departureAfterMinutes}
					before={filters.departureBeforeMinutes}
					onChange={(after, before) => patch({ departureAfterMinutes: after, departureBeforeMinutes: before })}
					onValidityChange={ignoreValidity}
				/>
				<TimeWindowFields
					label="Ankunft"
					after={filters.arrivalAfterMinutes}
					before={filters.arrivalBeforeMinutes}
					onChange={(after, before) => patch({ arrivalAfterMinutes: after, arrivalBeforeMinutes: before })}
					onValidityChange={ignoreValidity}
				/>
				<label>
					<span>Max. Fahrzeit</span>
					<span className="filter-unit-field">
						<input
							key={`dur-${filters.maxDurationHours}`}
							type="number" min="1" max="24" step="1" placeholder="24"
							aria-label="Maximale Fahrzeit in Stunden"
							defaultValue={filters.maxDurationHours ?? ''}
							onBlur={event => patch({ maxDurationHours: numberOrNull(event.target.value) })}
						/>
						<span>h</span>
					</span>
				</label>
				<label>
					<span>Umweg h&ouml;chstens</span>
					<select
						aria-label="Maximale zus&auml;tzliche Fahrzeit gegen&uuml;ber der schnellsten passenden Verbindung"
						value={filters.maxExtraDurationMinutes === null ? '' : String(filters.maxExtraDurationMinutes)}
						onChange={event => patch({
							maxExtraDurationMinutes: event.target.value === '' ? null : Number(event.target.value),
						})}
					>
						<option value="">egal</option>
						{withStoredStep(EXTRA_DURATION_STEPS, filters.maxExtraDurationMinutes).map(minutes => (
							<option key={minutes} value={minutes}>
								h&ouml;chstens {minutes < 60 ? `${minutes} min` : `${minutes / 60} h`} l&auml;nger
							</option>
						))}
					</select>
				</label>
				<label>
					Auslastung
					<select
						value={filters.maxOccupancy === null ? '' : String(filters.maxOccupancy)}
						onChange={event => patch({ maxOccupancy: event.target.value === '' ? null : Number(event.target.value) })}
					>
						<option value="">egal</option>
						{OCCUPANCY_STEPS.map(level => (
							<option key={level} value={level}>h&ouml;chstens {OCCUPANCY_LABELS[level]}</option>
						))}
					</select>
				</label>
				<label>
					P&uuml;nktlichkeit
					<select
						value={filters.minPunctualPercent === null ? '' : String(filters.minPunctualPercent)}
						onChange={event => patch({
							minPunctualPercent: event.target.value === '' ? null : Number(event.target.value),
						})}
					>
						<option value="">egal</option>
						{withStoredStep(PUNCTUAL_STEPS, filters.minPunctualPercent).map(percent => (
							<option key={percent} value={percent}>mindestens {percent}&nbsp;%</option>
						))}
					</select>
				</label>
				<label>
					Zuverl&auml;ssigkeit
					<select
						value={filters.minScore === null ? '' : String(filters.minScore)}
						onChange={event => patch({
							minScore: event.target.value === '' ? null : Number(event.target.value),
						})}
					>
						<option value="">egal</option>
						{withStoredStep(SCORE_STEPS, filters.minScore).map(score => (
							<option key={score} value={score}>mindestens {score}</option>
						))}
					</select>
				</label>
				<label>
					Wartezeit
					<select
						value={filters.maxTransferWaitMinutes === null ? '' : String(filters.maxTransferWaitMinutes)}
						onChange={event => patch({
							maxTransferWaitMinutes: event.target.value === '' ? null : Number(event.target.value),
						})}
					>
						<option value="">egal</option>
						{withStoredStep(WAIT_STEPS, filters.maxTransferWaitMinutes).map(minutes => (
							<option key={minutes} value={minutes}>h&ouml;chstens {minutes} min</option>
						))}
					</select>
				</label>
				{withCommonSelects && <div className="filter-select-trio">
					<label>
						Nachtfahrt
						<select
							value={filters.overnight}
							onChange={event => patch({ overnight: event.target.value as FareFilters['overnight'] })}
						>
							<option value="any">egal</option>
							<option value="exclude">ohne</option>
							<option value="only">nur</option>
						</select>
					</label>
					<label>
						Bus und SEV
						<select
							value={filters.excludeBus ? 'exclude' : 'any'}
							onChange={event => patch({ excludeBus: event.target.value === 'exclude' })}
						>
							<option value="any">egal</option>
							<option value="exclude">ohne</option>
						</select>
					</label>
					<label title="Nur Meldungen, die DB selbst als schwerwiegend einstuft">
						St&ouml;rungen
						<select
							value={filters.excludeDisrupted ? 'exclude' : 'any'}
							onChange={event => patch({ excludeDisrupted: event.target.value === 'exclude' })}
						>
							<option value="any">anzeigen</option>
							<option value="exclude">ausblenden</option>
						</select>
					</label>
				</div>}
				</div>
			</fieldset>
			<OperatorFilter operators={operators} filters={filters} onChange={onChange} />
			{/*
			  * Both of these need the delay table, which the Background Runner does
			  * not carry, so `watchableFilters` strips them from a stored watch. The
			  * note is what stops a watch quietly promising something the run does
			  * not do - same rule as the watch card's day coverage.
			  */}
			{(filters.minPunctualPercent !== null || filters.minScore !== null) && (
				<p className="caption">
					{filters.minPunctualPercent !== null && filters.minScore !== null
						? 'P\u00fcnktlichkeit und Zuverl\u00e4ssigkeit gelten'
						: filters.minScore !== null
							? 'Zuverl\u00e4ssigkeit gilt'
							: 'P\u00fcnktlichkeit gilt'}
					{' in der Tagesansicht. Ein Preisalarm pr\u00fcft das nicht mit.'}
				</p>
			)}
			{showReset && (hasActiveFilters(filters) ||
				(operators.length > 0 && filters.hiddenOperators.length > 0)) && (
				<button
					type="button"
					className="is-quiet"
					onClick={() => onChange(operators.length > 0
						? noFilters()
						: { ...noFilters(), hiddenOperators: filters.hiddenOperators })}
				>
					Filter zur&uuml;cksetzen
				</button>
			)}
		</div>
	)
}
