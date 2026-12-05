interface CancellationNote {
	text?: string
}

const CANCELLATION = /entf(ae|\u00e4)llt|ausfall|gecancelt|f(ae|\u00e4)llt[\s\w.()-]{0,60}?\baus\b/i

/** Recognises the cancellation phrases DB uses in realtime notes. */
export const hasCancellationNote = (notes?: readonly CancellationNote[]): boolean =>
	(notes ?? []).some(note => CANCELLATION.test(note.text ?? ''))
