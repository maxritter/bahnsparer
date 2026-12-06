export const CD_ORIGIN = 'https://www.cd.cz'
const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export type CdPage = 'entry' | 'internal' | 'ready'

const EXACT_PATHS: ReadonlyMap<string, CdPage> = new Map([
	['/en/spojeni-a-jizdenka/', 'entry'],
	['/en/spojeni-a-jizdenka/selectconnection/', 'internal'],
])

const GUID_PREFIXES: ReadonlyArray<readonly [string, CdPage]> = [
	['/en/spojeni-a-jizdenka/spojeni-tam/', 'internal'],
	['/en/spojeni-a-jizdenka/cesta/', 'ready'],
]

const parsedUrl = (rawUrl: string): URL | null => {
	try {
		return new URL(rawUrl)
	} catch {
		return null
	}
}

const hasExtraUrlParts = (url: URL): boolean =>
	[url.username, url.password, url.port, url.search, url.hash].some(Boolean)

const isPlainCdUrl = (url: URL): boolean =>
	url.origin === CD_ORIGIN && url.protocol === 'https:' && !hasExtraUrlParts(url)

const guidPage = (pathname: string): CdPage | null => {
	const match = GUID_PREFIXES.find(([prefix]) =>
		pathname.startsWith(prefix) && GUID.test(pathname.slice(prefix.length)))
	return match ? match[1] : null
}

export const exactPage = (rawUrl: string): CdPage | null => {
	const url = parsedUrl(rawUrl)
	if (!url || !isPlainCdUrl(url)) {
		return null
	}
	return EXACT_PATHS.get(url.pathname) ?? guidPage(url.pathname)
}
