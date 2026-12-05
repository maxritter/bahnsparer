/** DB's Akamai edge rejected this client or network before the request reached the API. */
export class BlockedError extends Error {
	constructor () {
		super('DB rejected this client (OPS_BLOCKED). Its TLS fingerprint or network is not accepted.')
		this.name = 'BlockedError'
	}
}
