import { useId, useState } from 'react'
import { useModalDialog } from './ConfirmationDialogModal.js'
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
	const close = (): void => setOpen(false)
	const { dialogRef, dismissProps } = useModalDialog(open, close)
	const titleId = useId()
	const descriptionId = useId()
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
				{...dismissProps}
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
