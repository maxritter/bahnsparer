// The dev relay's per-host cookie jar, so a provider session survives from
// one relayed request to the next. Dev-only; re-exported by vite.config.curl.ts.

const remoteCookies = new Map<string, Map<string, string>>()

export const cookieHeader = (hostname: string): string | null => {
	const jar = remoteCookies.get(hostname)
	return jar && jar.size > 0
		? [...jar.entries()].map(([name, value]) => `${name}=${value}`).join('; ')
		: null
}

const jarFor = (hostname: string): Map<string, string> => {
	let jar = remoteCookies.get(hostname)
	if (!jar) {
		jar = new Map()
		remoteCookies.set(hostname, jar)
	}
	return jar
}

const rememberCookie = (jar: Map<string, string>, header: string): void => {
	const pair = header.split(';', 1)[0]
	const separator = pair.indexOf('=')
	if (separator <= 0) {
		return
	}
	const name = pair.slice(0, separator).trim()
	const value = pair.slice(separator + 1).trim()
	if (/max-age=0/i.test(header) || value === '') {
		jar.delete(name)
	} else {
		jar.set(name, value)
	}
}

export const rememberCookies = (hostname: string, headers: string[]): void => {
	const jar = jarFor(hostname)
	for (const header of headers) {
		rememberCookie(jar, header)
	}
}
