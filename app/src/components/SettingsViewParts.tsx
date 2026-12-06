import { useId, useState, type ReactNode } from 'react'
import type { SortChoice } from './ConnectionPicker.js'
import { CheckIcon, ChevronIcon } from './Icons.js'

/** One titled group of the overview: a small title over one card of rows. */
export const Group = ({ title, area, children }: { title: string, area: string, children: ReactNode }) => {
	const id = useId()
	return (
		<section className={`settings-group is-${area}`} aria-labelledby={id}>
			<h2 id={id} className="settings-title">{title}</h2>
			<div className="card settings-card">{children}</div>
		</section>
	)
}

/** An overview row: label, its current value, and what sits at the right edge. */
export const Row = ({ label, value, trailing, opens, expanded, onClick }: {
	label: ReactNode
	value?: ReactNode
	trailing?: ReactNode
	opens?: boolean
	expanded?: boolean
	onClick: () => void
}) => (
	<button
		type="button"
		className="disclosure-row"
		aria-haspopup={opens ? 'dialog' : undefined}
		aria-expanded={expanded}
		onClick={onClick}
	>
		<span className="disclosure-row-copy">
			<strong>{label}</strong>
			{value && <span className="caption">{value}</span>}
		</span>
		{trailing ?? <ChevronIcon />}
	</button>
)

/** A row that only states something, for what this platform cannot change. */
export const StaticRow = ({ label, value, trailing }: { label: ReactNode, value: ReactNode, trailing?: ReactNode }) => (
	<div className="disclosure-row is-static">
		<span className="disclosure-row-copy">
			<strong>{label}</strong>
			<span className="caption">{value}</span>
		</span>
		{trailing}
	</div>
)

/** A labelled switch with an optional one-line reason underneath. */
export const Switch = ({ checked, onChange, label, caption }: {
	checked: boolean
	onChange: (next: boolean) => void
	label: ReactNode
	caption?: ReactNode
}) => (
	<label className="switch option-switch">
		<input type="checkbox" checked={checked} onChange={event => onChange(event.target.checked)} />
		<span>
			{label}
			{caption && <span className="caption">{caption}</span>}
		</span>
	</label>
)

/** A card inside a sheet: a small title, its controls, one explaining line. */
export const PanelCard = ({ title, caption, children }: { title: string, caption?: ReactNode, children: ReactNode }) => {
	const id = useId()
	return (
		<fieldset className="card" aria-labelledby={id}>
			<h3 id={id} className="settings-card-title">{title}</h3>
			{children}
			{caption && <p className="caption">{caption}</p>}
		</fieldset>
	)
}

/**
 * One role of providers behind one row (10a, 2026-09-18). The sheet used to
 * open on eighteen switches that are all on from the factory; each role now
 * states how many are active and names the ones switched off, and its switches
 * are one tap away. A role with something off starts open. The open state is
 * the group's own, so switching the last provider back on does not close the
 * group under the finger.
 */
const ProviderGroup = ({ title, caption, names, off, children }: {
	title: string
	caption: ReactNode
	/** Every provider of this role, by display name. */
	names: string[]
	/** The ones switched off, by display name. */
	off: string[]
	children: ReactNode
}) => {
	const [open, setOpen] = useState(off.length > 0)
	const active = names.length - off.length
	const id = useId()
	return (
		<details
			className="card provider-group"
			// The same named group `PanelCard` is, so the role's switches stay
			// announced and findable under their title.
			aria-labelledby={id}
			open={open}
			onToggle={event => setOpen(event.currentTarget.open)}
		>
			<summary>
				<span className="provider-group-copy">
					<strong id={id} className="settings-card-title">{title}</strong>
					<span className="caption num">
						{`${active} von ${names.length} aktiv`}
						{off.length > 0 && <>{' \u00b7 '}ohne {off.join(', ')}</>}
					</span>
				</span>
				<ChevronIcon />
			</summary>
			{children}
			<p className="caption">{caption}</p>
		</details>
	)
}

/** One provider role: its group row and a switch per provider. */
export const ProviderRole = ({ title, caption, providers, hidden, onToggle }: {
	title: string
	caption: ReactNode
	providers: readonly { id: string, name: string }[]
	/** Provider ids switched off. */
	hidden: readonly string[]
	onToggle: (providerId: string, enabled: boolean) => void
}) => (
	<ProviderGroup
		title={title}
		caption={caption}
		names={providers.map(provider => provider.name)}
		off={providers.filter(provider => hidden.includes(provider.id)).map(provider => provider.name)}
	>
		{providers.map(provider => (
			<Switch
				key={provider.id}
				checked={!hidden.includes(provider.id)}
				onChange={enabled => onToggle(provider.id, enabled)}
				label={provider.name}
			/>
		))}
	</ProviderGroup>
)

export const StatusDot = ({ ok }: { ok: boolean }) => (
	<span className={`status-dot${ok ? ' is-ok' : ''}`} aria-hidden="true" />
)

/** One radio row of the sort sheet. */
export const SortOption = ({ choice, checked, onPick }: { choice: SortChoice, checked: boolean, onPick: () => void }) => (
	<button
		type="button"
		role="radio"
		className="sort-option"
		aria-checked={checked}
		onClick={onPick}
	>
		<span className="sort-option-copy">
			<strong>{choice.label}</strong>
			<span className="caption">{choice.hint}</span>
		</span>
		{checked && <CheckIcon />}
	</button>
)
