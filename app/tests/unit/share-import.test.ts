import { describe, expect, it } from 'vitest'
import { IMPORT_URL, importUrlLink, sharedBahnLink, sharedJourneyId } from '../../src/lib/share-import.js'

describe('sharedBahnLink', () => {
	it('finds the link inside a share that is mostly prose', () => {
		// A share sheet hands over a whole message, not a bare URL.
		const text = 'Schau mal, meine Reise:\nBerlin Hbf ab 09:37\n'
			+ 'https://www.bahn.de/buchung/start?soid=A%3D1%40L%3D8011160%40&zoid=A%3D1%40L%3D8000261%40&hd=2026-08-17T09:37:00\n'
			+ 'Bis dann!'

		expect(sharedBahnLink(text))
			.toBe('https://www.bahn.de/buchung/start?soid=A%3D1%40L%3D8011160%40&zoid=A%3D1%40L%3D8000261%40&hd=2026-08-17T09:37:00')
	})

	it('takes a bare link unchanged', () => {
		const link = 'https://int.bahn.de/buchung/start?soid=a&zoid=b'

		expect(sharedBahnLink(link)).toBe(link)
	})

	it('accepts the bahn.de hosts the app actually deals with', () => {
		expect(sharedBahnLink('go https://www.bahn.de/x')).toBe('https://www.bahn.de/x')
		expect(sharedBahnLink('go https://int.bahn.de/x')).toBe('https://int.bahn.de/x')
		expect(sharedBahnLink('go https://bahn.de/x')).toBe('https://bahn.de/x')
	})

	it('ignores a link to somewhere else entirely', () => {
		// A share from any other app must not be treated as a journey.
		expect(sharedBahnLink('https://example.com/bahn.de/nope')).toBeNull()
		expect(sharedBahnLink('https://nichtbahn.de/x')).toBeNull()
	})

	it('is null for text with no link at all', () => {
		expect(sharedBahnLink('Berlin Hbf ab 09:37')).toBeNull()
		expect(sharedBahnLink('')).toBeNull()
	})

	it('stops at whitespace, so trailing prose is not swallowed into the URL', () => {
		expect(sharedBahnLink('a https://bahn.de/x?y=1 und noch was')).toBe('https://bahn.de/x?y=1')
	})

	it('drops a trailing sentence mark that punctuation, not the URL, put there', () => {
		expect(sharedBahnLink('Hier: https://bahn.de/x?y=1.')).toBe('https://bahn.de/x?y=1')
		expect(sharedBahnLink('Hier (https://bahn.de/x?y=1)')).toBe('https://bahn.de/x?y=1')
	})
})

describe('importUrlLink', () => {
	it('reads back a link the native side wrapped for the WebView', () => {
		const link = 'https://www.bahn.de/buchung/start?soid=a&zoid=b&hd=2026-08-17T09:37:00'
		const wrapped = `${IMPORT_URL}?url=${encodeURIComponent(link)}`

		expect(importUrlLink(wrapped)).toBe(link)
	})

	it('ignores any other deep link the app may be opened with', () => {
		expect(importUrlLink('bahnsparer://something-else?url=x')).toBeNull()
		expect(importUrlLink('https://www.bahn.de/buchung/start?soid=a')).toBeNull()
	})

	it('is null when the wrapper carries no link', () => {
		expect(importUrlLink(IMPORT_URL)).toBeNull()
		expect(importUrlLink(`${IMPORT_URL}?url=`)).toBeNull()
	})

	it('does not let a wrapper smuggle in a non-bahn.de target', () => {
		// The native side only ever wraps what `sharedBahnLink` accepted, but the
		// WebView must not trust that - the URL arrives from outside the app.
		const wrapped = `${IMPORT_URL}?url=${encodeURIComponent('https://evil.example/x')}`

		expect(importUrlLink(wrapped)).toBeNull()
	})

	it('parses the RAW shared message, which is what Android actually sends', () => {
		// MainActivity forwards the share untouched so the link logic exists once,
		// here, where it is tested - rather than a second time in Java.
		const link = 'https://www.bahn.de/buchung/start?soid=a&zoid=b'
		const text = `Meine Reise:\n${link}\nBis dann!`
		const wrapped = `${IMPORT_URL}?text=${encodeURIComponent(text)}`

		expect(importUrlLink(wrapped)).toBe(link)
	})

	it('is null for a raw share that carries no bahn.de link', () => {
		const wrapped = `${IMPORT_URL}?text=${encodeURIComponent('Schoene Gruesse aus Koeln')}`

		expect(importUrlLink(wrapped)).toBeNull()
	})

	it('does not trust a raw share pointing somewhere else', () => {
		const wrapped = `${IMPORT_URL}?text=${encodeURIComponent('go https://evil.example/x')}`

		expect(importUrlLink(wrapped)).toBeNull()
	})
})

describe('sharedJourneyId', () => {
	it('reads the DB Navigator journey id from a full shared message', () => {
		const id = '918899f1-7080-416f-895a-f336adf7295f'
		const text = `Meine Reise im DB Navigator:\nhttps://www.bahn.de/buchung/start?vbid=${id}\nBis dann!`

		expect(sharedJourneyId(text)).toBe(id)
	})

	it('works in the Background Runner without the URL global', () => {
		const id = '918899f1-7080-416f-895a-f336adf7295f'
		const text = `Meine Reise im DB Navigator:\nhttps://www.bahn.de/buchung/start?vbid=${id}`
		const nativeUrl = Object.getOwnPropertyDescriptor(globalThis, 'URL')

		try {
			Object.defineProperty(globalThis, 'URL', { configurable: true, value: undefined })
			expect(sharedJourneyId(text)).toBe(id)
		} finally {
			if (nativeUrl) Object.defineProperty(globalThis, 'URL', nativeUrl)
			else delete (globalThis as { URL?: typeof URL }).URL
		}
	})

	it('rejects a malformed id and links from other hosts', () => {
		expect(sharedJourneyId('https://www.bahn.de/buchung/start?vbid=not-an-id')).toBeNull()
		expect(sharedJourneyId('https://example.com/?vbid=918899f1-7080-416f-895a-f336adf7295f')).toBeNull()
	})
})
