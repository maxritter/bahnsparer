import { type ReactNode, useId, useState } from 'react'
import type { Watch, WatchConfig } from '../lib/types.js'
import type { OperatorProvider } from '../lib/operators.js'
import { WatchLines } from './WatchCardLines.js'
import { watchCardModel } from './WatchCardModel.js'
import { useLimitEditor, useWatchCardPanels, type WatchPanel } from './WatchCardState.js'
import { WatchCardBody, WatchCardHead, WatchOneLiner } from './WatchCardBody.js'

export { filterChips, spanLabel } from './WatchCardLabels.js'
export { WatchLines } from './WatchCardLines.js'
export type { WatchPanel } from './WatchCardState.js'

/** The row's summary: the head while open, else one line or the two lines. */
const WatchSummary = ({ head, open, compact, oneLiner, collapsed }: {
	head: ReactNode
	open: boolean
	compact: boolean
	oneLiner: ReactNode
	collapsed: ReactNode
}) => {
	if (open) {
		return head
	}
	return compact ? oneLiner : collapsed
}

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
	const model = watchCardModel(watch, { today, now, markedDay, ownsDeutschlandTicket })
	const panels = useWatchCardPanels({ watch, markedDay, openPanel, openNonce })
	const limit = useLimitEditor(watch, onPatch)
	const [renaming, setRenaming] = useState(false)
	/** A watch without a weekday rule shows the rule's controls only on request. */
	const [repeatOpen, setRepeatOpen] = useState(false)
	const repeatId = useId()

	const head = <WatchCardHead watch={watch} model={model} />
	const body = (
		<WatchCardBody
			watch={watch}
			model={model}
			panels={panels}
			limit={limit}
			operators={operators}
			today={today}
			now={now}
			native={native}
			markedDay={markedDay}
			renaming={renaming}
			onRenaming={setRenaming}
			repeatOpen={repeatOpen}
			onRepeatOpen={setRepeatOpen}
			repeatId={repeatId}
			onRemove={onRemove}
			onPatch={onPatch}
			onClone={onClone}
		/>
	)
	const alerted = model.found ? ' is-alerted' : ''
	const paused = watch.paused ? ' is-paused' : ''

	if (layout === 'pane') {
		return (
			<article ref={panels.card} className={`watch watch-pane${paused}${alerted}`}>
				{head}
				{body}
			</article>
		)
	}

	return (
		<details
			className={`watch-row${compact ? ' is-compact' : ' is-active'}${alerted}`}
			open={panels.open}
			onToggle={event => panels.setOpen(event.currentTarget.open)}
		>
			<summary>
				<WatchSummary
					head={head}
					open={panels.open}
					compact={compact}
					oneLiner={<WatchOneLiner watch={watch} model={model} today={today} now={now} onPatch={onPatch} onClone={onClone} />}
					collapsed={<WatchLines watch={watch} today={today} now={now} />}
				/>
			</summary>
			<article ref={panels.card} className={`watch watch-row-body${paused}`}>
				{body}
			</article>
		</details>
	)
}
