import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { wantedFromDoc } from '../../scripts/appstore-metadata.mjs'

const LISTING_DOC = resolve(import.meta.dirname, '../../../docs/app-store-listing.md')

const buildDoc = (deKeywords: string, enKeywords = 'bahn,rail,ticket') => [
	'## de-DE',
	'### name',
	'```',
	'Bahnsparer',
	'```',
	'### subtitle',
	'```',
	'Bahnpreise vergleichen',
	'```',
	'### promotionalText',
	'```',
	'Preise vergleichen.',
	'```',
	'### description',
	'```',
	'Beschreibung.',
	'```',
	'### keywords',
	'```',
	deKeywords,
	'```',
	'## en-US',
	'### name',
	'```',
	'Bahnsparer',
	'```',
	'### subtitle',
	'```',
	'German train fares',
	'```',
	'### promotionalText',
	'```',
	'Compare fares.',
	'```',
	'### description',
	'```',
	'Description.',
	'```',
	'### keywords',
	'```',
	enKeywords,
	'```',
].join('\n')

describe('appstore metadata validation', () => {
	it('enforces Apple\'s 100 UTF-8 byte limit for keywords rather than UTF-16 character length', () => {
		// 96 chars including 5 umlauts = 101 UTF-8 bytes (exceeds Apple's 100-byte limit).
		const tooManyBytes = `${'\u00e4\u00f6\u00fc\u00e4\u00f6'}${'a'.repeat(91)}`
		expect(tooManyBytes.length).toBe(96)
		expect(Buffer.byteLength(tooManyBytes, 'utf8')).toBe(101)
		expect(() => wantedFromDoc(buildDoc(tooManyBytes))).toThrow('de-DE keywords is 101 UTF-8 bytes; limit 100')

		// 95 chars including 5 umlauts = 100 UTF-8 bytes (accepted).
		const exactBytes = `${'\u00e4\u00f6\u00fc\u00e4\u00f6'}${'a'.repeat(90)}`
		expect(Buffer.byteLength(exactBytes, 'utf8')).toBe(100)
		expect(wantedFromDoc(buildDoc(exactBytes))['de-DE'].keywords).toBe(exactBytes)
	})

	it('parses all locales and fields from a valid listing document', () => {
		const wanted = wantedFromDoc(buildDoc('bahn,sparpreis,ice', 'bahn,rail,ticket'))
		expect(wanted['de-DE']).toMatchObject({
			name: 'Bahnsparer',
			subtitle: 'Bahnpreise vergleichen',
			promotionalText: 'Preise vergleichen.',
			description: 'Beschreibung.',
			keywords: 'bahn,sparpreis,ice',
		})
		expect(wanted['en-US']).toMatchObject({
			name: 'Bahnsparer',
			subtitle: 'German train fares',
			promotionalText: 'Compare fares.',
			description: 'Description.',
			keywords: 'bahn,rail,ticket',
		})
	})

	it.skipIf(!existsSync(LISTING_DOC))('accepts docs/app-store-listing.md within all character and UTF-8 byte limits', () => {
		const doc = readFileSync(LISTING_DOC, 'utf8')
		const wanted = wantedFromDoc(doc)
		expect(Buffer.byteLength(wanted['de-DE'].keywords, 'utf8')).toBeLessThanOrEqual(100)
		expect(Buffer.byteLength(wanted['en-US'].keywords, 'utf8')).toBeLessThanOrEqual(100)
	})
})
