import { useEffect, useId, useRef, useState } from 'react'
import { TrashIcon } from './Icons.js'

/** One confirmation pattern for removing locally stored watches and journeys. */
export const DeleteDialog = ({
	triggerLabel, triggerAriaLabel, triggerClassName = 'text-action is-danger', title, description, onConfirm,
}: {
	triggerLabel: string
	triggerAriaLabel?: string
	/** The trigger's look; the watch card renders it as one of its icon tools. */
	triggerClassName?: string
	title: string
	description: string
	onConfirm: () => void
}) => {
	const [open, setOpen] = useState(false)
	const dialogRef = useRef<HTMLDialogElement>(null)
	const titleId = useId()
	const descriptionId = useId()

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

	const close = (): void => setOpen(false)
	const confirm = (): void => {
		close()
		onConfirm()
	}

	return (
		<>
			<button
				type="button"
				className={triggerClassName}
				aria-haspopup="dialog"
				aria-label={triggerAriaLabel}
				onClick={() => setOpen(true)}
			>
				<TrashIcon />
				<span>{triggerLabel}</span>
			</button>

			<dialog
				ref={dialogRef}
				className="delete-dialog"
				aria-labelledby={titleId}
				aria-describedby={descriptionId}
				onCancel={event => {
					event.preventDefault()
					close()
				}}
				onClose={close}
				onKeyDown={event => { if (event.key === 'Escape') { event.preventDefault(); close() } }}
				onClick={event => {
					if (event.target === event.currentTarget) close()
				}}
			>
				<div className="delete-dialog-shell">
					<h2 id={titleId}>{title}</h2>
					<p id={descriptionId}>{description}</p>
					<div className="delete-dialog-actions">
						<button type="button" className="is-primary" onClick={close}>Abbrechen</button>
						<button type="button" className="is-danger" onClick={confirm}>Endg&uuml;ltig l&ouml;schen</button>
					</div>
				</div>
			</dialog>
		</>
	)
}
