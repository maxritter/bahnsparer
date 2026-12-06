import type { SbbRequestSigner } from './seller-sbb.js'

const BASE64_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'

const byteAt = (bytes: Uint8Array, index: number): number => index < bytes.length ? bytes[index] : 0

const sextet = (block: number, shift: number): string => BASE64_ALPHABET.charAt((block >> shift) & 63)

const base64 = (bytes: Uint8Array): string => {
	let result = ''
	for (let index = 0; index < bytes.length; index += 3) {
		const block = (byteAt(bytes, index) << 16) | (byteAt(bytes, index + 1) << 8) | byteAt(bytes, index + 2)
		const encoded = sextet(block, 18) + sextet(block, 12) + sextet(block, 6) + sextet(block, 0)
		// One input byte yields two characters, two yield three; '=' pads the group to four.
		const present = Math.min(bytes.length - index, 3)
		result += encoded.slice(0, present + 1).padEnd(4, '=')
	}
	return result
}

const uuidFrom = (bytes: Uint8Array): string => {
	const copy = new Uint8Array(bytes)
	copy[6] = ((copy[6] ?? 0) & 0x0f) | 0x40
	copy[8] = ((copy[8] ?? 0) & 0x3f) | 0x80
	const hex = [...copy].map(value => value.toString(16).padStart(2, '0')).join('')
	return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-` +
		`${hex.slice(16, 20)}-${hex.slice(20)}`
}

/** The signing algorithm shipped by SBB's public anonymous webshop client. */
export const createWebCryptoSbbSigner = (webCrypto: Crypto = crypto): SbbRequestSigner => ({
	randomId: () => uuidFrom(webCrypto.getRandomValues(new Uint8Array(16))),
	async dynamicKey (requestId, serverOffsetMs = 0) {
		const keyBytes = new TextEncoder().encode(requestId.replaceAll('-', ''))
		if (keyBytes.length !== 32) {
			throw new Error('SBB request id must encode a 256-bit key')
		}
		const key = await webCrypto.subtle.importKey(
			'raw', keyBytes, { name: 'AES-GCM', length: 256 }, false, ['encrypt'],
		)
		const iv = webCrypto.getRandomValues(new Uint8Array(12))
		const plaintext = new TextEncoder().encode(String(Date.now() + serverOffsetMs))
		const encrypted = await webCrypto.subtle.encrypt(
			{ name: 'AES-GCM', iv, tagLength: 128 }, key, plaintext,
		)
		const bytes = new Uint8Array(iv.length + encrypted.byteLength)
		bytes.set(iv)
		bytes.set(new Uint8Array(encrypted), iv.length)
		return base64(bytes)
	},
})
