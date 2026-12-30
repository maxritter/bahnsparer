import { useState } from 'react'
import { noFilters, type FareFilters, type Watch, type WatchConfig } from '../lib/types.js'
import type { OperatorProvider } from '../lib/operators.js'
import { FilterFields } from './FilterBar.js'
import { Sheet } from './Sheet.js'
import { CopyIcon, PauseIcon, PencilIcon, PlayIcon, RepeatIcon, SlidersIcon } from './Icons.js'
import { DeleteDialog } from './DeleteDialog.js'
import { filterChips } from './WatchCardLabels.js'

type Patch = (id: string, part: Partial<WatchConfig>) => void

/*
 * The manage actions as one row of icon tools under the head (P3,
 * 2026-09 audit), each named by its label: pause, duplicate, rename,
 * filters, the weekday rule, and delete at the far end.
 */
export const HeadTools = ({
	watch, title, route, renaming, recurring, repeatOpen, repeatId,
	onPatch, onClone, onRemove, onRename, onFilters, onToggleRepeat,
}: {
	watch: Watch
	title: string
	route: string
	renaming: boolean
	recurring: boolean
	repeatOpen: boolean
	repeatId: string
	onPatch: Patch
	onClone: (id: string) => void
	onRemove: (id: string) => void
	onRename: () => void
	onFilters: () => void
	onToggleRepeat: () => void
}) => (
	<fieldset className="watch-head-tools" aria-label="Preisalarm verwalten">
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
			onClick={onRename}
		>
			<PencilIcon />
		</button>
		<button
			type="button"
			className="icon-button watch-tool"
			aria-label="Filter bearbeiten"
			aria-haspopup="dialog"
			onClick={onFilters}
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
				onClick={onToggleRepeat}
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
	</fieldset>
)

export const RenameEditor = ({ watch, onPatch, onDone }: {
	watch: Watch
	onPatch: Patch
	onDone: () => void
}) => (
	<label className="watch-rename-editor">
		<span className="caption">Name</span>
		<input
			type="text"
			autoFocus
			defaultValue={watch.label ?? ''}
			placeholder={`${watch.origin.name} nach ${watch.destination.name}`}
			aria-label="Name dieses Preisalarms"
			onBlur={event => {
				onPatch(watch.id, { label: event.target.value.trim() || undefined })
				onDone()
			}}
			onKeyDown={event => {
				if (event.key === 'Enter') {
					event.currentTarget.blur()
				}
			}}
		/>
	</label>
)

export const WatchFilterList = ({ filters, operators }: { filters: FareFilters, operators: OperatorProvider[] }) => {
	const chips = filterChips(filters, operators)
	// Stored before background checks dropped them; shown so the watch does not claim them.
	const inert = [
		filters.minPunctualPercent !== null && `ab ${filters.minPunctualPercent}\u00a0% p\u00fcnktlich`,
		filters.minScore !== null && `Zuverl\u00e4ssigkeit ab ${filters.minScore}\u00a0%`,
	].filter((label): label is string => label !== false)
	return (
		<>
			{chips.length > 0 && (
				<ul className="watch-filters" aria-label="Filter dieses Preisalarms">
					{chips.map(chip => <li key={chip}>{chip}</li>)}
				</ul>
			)}
			{inert.length > 0 && (
				<div className="watch-filter-row is-inert">
					<span className="caption">Nur in der Tagesansicht, nicht im Hintergrund</span>
					<ul className="watch-filters" aria-label="Filter, die im Hintergrund nicht gelten">
						{inert.map(label => <li key={label}>{label}</li>)}
					</ul>
				</div>
			)}
		</>
	)
}

export const WatchFilterSheet = ({ mode, draft, operators, onDraft, onApply, onClose }: {
	mode: 'edit' | 'clone' | null
	draft: FareFilters
	operators: OperatorProvider[]
	onDraft: (next: FareFilters) => void
	onApply: () => void
	onClose: () => void
}) => {
	const [valid, setValid] = useState(true)
	const [resetKey, setResetKey] = useState(0)
	const reset = (): void => {
		setValid(true)
		setResetKey(current => current + 1)
		onDraft(operators.length > 0
			? noFilters()
			: { ...noFilters(), hiddenOperators: draft.hiddenOperators })
	}
	return (
		<Sheet
			open={mode !== null}
			title="Filter"
			action={(
				<button type="button" className="link-button" onClick={reset}>
					Zur&uuml;cksetzen
				</button>
			)}
			onClose={onClose}
			footer={(
				<>
					<button type="button" className="is-primary" disabled={!valid} onClick={onApply}>&Uuml;bernehmen</button>
					<p className="caption">Diese Filter gelten auch im Hintergrund.</p>
				</>
			)}
		>
			<p className="caption">
				{mode === 'clone'
					? 'Du bearbeitest eine Kopie; das Original bleibt unver\u00e4ndert.'
					: 'Eine Filter\u00e4nderung startet den Preisverlauf neu.'}
			</p>
			<FilterFields
				operators={operators}
				filters={draft}
				resetKey={resetKey}
				onChange={onDraft}
				onValidityChange={setValid}
				watchOnly
			/>
		</Sheet>
	)
}
