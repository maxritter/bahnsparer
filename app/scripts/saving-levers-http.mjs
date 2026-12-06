// The request layer of saving-levers.mjs: curl with an honest status code and
// the 429 backoff DB's token bucket needs.
//
// curl, not fetch: `bahnsparer-db-api.md` - DB answers a scripting runtime's TLS
// fingerprint with 403 OPS_BLOCKED, and Flix is fetched the same way for
// consistency rather than because it blocks.
//
// The status code is read, not discarded. DB's 429 is a cumulative token bucket
// that clears in 15-30s, and its body parses as JSON with no `intervalle` - so a
// throttled request that is not recognised as one lands in the data as "DB sold
// nothing that day". Measured: a second full pass an hour after the first came
// back with 15 priced days on a route that had 28, purely from that. Caching an
// unknown as a fact is the same bug `bahnsparer-other-operators.md` names for
// Flix, and it biases every lever downward.

import { execFileSync } from 'node:child_process'

const CURL = 'curl'

/** Blocks for the given seconds; the study runs strictly one request at a time. */
export const sleep = seconds => {
	Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, seconds * 1000)
}

const curlStatus = (args) => {
	const out = execFileSync(CURL, ['-s', '--compressed', '-m', '40',
		'-w', String.raw`\n%{http_code}`, ...args], { encoding: 'utf8', maxBuffer: 32e6 })
	const cut = out.lastIndexOf('\n')
	return { status: Number(out.slice(cut + 1)), body: out.slice(0, cut) }
}

/** Retries a 429 with the backoff DB's bucket actually needs. Throws otherwise. */
const RETRY_WAITS = [20, 40, 60]
export const curl = (args) => {
	for (let attempt = 0; ; attempt++) {
		const { status, body } = curlStatus(args)
		// `tagesbestpreis` answers 201, not 200. Accepting only 200 turned every
		// fare request into a failure and emptied the whole study.
		if (status >= 200 && status < 300) {
			return body
		}
		if (status !== 429 || attempt >= RETRY_WAITS.length) {
			throw new Error(`HTTP ${status}`)
		}
		process.stderr.write(`  429, warte ${RETRY_WAITS[attempt]}s\n`)
		sleep(RETRY_WAITS[attempt])
	}
}

export const getJson = url => JSON.parse(curl([url]))
