import { useEffect, useRef, useState, type ReactNode } from 'react'
import { formatTimeOfDay, parseTimeOfDay } from '../lib/filters.js'
import type { FareFilters } from '../lib/types.js'
import { durationText } from './FilterBarChips.js'

/** The word behind each filter step, shared by the bar, the sheet and the chips. */
export const EXTRA_DURATION_STEPS = [30, 60, 120, 180]
export const DURATION_HOUR_STEPS = [2, 3, 4, 5, 6, 8, 10, 12, 24]
export const OCCUPANCY_STEPS = [1, 2, 3]
export const PUNCTUAL_STEPS = [50, 60, 70, 80]
export const SCORE_STEPS = [40, 50, 60, 70]
export const WAIT_STEPS = [10, 20, 30, 60]
export const withStoredStep = (steps: readonly number[], current: number | null): number[] =>
	current === null || steps.includes(current) ? [...steps] : [...steps, current].sort((a, b) => a - b)
export const ignoreValidity = (): void => undefined

export const longerLabel = (minutes: number): string => `${durationText(minutes)} l\u00e4nger`

/** A select's raw value as a limit: the empty option means no limit. */
export const optionalNumber = (raw: string): number | null => (raw === '' ? null : Number(raw))

/** A limit as a select's value: no limit selects the empty option. */
export const selectValue = (value: number | null): string => (value === null ? '' : String(value))

/** A field's class, marked once the traveller has set its value. */
export const fieldClass = (base: string, isSet: boolean): string => (isSet ? `${base} is-set` : base)

/** A limit field's class, marked once the limit is set. */
export const limitFieldClass = (value: number | null): string => fieldClass('filter-field', value !== null)

/** The hidden-provider list after switching one provider on or off. */
export const hiddenOperatorsAfter = (hidden: string[], providerId: string, active: boolean): string[] => active
	? hidden.filter(id => id !== providerId)
	// Stored as what is HIDDEN, so a provider added later is on by
	// default without migrating existing settings.
	: [...new Set([...hidden, providerId])]

const isValidWindow = (start: string, end: string): boolean => {
	const nextAfter = parseTimeOfDay(start)
	const nextBefore = parseTimeOfDay(end)
	const malformed = (start !== '' && nextAfter === null) || (end !== '' && nextBefore === null)
	const reversed = nextAfter !== null && nextBefore !== null && nextBefore <= nextAfter
	return !malformed && !reversed
}

export const TimeWindowFields = ({ label, after, before, onChange, onValidityChange }: {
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
		if (mounted.current && applied.current.after === after && applied.current.before === before) {
			return
		}
		mounted.current = true
		applied.current = { after, before }
		setFrom(formatTimeOfDay(after))
		setTo(formatTimeOfDay(before))
		setInvalid(false)
		onValidityChange(true)
	}, [after, before, onValidityChange])

	const validate = (start: string, end: string): boolean => {
		const valid = isValidWindow(start, end)
		setInvalid(!valid)
		onValidityChange(valid)
		return valid
	}
	const commitValues = (start: string, end: string): void => {
		if (!validate(start, end)) {
			return
		}
		const nextAfter = parseTimeOfDay(start)
		const nextBefore = parseTimeOfDay(end)
		if (applied.current.after === nextAfter && applied.current.before === nextBefore) {
			return
		}
		applied.current = { after: nextAfter, before: nextBefore }
		onChange(nextAfter, nextBefore)
	}
	const commit = (): void => {
		commitValues(from, to)
	}

	return (
		<div className={fieldClass('filter-time-window', after !== null || before !== null)}>
			<strong>{label}</strong>
			<div className="filter-field-row">
				<label className={limitFieldClass(after)}>
					<span className="caption">Von</span>
					<input
						type="time" step="60" className="num"
						aria-label={`${label} fr\u00fchestens`}
						aria-invalid={invalid || undefined}
						value={from}
						onChange={event => {
							const next = event.target.value
							setFrom(next)
							commitValues(next, to)
						}}
						onBlur={commit}
					/>
				</label>
				<label className={limitFieldClass(before)}>
					<span className="caption">Bis</span>
					<input
						type="time" step="60" className="num"
						aria-label={`${label} sp\u00e4testens`}
						aria-invalid={invalid || undefined}
						value={to}
						onChange={event => {
							const next = event.target.value
							setTo(next)
							commitValues(from, next)
						}}
						onBlur={commit}
					/>
				</label>
			</div>
			{invalid && <p className="error" role="alert">&bdquo;Bis&ldquo; muss nach &bdquo;Von&ldquo; liegen.</p>}
		</div>
	)
}

/** A labelled native select whose label text runs straight into the control. */
export const LabelledSelect = ({ label, title, value, onChange, children }: {
	label: string
	title?: string
	value: string
	onChange: (raw: string) => void
	children: ReactNode
}) => (
	<label title={title}>
		{label}
		<select value={value} onChange={event => onChange(event.target.value)}>
			{children}
		</select>
	</label>
)

/** One on/off filter as a switch row, with an optional explanatory caption. */
export const OptionSwitch = ({ label, caption, title, ariaLabel, checked, onChange }: {
	label: string
	caption?: string
	title?: string
	ariaLabel?: string
	checked: boolean
	onChange: (checked: boolean) => void
}) => (
	<label className="switch option-switch" title={title}>
		<input
			type="checkbox"
			checked={checked}
			aria-label={ariaLabel}
			onChange={event => onChange(event.target.checked)}
		/>
		<span>
			<span>{label}</span>
			{caption !== undefined && <span className="caption">{caption}</span>}
		</span>
	</label>
)

const delayNoteSubject = (punctual: boolean, score: boolean): string => {
	if (punctual && score) {
		return 'P\u00fcnktlichkeit und Zuverl\u00e4ssigkeit gelten'
	}
	return score ? 'Zuverl\u00e4ssigkeit gilt' : 'P\u00fcnktlichkeit gilt'
}

/*
 * Both of these need the delay table, which the Background Runner does
 * not carry, so `watchableFilters` strips them from a stored watch. The
 * note is what stops a watch quietly promising something the run does
 * not do - same rule as the watch card's day coverage.
 */
export const DelayTableNote = ({ filters }: { filters: FareFilters }) => {
	const punctual = filters.minPunctualPercent !== null
	const score = filters.minScore !== null
	if (!punctual && !score) {
		return null
	}
	return (
		<p className="caption">
			{delayNoteSubject(punctual, score)}
			{' in der Tagesansicht. Ein Preisalarm pr\u00fcft das nicht mit.'}
		</p>
	)
}
