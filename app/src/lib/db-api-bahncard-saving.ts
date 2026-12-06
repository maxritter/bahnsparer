// DB's own BahnCard saving figure, "12,34 EUR Ersparnis", as written in an
// offer condition. Shared by the int.bahn.de and the Vendo fare parsers.

// Only the part from the comma on is a regular expression: a leading
// `[\d.]+` would be retried from every digit of a long number. The euro digits
// are read backwards from the comma instead.
const SAVING_TAIL = /,(\d{2})\s*(?:\u20ac|EUR)\s*Ersparnis/gi
const EURO_DIGIT = /[\d.]/

export interface SavingParts {
	/** The euro digits as written, thousands dots included, e.g. "1.234". */
	euros: string
	/** The two cent digits. */
	cents: string
}

const eurosBefore = (text: string, comma: number): string => {
	let start = comma
	while (start > 0 && EURO_DIGIT.test(text[start - 1])) {
		start--
	}
	return text.slice(start, comma)
}

/** The first saving stated in `text`, or null when it states none. */
export const bahncardSavingParts = (text: string): SavingParts | null => {
	for (const match of text.matchAll(SAVING_TAIL)) {
		const euros = eurosBefore(text, match.index)
		if (euros) {
			return { euros, cents: match[1] }
		}
	}
	return null
}
