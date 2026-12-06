import { useId } from 'react'

/** Building blocks shared by the search option groups. */

/**
 * A titled block of options. With an `action` the title shares its line with
 * that control (a legend cannot hold one without lending it its name).
 */
export const Group = ({ title, action, children }: {
	title: React.ReactNode
	action?: React.ReactNode
	children: React.ReactNode
}) => {
	const id = useId()
	if (!action) {
		return (
			<fieldset className="option-group">
				<legend>{title}</legend>
				{children}
			</fieldset>
		)
	}
	return (
		<fieldset className="option-group" aria-labelledby={`${id}-title`}>
			<div className="option-head">
				<span id={`${id}-title`} className="option-legend">{title}</span>
				{action}
			</div>
			{children}
		</fieldset>
	)
}

/**
 * A labelled switch with an optional one-line reason underneath. The visible
 * reason is the switch's description through aria-describedby, which VoiceOver
 * also reads on iOS releases that ignore ARIA 1.3's aria-description.
 */
export const SwitchRow = ({ checked, onChange, label, caption }: {
	checked: boolean
	onChange: (next: boolean) => void
	label: string
	caption?: string
}) => {
	const captionId = useId()
	return (
		<label className="switch option-switch">
			<input
				type="checkbox"
				aria-label={label}
				aria-describedby={caption ? captionId : undefined}
				checked={checked}
				onChange={event => onChange(event.target.checked)}
			/>
			<span>
				{label}
				{caption && <span className="caption" id={captionId}>{caption}</span>}
			</span>
		</label>
	)
}

/** A select value of '' means "no limit" or "DB default". */
export const selectNumber = (value: string): number | null => (value === '' ? null : Number(value))

export const optionValue = (value: number | null): string => (value === null ? '' : String(value))

/** Whether a stored value has no option of its own in a fixed list. */
export const isUnlisted = (choices: readonly number[], value: number | null): value is number =>
	value !== null && !choices.includes(value)
