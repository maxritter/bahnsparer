import { useEffect, useId, useRef, type ReactNode } from 'react'
import { CheckIcon, CloseIcon } from './Icons.js'

/**
 * A bottom sheet on a phone, a centred dialog on anything wider.
 *
 * A native `<dialog>`: `showModal` makes the page behind
 * inert, traps focus, closes on Escape and hands focus back to the control
 * that opened it - none of which needs a second mechanism. The body is only
 * rendered while the sheet is open, so a closed sheet leaves no hidden
 * controls with duplicate labels in the tree.
 *
 * `footer` is a slot: the primary action with a live count belongs there,
 * above the safe-area inset, and stays reachable while the body scrolls.
 */
export const Sheet = ({ open, title, action, close = 'icon', onClose, children, footer, className = '' }: {
	open: boolean
	title: string
	className?: string
	/** One quiet control beside the title, such as Zuruecksetzen on the filter sheet. */
	action?: ReactNode
	/**
	 * How the sheet is left. `icon` is the plain X: right where closing means
	 * nothing more than closing, or where the footer carries the real action.
	 * `done` says "Fertig" with a check: for a settings sheet whose every change
	 * already applied, an X read as "discard" to a tester (2026-09-07) who was
	 * looking for the tick that ends an entry.
	 */
	close?: 'icon' | 'done'
	onClose: () => void
	children: ReactNode
	footer?: ReactNode
}) => {
	const dialogRef = useRef<HTMLDialogElement>(null)
	const titleId = useId()

	useEffect(() => {
		const dialog = dialogRef.current
		if (!dialog) return
		if (open && !dialog.open) {
			if (typeof dialog.showModal === 'function') dialog.showModal()
			else dialog.setAttribute('open', '')
		} else if (!open && dialog.open) {
			if (typeof dialog.close === 'function') dialog.close()
			else dialog.removeAttribute('open')
		}
	}, [open])

	return (
		<dialog
			ref={dialogRef}
			className={'sheet' + (className ? ' ' + className : '')}
			aria-labelledby={titleId}
			onCancel={event => {
				event.preventDefault()
				onClose()
			}}
			onClose={onClose}
			onKeyDown={event => { if (event.key === 'Escape') { event.preventDefault(); onClose() } }}
			onClick={event => {
				if (event.target === event.currentTarget) onClose()
			}}
		>
			{open && (
				<div className={`sheet-shell${footer ? ' has-footer' : ''}`}>
					<header className={`sheet-head${action ? ' has-action' : ''}`}>
						<h2 id={titleId}>{title}</h2>
						{action}
						{close === 'done'
							? (
								<button type="button" className="sheet-done" onClick={onClose}>
									<CheckIcon /> Fertig
								</button>
							)
							: (
								<button type="button" className="icon-button" aria-label="Schlie&szlig;en" onClick={onClose}>
									<CloseIcon />
								</button>
							)}
					</header>
					{/* Own layout boundaries: the body scrolls under the pinned
					    footer, so their text lines are never one surface. */}
					<div className="sheet-body" data-layout-boundary="">{children}</div>
					{footer && <footer className="sheet-foot" data-layout-boundary="">{footer}</footer>}
				</div>
			)}
		</dialog>
	)
}
