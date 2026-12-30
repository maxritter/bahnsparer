import { useCallback, useRef, type ReactNode } from 'react'
import { OCCUPANCY_LABELS } from '../lib/filters.js'
import { hasActiveFilters, noFilters, type FareFilters } from '../lib/types.js'
import type { OperatorProvider } from '../lib/operators.js'
import { durationText } from './FilterBarChips.js'
import {
	DelayTableNote,
	DURATION_HOUR_STEPS,
	EXTRA_DURATION_STEPS,
	limitFieldClass,
	hiddenOperatorsAfter,
	ignoreValidity,
	LabelledSelect,
	longerLabel,
	OCCUPANCY_STEPS,
	OptionSwitch,
	optionalNumber,
	PUNCTUAL_STEPS,
	SCORE_STEPS,
	selectValue,
	TimeWindowFields,
	WAIT_STEPS,
	withStoredStep,
} from './FilterBarControls.js'

export { activeFilterChips, activeFilterEntries, type ActiveFilterEntry } from './FilterBarChips.js'

const OVERNIGHT_OPTIONS = [['any', 'egal'], ['only', 'nur'], ['exclude', 'ohne']] as const

type Patch = (part: Partial<FareFilters>) => void

/** Duration, waiting time and the two time windows: the decisions made most often. */
const PrimaryFields = ({ filters, patch, returnTrip, resetKey, onDepartureValidity, onArrivalValidity }: {
	filters: FareFilters
	patch: Patch
	returnTrip: boolean
	resetKey: number
	onDepartureValidity: (valid: boolean) => void
	onArrivalValidity: (valid: boolean) => void
}) => (
	<div className="filter-primary" aria-label={'H\u00e4ufige Filter'}>
		<h3 className="filter-section-title">Fahrzeit</h3>
		<label className={limitFieldClass(filters.maxExtraDurationMinutes)}>
			<span className="caption">Umweg h&ouml;chstens</span>
			<select
				aria-label="Maximale zus&auml;tzliche Fahrzeit gegen&uuml;ber der schnellsten passenden Verbindung"
				value={selectValue(filters.maxExtraDurationMinutes)}
				onChange={event => patch({ maxExtraDurationMinutes: optionalNumber(event.target.value) })}
			>
				<option value="">Ohne Limit</option>
				{withStoredStep(EXTRA_DURATION_STEPS, filters.maxExtraDurationMinutes).map(minutes => <option key={minutes} value={minutes}>{longerLabel(minutes)}</option>)}
			</select>
		</label>
		<p className="caption">L&auml;nger als die schnellste ansonsten passende Verbindung dieses Tages.</p>
		<div className="filter-field-row">
			<label className={limitFieldClass(filters.maxDurationHours)}>
				<span className="caption">Dauer h&ouml;chstens</span>
				<select
					aria-label="Maximale Fahrzeit"
					value={selectValue(filters.maxDurationHours)}
					onChange={event => patch({ maxDurationHours: optionalNumber(event.target.value) })}
				>
					<option value="">egal</option>
					{withStoredStep(DURATION_HOUR_STEPS, filters.maxDurationHours).map(hours => (
						<option key={hours} value={hours}>{hours} h</option>
					))}
				</select>
			</label>
			<label className={limitFieldClass(filters.maxTransferWaitMinutes)}>
				<span className="caption">Wartezeit h&ouml;chstens</span>
				<select
					aria-label="Maximale Wartezeit beim Umsteigen"
					value={selectValue(filters.maxTransferWaitMinutes)}
					onChange={event => patch({ maxTransferWaitMinutes: optionalNumber(event.target.value) })}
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
			onValidityChange={onDepartureValidity}
		/>
		<TimeWindowFields
			key={`arrival-${resetKey}`}
			label="Ankunft"
			after={filters.arrivalAfterMinutes}
			before={filters.arrivalBeforeMinutes}
			onChange={(after, before) => patch({ arrivalAfterMinutes: after, arrivalBeforeMinutes: before })}
			onValidityChange={onArrivalValidity}
		/>
	</div>
)

