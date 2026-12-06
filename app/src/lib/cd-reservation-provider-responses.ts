// Fail-closed readers for the CD e-shop's HTML pages and JSON responses.

const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export const tokenFromHtml = (html: string): string => {
	const input = /<input\b[^>]*\bname=["']__RequestVerificationToken["'][^>]*>/i.exec(html)?.[0]
	const token = input && /\bvalue=["']([^"']+)["']/i.exec(input)?.[1]
	if (!token) {
		throw new Error('\u010cD lieferte kein Anfrage-Token')
	}
	return token
}

export const assignedModel = <T>(html: string, endPattern: RegExp): T => {
	const assignment = 'var model = '
	const endMatch = endPattern.exec(html)
	if (!endMatch || endMatch.index < 0) {
		throw new Error('\u010cD-Antwort enth\u00e4lt kein lesbares Modell')
	}
	const start = html.lastIndexOf(assignment, endMatch.index)
	if (start < 0) {
		throw new Error('\u010cD-Antwort enth\u00e4lt kein Verbindungsmodell')
	}
	const tail = html.slice(start + assignment.length, endMatch.index)
	const end = tail.lastIndexOf(';')
	if (end < 0) {
		throw new Error('\u010cD-Verbindungsmodell ist unvollst\u00e4ndig')
	}
	try {
		return JSON.parse(tail.slice(0, end)) as T
	} catch {
		throw new Error('\u010cD-Verbindungsmodell ist ung\u00fcltig')
	}
}

export const parseSearchGuid = (search: string): string => {
	let guid: string | undefined
	try {
		guid = (JSON.parse(search) as { guid?: string }).guid
	} catch {
		throw new Error('\u010cD-Suche lieferte keine g\u00fcltige Antwort')
	}
	if (!guid || !GUID.test(guid)) {
		throw new Error('\u010cD-Suche lieferte keine Verbindungs-ID')
	}
	return guid
}

interface CdComputedPrice {
	hasError?: boolean
	reservation?: { price?: number, error?: string | null }
}

const isPositiveAmount = (value: unknown): value is number =>
	typeof value === 'number' && Number.isFinite(value) && value > 0

/** The reservation price in hellers, or null when CD reports an error or no usable price. */
export const parseComputedCents = (computed: string): number | null => {
	let result: CdComputedPrice
	try {
		result = JSON.parse(computed) as CdComputedPrice
	} catch {
		throw new Error('\u010cD-Preisantwort ist ung\u00fcltig')
	}
	if (result.hasError === true || result.reservation?.error) {
		return null
	}
	const cents = result.reservation?.price
	return isPositiveAmount(cents) ? cents : null
}
