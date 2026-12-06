import { useId } from 'react'
import { useModalDialog } from './ConfirmationDialogModal.js'

/**
 * A modal question with two answers, on top of whatever is open.
 *
 * A native `<dialog>` in the top layer, so it also works above a `Sheet`:
 * the DB-account consent (2026-08) and, since 2026-09-08, the "changes not
 * applied yet" question when a sheet with an Uebernehmen footer is closed by
 * its X - Max watched people change travellers, close the sheet and wonder
 * why nothing happened.
 *
 * `platform` picks the native shape (iOS bottom sheet, Android centred card);
 * without it the dialog is a bottom sheet on a phone and centred above.
 */
export const ConfirmationDialog = ({
	open, platform, title, description, confirmLabel, cancelLabel = 'Abbrechen', danger = false, confirmDisabled = false,
	onClose, onCancel, onConfirm,
}: {
	open: boolean
	platform?: 'ios' | 'android'
	title: string
	description: string
	confirmLabel: string
	/** The second answer; Escape and the backdrop still only close the question. */
	cancelLabel?: string
	danger?: boolean
	confirmDisabled?: boolean
	/** Escape, the backdrop - and the cancel button unless `onCancel` is given. */
	onClose: () => void
	onCancel?: () => void
	onConfirm: () => void
}): React.JSX.Element => {
	const { dialogRef, dismissProps } = useModalDialog(open, onClose, { focusOnOpen: true })
	const titleId = useId()
	const descriptionId = useId()
	const platformClass = platform ? ` is-${platform}` : ''

	return (
		<dialog
			ref={dialogRef}
			className={`confirmation-dialog${platformClass}`}
			tabIndex={-1}
			aria-labelledby={titleId}
			aria-describedby={descriptionId}
			onCancel={event => {
				event.preventDefault()
				onClose()
			}}
			onClose={onClose}
			{...dismissProps}
		>
			<div className="confirmation-dialog-shell">
				<h2 id={titleId}>{title}</h2>
				<p id={descriptionId}>{description}</p>
				<div className="confirmation-dialog-actions">
					<button type="button" onClick={onCancel ?? onClose}>{cancelLabel}</button>
					<button type="button" className={danger ? 'is-danger' : 'is-primary'} onClick={onConfirm} disabled={confirmDisabled}>
						{confirmLabel}
					</button>
				</div>
			</div>
		</dialog>
	)
}
