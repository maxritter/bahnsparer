import { useEffect, useRef, type KeyboardEvent, type MouseEvent, type RefObject } from 'react'

const showDialog = (dialog: HTMLDialogElement, focusOnOpen: boolean): void => {
	if (typeof dialog.showModal === 'function') {
		dialog.showModal()
	} else {
		dialog.setAttribute('open', '')
	}
	if (focusOnOpen) {
		dialog.focus({ preventScroll: true })
	}
}

const hideDialog = (dialog: HTMLDialogElement): void => {
	if (typeof dialog.close === 'function') {
		dialog.close()
	} else {
		dialog.removeAttribute('open')
	}
}

export interface ModalDismissProps {
	onKeyDown: (event: KeyboardEvent<HTMLDialogElement>) => void
	onClick: (event: MouseEvent<HTMLDialogElement>) => void
}

/**
 * Escape and a click on the backdrop (the dialog element itself) dismiss.
 * These are React props spread on the `<dialog>`, so a descendant's own
 * React handler runs first and can stop propagation, for example an
 * autocomplete that closes its suggestions on Escape.
 */
const dismissProps = (dismiss: () => void): ModalDismissProps => ({
	onKeyDown: event => {
		if (event.key === 'Escape') {
			event.preventDefault()
			dismiss()
		}
	},
	onClick: event => {
		if (event.target === event.currentTarget) {
			dismiss()
		}
	},
})

/**
 * Keeps a native `<dialog>` in step with `open` and returns the React
 * Escape and backdrop-click handlers to spread on it. Showing and hiding are
 * gated on the element's own `open` property, so an engine without a
 * reflected `open` (no HTMLDialogElement) shows via the attribute and leaves
 * it in place on dismissal.
 */
export const useModalDialog = (
	open: boolean,
	onDismiss: () => void,
	{ focusOnOpen = false }: { focusOnOpen?: boolean } = {},
): { dialogRef: RefObject<HTMLDialogElement | null>, dismissProps: ModalDismissProps } => {
	const dialogRef = useRef<HTMLDialogElement>(null)

	useEffect(() => {
		const dialog = dialogRef.current
		if (!dialog) {
			return
		}
		if (open && !dialog.open) {
			showDialog(dialog, focusOnOpen)
		} else if (!open && dialog.open) {
			hideDialog(dialog)
		}
	}, [open, focusOnOpen])

	return { dialogRef, dismissProps: dismissProps(onDismiss) }
}
