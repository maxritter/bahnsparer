import { rangeEnd, type WatchDateMode } from './AddWatchFormRules.js'
import { TimeWindowFields } from './FilterBarControls.js'

export interface WatchTimeWindow {
	departureAfterMinutes: number | null
	departureBeforeMinutes: number | null
	arrivalAfterMinutes: number | null
	arrivalBeforeMinutes: number | null
}

/** Paste a bahn.de search link to fill route, days and fare options at once. */
export const WatchLinkImport = ({ link, linkError, linkStatus, onLinkChange, onImport }: {
	link: string
	linkError: string | null
	linkStatus: string | null
	onLinkChange: (next: string) => void
	onImport: () => void
}) => (
	<details className="disclosure add-import">
		<summary>
			{'bahn.de-Link \u00fcbernehmen'}
			<span className="caption">Strecke, Reisetage und Tarifoptionen einf&uuml;gen</span>
		</summary>
		<div className="add-import-panel">
			<label className="add-field">
				{'bahn.de-Suchlink'}
				<div className="add-inline-action">
					<input
						type="text"
						value={link}
						placeholder="https://www.bahn.de/..."
						aria-label={'bahn.de-Suchlink f\u00fcr Preisalarm'}
						onChange={event => onLinkChange(event.target.value)}
					/>
					<button type="button" onClick={onImport} disabled={!link.trim()}>
						&Uuml;bernehmen
					</button>
				</div>
			</label>
			{linkError && <p className="error" role="alert">{linkError}</p>}
			{linkStatus && <p className="caption" role="status">{linkStatus}</p>}
		</div>
	</details>
)

export interface WatchDaysValue {
	mode: WatchDateMode
	day: string
	returnDay: string
	from: string
	until: string
	alsoReturn: boolean
}

const DayField = ({ value, earliestDay, ceiling, onChange }: {
	value: WatchDaysValue
	earliestDay: string
	ceiling: string | null
	onChange: (patch: Partial<WatchDaysValue>) => void
}) => (
	<label className="add-field">
		{'Reisetag'}
		<input
			type="date"
			value={value.day}
			min={earliestDay}
			max={ceiling ?? undefined}
			onChange={event => {
				const next = event.target.value
				onChange(value.returnDay < next ? { day: next, returnDay: next } : { day: next })
			}}
		/>
	</label>
)

const RangeFields = ({ value, earliestDay, ceiling, onChange }: {
	value: WatchDaysValue
	earliestDay: string
	ceiling: string | null
	onChange: (patch: Partial<WatchDaysValue>) => void
}) => (
	<div className="add-date-grid">
		<label className="add-field">
			{'Fr\u00fchestens'}
			<input
				type="date"
				value={value.from}
				min={earliestDay}
				max={ceiling ?? undefined}
				onChange={event => onChange({ from: event.target.value })}
			/>
		</label>
		<label className="add-field">
			{'Sp\u00e4testens'}
			<input
				type="date"
				value={value.until}
				min={value.from}
				max={rangeEnd(value.from, ceiling)}
				onChange={event => onChange({ until: event.target.value })}
			/>
		</label>
	</div>
)

/** A switch's visible text: its bold name and one explaining line. */
const SwitchCopy = ({ title, caption }: { title: string, caption: string }) => (
	<span>
		<strong>{title}</strong>
		<span className="caption">{caption}</span>
	</span>
)

/** One day or a range, and whether the return direction is watched too. */
export const WatchDaysSection = ({ value, earliestDay, ceiling, onChange }: {
	value: WatchDaysValue
	earliestDay: string
	ceiling: string | null
	onChange: (patch: Partial<WatchDaysValue>) => void
}) => {
	const singleDay = value.mode === 'day'
	return (
		<section className="add-form-section" aria-labelledby="watch-days-title">
			<h3 id="watch-days-title">Reisetage</h3>
			<fieldset className="segmented" aria-label="Zeitraum">
				<button type="button" aria-pressed={singleDay} onClick={() => onChange({ mode: 'day' })}>
					Ein Tag
				</button>
				<button type="button" aria-pressed={!singleDay} onClick={() => onChange({ mode: 'range' })}>
					Zeitraum
				</button>
			</fieldset>

			{singleDay
				? <DayField value={value} earliestDay={earliestDay} ceiling={ceiling} onChange={onChange} />
				: <RangeFields value={value} earliestDay={earliestDay} ceiling={ceiling} onChange={onChange} />}

			<label className="switch add-return">
				<input
					type="checkbox"
					checked={value.alsoReturn}
					onChange={event => onChange({ alsoReturn: event.target.checked })}
				/>
				<SwitchCopy
					title={'R\u00fcckfahrt mitbeobachten'}
					caption={singleDay ? 'Mit eigenem Reisetag.' : 'Im selben Zeitraum, in Gegenrichtung.'}
				/>
			</label>

			{value.alsoReturn && singleDay && (
				<label className="add-field add-return-day">
					{'R\u00fcckfahrt am'}
					<input
						type="date"
						value={value.returnDay}
						min={value.day}
						max={ceiling ?? undefined}
						onChange={event => onChange({ returnDay: event.target.value })}
					/>
				</label>
			)}
		</section>
	)
}

export const WatchTimesSection = ({ value, rangeMode, onChange, onDepartureValidity, onArrivalValidity }: {
	value: WatchTimeWindow
	rangeMode: boolean
	onChange: (patch: Partial<WatchTimeWindow>) => void
	onDepartureValidity: (valid: boolean) => void
	onArrivalValidity: (valid: boolean) => void
}) => (
	<section className="add-form-section" aria-labelledby="watch-times-title">
		<h3 id="watch-times-title">Uhrzeiten <span className="caption">optional</span></h3>
		{rangeMode && <p className="caption">Gilt f&uuml;r jeden Tag im Zeitraum.</p>}
		<TimeWindowFields
			label="Abfahrt"
			after={value.departureAfterMinutes}
			before={value.departureBeforeMinutes}
			onChange={(after, before) => onChange({ departureAfterMinutes: after, departureBeforeMinutes: before })}
			onValidityChange={onDepartureValidity}
		/>
		<TimeWindowFields
			label="Ankunft"
			after={value.arrivalAfterMinutes}
			before={value.arrivalBeforeMinutes}
			onChange={(after, before) => onChange({ arrivalAfterMinutes: after, arrivalBeforeMinutes: before })}
			onValidityChange={onArrivalValidity}
		/>
	</section>
)

export const WatchLimitSection = ({ threshold, onChange }: {
	threshold: string
	onChange: (next: string) => void
}) => (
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
					onChange={event => onChange(event.target.value)}
				/>
				<span aria-hidden="true">{'\u20ac'}</span>
			</span>
		</label>
		<p className="caption">Ohne Limit meldet die App jeden neuen Tiefstpreis.</p>
	</section>
)