/** Reliability, occupancy and trip conditions, then one switch per provider. */
const QualitySection = ({ filters, operators, patch, onChange, delayFields }: {
	filters: FareFilters
	operators: OperatorProvider[]
	patch: Patch
	onChange: (next: FareFilters) => void
	/** Punctuality and reliability need the delay table; a watch and the day grid have none. */
	delayFields: boolean
}) => {
	const hasHidden = operators.some(provider => filters.hiddenOperators.includes(provider.id))
	return (
		<section className="filter-flat-section" aria-label={'Qualit\u00e4t und Fahrtbedingungen'}>
		<h3 className="filter-section-title">Qualit&auml;t</h3>
		{delayFields && (
			<div className="filter-field-row">
				<label className={limitFieldClass(filters.minScore)}>
					<span className="caption">Zuverl&auml;ssigkeit mind.</span>
					<select
						aria-label="Zuverl&auml;ssigkeit mindestens"
						value={selectValue(filters.minScore)}
						onChange={event => patch({ minScore: optionalNumber(event.target.value) })}
					>
						<option value="">egal</option>
						{withStoredStep(SCORE_STEPS, filters.minScore).map(score => (
							<option key={score} value={score}>{score} %</option>
						))}
					</select>
				</label>
				<label className={limitFieldClass(filters.minPunctualPercent)}>
					<span className="caption">P&uuml;nktlichkeit je Zug mind.</span>
					<select
						aria-label="P&uuml;nktlichkeit je Zug mindestens"
						value={selectValue(filters.minPunctualPercent)}
						onChange={event => patch({ minPunctualPercent: optionalNumber(event.target.value) })}
					>
						<option value="">egal</option>
						{withStoredStep(PUNCTUAL_STEPS, filters.minPunctualPercent).map(percent => (
							<option key={percent} value={percent}>{percent} %</option>
						))}
					</select>
				</label>
			</div>
		)}
		<fieldset className="filter-segment" aria-label="Auslastung h&ouml;chstens">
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
		</fieldset>
		<h3 className="filter-section-title">Fahrtbedingungen</h3>
		<fieldset className="filter-segment" aria-label="Fahrt &uuml;ber Mitternacht">
			<span className="caption is-strong">Fahrt &uuml;ber Mitternacht</span>
			<div className="segmented">
				{OVERNIGHT_OPTIONS.map(([value, label]) => (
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
		</fieldset>
		<OptionSwitch
			label="Ohne Bus und SEV"
			checked={filters.excludeBus}
			onChange={checked => patch({ excludeBus: checked })}
		/>
		<OptionSwitch
			label={'Schwere St\u00f6rungen ausblenden'}
			title="Nur Meldungen, die DB selbst als schwerwiegend einstuft"
			checked={filters.excludeDisrupted}
			onChange={checked => patch({ excludeDisrupted: checked })}
		/>
		{operators.length > 0 && <h3 className="filter-section-title">Anbieter</h3>}
		{operators.map(provider => (
			<OptionSwitch
				key={provider.id}
				label={`${provider.name} vergleichen`}
				ariaLabel={`${provider.name} vergleichen`}
				caption={'aus schaltet auch DB-gespiegelte Z\u00fcge ab'}
				checked={!filters.hiddenOperators.includes(provider.id)}
				onChange={checked => onChange({
					...filters,
					hiddenOperators: hiddenOperatorsAfter(filters.hiddenOperators, provider.id, checked),
				})}
			/>
		))}
		{hasHidden && (
			<button
				type="button"
				className="is-quiet"
				onClick={() => onChange({ ...filters, hiddenOperators: [] })}
			>
				Alle Anbieter aktivieren
			</button>
		)}
		{delayFields && <DelayTableNote filters={filters} />}
		</section>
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
export const FilterFields = ({ filters, operators = [], onChange, onValidityChange, afterTimes, returnTrip = false, resetKey = 0, watchOnly = false, calendarOnly = false }: {
	filters: FareFilters
	operators?: OperatorProvider[]
	/** Retained in the public prop shape while callers migrate off preset bands. */
	windows?: Array<{ from: string, to: string }>
	onChange: (next: FareFilters) => void
	onValidityChange?: (valid: boolean) => void
	afterTimes?: ReactNode
	returnTrip?: boolean
	resetKey?: number
	/** A price alarm: leaves out the quality fields the background check cannot honour. */
	watchOnly?: boolean
	/** The Tag step: leaves out the quality fields a calendar cell has no delay data for. */
	calendarOnly?: boolean
}) => {
	const patch = (part: Partial<FareFilters>) => onChange({ ...filters, ...part })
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
			<PrimaryFields
				filters={filters}
				patch={patch}
				returnTrip={returnTrip}
				resetKey={resetKey}
				onDepartureValidity={reportDepartureValidity}
				onArrivalValidity={reportArrivalValidity}
			/>
			{afterTimes}
			<QualitySection
				filters={filters}
				operators={operators}
				patch={patch}
				onChange={onChange}
				delayFields={!watchOnly && !calendarOnly}
			/>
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
	if (operators.length === 0) {
		return null
	}
	const setProvider = (providerId: string, active: boolean): void => {
		onChange({
			...filters,
			hiddenOperators: hiddenOperatorsAfter(filters.hiddenOperators, providerId, active),
		})
	}
	const hasHidden = operators.some(provider => filters.hiddenOperators.includes(provider.id))
	return (
		<fieldset className="option-group operator-filter">
			<legend className={hideLegend ? 'sr-only' : undefined}>Zus&auml;tzliche Verbindungen</legend>
			<p className="caption">Verbindungen ohne diese Anbieter bleiben sichtbar.</p>
			<div className="option-row">
				{operators.map(provider => (
					<label key={provider.id} title={`Verbindungen von ${provider.name} einbeziehen`}>
						<input
							type="checkbox"
							checked={!filters.hiddenOperators.includes(provider.id)}
							onChange={event => setProvider(provider.id, event.target.checked)}
						/>
						<span>{provider.name}</span>
					</label>
				))}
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

/** A typed hour limit: blank, negative or unreadable input clears it. */
const parseHourLimit = (raw: string): number | null => {
	const trimmed = raw.trim()
	if (!trimmed) {
		return null
	}
	const parsed = Number(trimmed)
	return Number.isFinite(parsed) && parsed >= 0 ? parsed : null
}

/** Night, bus and disruption, for callers that do not render them as chips. */
const CommonSelects = ({ filters, patch }: { filters: FareFilters, patch: Patch }) => (
	<div className="filter-select-trio">
		<LabelledSelect
			label="Nachtfahrt"
			value={filters.overnight}
			onChange={raw => patch({ overnight: raw as FareFilters['overnight'] })}
		>
			<option value="any">egal</option>
			<option value="exclude">ohne</option>
			<option value="only">nur</option>
		</LabelledSelect>
		<LabelledSelect
			label="Bus und SEV"
			value={filters.excludeBus ? 'exclude' : 'any'}
			onChange={raw => patch({ excludeBus: raw === 'exclude' })}
		>
			<option value="any">egal</option>
			<option value="exclude">ohne</option>
		</LabelledSelect>
		<LabelledSelect
			label={'St\u00f6rungen'}
			title="Nur Meldungen, die DB selbst als schwerwiegend einstuft"
			value={filters.excludeDisrupted ? 'exclude' : 'any'}
			onChange={raw => patch({ excludeDisrupted: raw === 'exclude' })}
		>
			<option value="any">anzeigen</option>
			<option value="exclude">ausblenden</option>
		</LabelledSelect>
	</div>
)

/** The bar's limit selects, each falling back to "egal". */
const LimitSelects = ({ filters, patch }: { filters: FareFilters, patch: Patch }) => (
	<>
	<label>
		<span>Umweg h&ouml;chstens</span>
		<select
			aria-label="Maximale zus&auml;tzliche Fahrzeit gegen&uuml;ber der schnellsten passenden Verbindung"
			value={selectValue(filters.maxExtraDurationMinutes)}
			onChange={event => patch({ maxExtraDurationMinutes: optionalNumber(event.target.value) })}
		>
			<option value="">egal</option>
			{withStoredStep(EXTRA_DURATION_STEPS, filters.maxExtraDurationMinutes).map(minutes => (
				<option key={minutes} value={minutes}>
					h&ouml;chstens {durationText(minutes)} l&auml;nger
				</option>
			))}
		</select>
	</label>
	<LabelledSelect
		label="Auslastung"
		value={selectValue(filters.maxOccupancy)}
		onChange={raw => patch({ maxOccupancy: optionalNumber(raw) })}
	>
		<option value="">egal</option>
		{OCCUPANCY_STEPS.map(level => (
			<option key={level} value={level}>h&ouml;chstens {OCCUPANCY_LABELS[level]}</option>
		))}
	</LabelledSelect>
	<LabelledSelect
		label={'P\u00fcnktlichkeit'}
		value={selectValue(filters.minPunctualPercent)}
		onChange={raw => patch({ minPunctualPercent: optionalNumber(raw) })}
	>
		<option value="">egal</option>
		{withStoredStep(PUNCTUAL_STEPS, filters.minPunctualPercent).map(percent => (
			<option key={percent} value={percent}>mindestens {percent}&nbsp;%</option>
		))}
	</LabelledSelect>
	<LabelledSelect
		label={'Zuverl\u00e4ssigkeit'}
		value={selectValue(filters.minScore)}
		onChange={raw => patch({ minScore: optionalNumber(raw) })}
	>
		<option value="">egal</option>
		{withStoredStep(SCORE_STEPS, filters.minScore).map(score => (
			<option key={score} value={score}>mindestens {score}</option>
		))}
	</LabelledSelect>
	<LabelledSelect
		label="Wartezeit"
		value={selectValue(filters.maxTransferWaitMinutes)}
		onChange={raw => patch({ maxTransferWaitMinutes: optionalNumber(raw) })}
	>
		<option value="">egal</option>
		{withStoredStep(WAIT_STEPS, filters.maxTransferWaitMinutes).map(minutes => (
			<option key={minutes} value={minutes}>h&ouml;chstens {minutes} min</option>
		))}
	</LabelledSelect>
	</>
)

const canResetFilters = (filters: FareFilters, operators: OperatorProvider[]): boolean =>
	hasActiveFilters(filters) || (operators.length > 0 && filters.hiddenOperators.length > 0)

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
	const reset = (): void => {
		onChange(operators.length > 0
			? noFilters()
			: { ...noFilters(), hiddenOperators: filters.hiddenOperators })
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
							onBlur={event => patch({ maxDurationHours: parseHourLimit(event.target.value) })}
						/>
						<span>h</span>
					</span>
				</label>
				<LimitSelects filters={filters} patch={patch} />
				{withCommonSelects && <CommonSelects filters={filters} patch={patch} />}
				</div>
			</fieldset>
			<OperatorFilter operators={operators} filters={filters} onChange={onChange} />
			<DelayTableNote filters={filters} />
			{showReset && canResetFilters(filters, operators) && (
				<button
					type="button"
					className="is-quiet"
					onClick={reset}
				>
					Filter zur&uuml;cksetzen
				</button>
			)}
		</div>
	)
}
