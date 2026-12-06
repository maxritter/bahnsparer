import { useLayoutEffect, type KeyboardEvent, type RefObject } from 'react'

const returnFocus = (dialog: HTMLDialogElement, returnFocusTo: HTMLButtonElement | null): void => {
	if (dialog.isConnected) {
		return
	}
	if (returnFocusTo?.isConnected) {
		returnFocusTo.focus({ preventScroll: true })
	} else {
		document.getElementById('hauptinhalt')?.focus({ preventScroll: true })
	}
}

/**
 * Shows the campaign as a modal while it is mounted. Without `showModal` the
 * dialog keeps focus inside itself by sending stray focus back to Close.
 */
export const useCampaignModal = (
	dialogRef: RefObject<HTMLDialogElement | null>,
	closeRef: RefObject<HTMLButtonElement | null>,
	returnFocusTo: HTMLButtonElement | null,
): void => {
	useLayoutEffect(() => {
		const dialog = dialogRef.current
		if (!dialog) {
			return
		}
		const keepFocus = (event: FocusEvent): void => {
			if (event.target instanceof Node && !dialog.contains(event.target)) {
				closeRef.current?.focus()
			}
		}
		document.documentElement.classList.add('campaign-modal-open')
		const hide = showCampaignDialog(dialog, keepFocus)
		closeRef.current?.focus()
		return () => {
			document.documentElement.classList.remove('campaign-modal-open')
			hide()
			// Restore after the underlying view is interactive again.
			queueMicrotask(() => returnFocus(dialog, returnFocusTo))
		}
	}, [dialogRef, closeRef, returnFocusTo])
}

const hasShowModal = (dialog: HTMLDialogElement): boolean => typeof dialog.showModal === 'function'

/** Opens the dialog and returns the matching way to hide it again. */
const showCampaignDialog = (dialog: HTMLDialogElement, keepFocus: (event: FocusEvent) => void): (() => void) => {
	if (hasShowModal(dialog)) {
		dialog.showModal()
		return () => dialog.close()
	}
	dialog.setAttribute('open', '')
	document.addEventListener('focusin', keepFocus)
	return () => {
		dialog.removeAttribute('open')
		document.removeEventListener('focusin', keepFocus)
	}
}

/** Moves Tab from the last control to the first and Shift+Tab back again. */
const wrapTabFocus = (
	event: KeyboardEvent<HTMLDialogElement>,
	first: HTMLButtonElement | null,
	last: HTMLButtonElement | null,
): void => {
	const departure: EventTarget | null = event.shiftKey ? first : last
	if (event.target !== departure) {
		return
	}
	event.preventDefault()
	const next = event.shiftKey ? last : first
	next?.focus()
}

/** Escape only needs handling where the browser has no modal dialog. */
export const handleCampaignKey = (
	event: KeyboardEvent<HTMLDialogElement>,
	first: HTMLButtonElement | null,
	last: HTMLButtonElement | null,
	dismiss: () => void,
): void => {
	if (event.key === 'Escape' && !hasShowModal(event.currentTarget)) {
		event.preventDefault()
		dismiss()
	}
	if (event.key === 'Tab') {
		wrapTabFocus(event, first, last)
	}
}
