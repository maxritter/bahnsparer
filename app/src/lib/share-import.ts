// Taking a journey in from the OS share sheet.
//
// The app has had a paste box in the search form since the beginning, and
// `parseShopLink` already turns a bahn.de link into a whole search - route,
// travellers, class, products, return day. What was missing is the step before
// it: letting the traveller SHARE a link to Bahnsparer instead of copying it,
// switching apps and pasting.
//
// Android does that by handing the app an ACTION_SEND intent.
// `MainActivity.adoptSharedText` rewrites it into a `bahnsparer://import` view
// intent before Capacitor loads, exactly as it already does for Background
// Runner notification taps, so the WebView receives it through the ordinary
// `appUrlOpen` path and needs no custom plugin.
//
// DB Navigator shares a block of prose containing a `?vbid=<id>` link.
// `int.bahn.de/web/api/angebote/verbindung/{id}` resolves that id to a
// `hinfahrtRecon` token, which the recon endpoint turns back into the whole
// connection. `sharedJourneyId` keeps the extraction and the trust-boundary
// validation here; `db-api.ts`'s `journeyFromShare` performs the two requests.
// Verified live 2026-08-17. See `docs/db-api-findings.md`.

/** The internal URL the native side wraps a shared link in. */
export const IMPORT_URL = 'bahnsparer://import'

/**
 * The bahn.de hosts a shared link may point at.
 *
 * An allowlist rather than a substring test: `https://example.com/bahn.de/x`
 * contains "bahn.de" and is not a DB link, and the text arrives from another
 * app entirely.
 */
const BAHN_HOSTS = new Set(['bahn.de', 'www.bahn.de', 'int.bahn.de'])
const HTTPS_URL = /^https:\/\/([^/:?#]+)(?::(\d{1,5}))?(?=[/?#]|$)/i

/** Punctuation wrapped around a URL by the prose, rather than part of it. */
const TRAILING = /[.,;:!?)\]}>"']+$/
const LEADING = /^[([{<"']+/

const isBahnLink = (candidate: string): boolean => {
	const match = HTTPS_URL.exec(candidate)
	if (!match || !BAHN_HOSTS.has(match[1].toLowerCase())) return false
	return match[2] === undefined || Number(match[2]) <= 65_535
}

/** One decoded query value without URL APIs unavailable in the Background Runner. */
const queryValue = (url: string, name: string): string | null => {
	const queryStart = url.indexOf('?')
	const hashStart = url.indexOf('#')
	if (queryStart < 0 || (hashStart >= 0 && hashStart < queryStart)) return null
	const query = url.slice(queryStart + 1, hashStart < 0 ? undefined : hashStart)
	for (const field of query.split('&')) {
		const separator = field.indexOf('=')
		const rawName = separator < 0 ? field : field.slice(0, separator)
		const rawValue = separator < 0 ? '' : field.slice(separator + 1)
		try {
			if (decodeURIComponent(rawName.replace(/\+/g, ' ')) === name) {
				return decodeURIComponent(rawValue.replace(/\+/g, ' '))
			}
		} catch {
			return null
		}
	}
	return null
}

/**
 * The first bahn.de link in shared text, or null.
 *
 * A share sheet hands over a whole message - DB's own share is several lines of
 * prose with the link in the middle - so this scans rather than expecting a
 * bare URL.
 */
export const sharedBahnLink = (text: string): string | null => {
	for (const raw of text.split(/\s+/)) {
		const candidate = raw.replace(LEADING, '').replace(TRAILING, '')
		if (candidate && isBahnLink(candidate)) return candidate
	}
	return null
}

/** DB Navigator puts the shared trip behind an opaque id in `?vbid=`. */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/**
 * The DB Navigator journey id in shared text, after host and UUID validation.
 *
 * DB's own share is prose plus `https://www.bahn.de/buchung/start?vbid=<uuid>`,
 * and `db-api.ts`'s `journeyFromShare` resolves it: the id yields a
 * `hinfahrtRecon` token, and that token rebuilds the whole connection through
 * the recon endpoint. Verified 2026-08-17 against a real id.
 *
 * ⛔ Do NOT look for this on the Vendo host. `app.services-bahn.de`'s
 * `/angebote/verbindung/teilen` is the CREATE direction and answers 400 to a
 * POST and 404 to any `/teilen/{id}` read - probing it is what produced the
 * earlier, wrong conclusion that a shared trip could not be resolved at all.
 * The resolve lives on `int.bahn.de/web/api/angebote/verbindung/{id}`.
 *
 * The UUID check is a trust boundary, not tidiness: the id goes straight into
 * a request path, and the text came from another app.
 */
export const sharedJourneyId = (text: string): string | null => {
	for (const raw of text.split(/\s+/)) {
		const candidate = raw.replace(LEADING, '').replace(TRAILING, '')
		if (!candidate || !isBahnLink(candidate)) continue
		const id = queryValue(candidate, 'vbid')
		if (id && UUID.test(id)) return id
	}
	return null
}

/**
 * The bahn.de link carried by a `bahnsparer://import` URL, or null.
 *
 * Two wrapper forms, and the second is the one Android actually sends:
 *
 * - `?text=` the RAW shared message. All parsing happens here, which is why
 *   `MainActivity.adoptSharedText` carries no link logic of its own - a second
 *   copy of "find the bahn.de link" in Java would drift from this one silently,
 *   and only this one has tests.
 * - `?url=` an already-extracted link, for an ordinary deep link into the app.
 *
 * ⛔ Both re-check the host. The payload originates in another app, and what
 * reaches `importLink` decides what the app then requests.
 */
export const importUrlLink = (url: string): string | null => {
	if (!url.startsWith(`${IMPORT_URL}?`) && url !== IMPORT_URL) return null

	const shared = queryValue(url, 'text')
	if (shared) return sharedBahnLink(shared)

	const link = queryValue(url, 'url')
	if (!link || !isBahnLink(link)) return null
	return link
}
