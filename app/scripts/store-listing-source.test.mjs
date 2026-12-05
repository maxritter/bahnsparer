import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { readStoreListingField } from './store-listing-source.mjs'

test('inline code explanations never hide a configured keyword field', () => {
	const doc = '## de-DE (primary locale)\n### keywords — 9 / 100\n\n`keyword` explains the intent.\n\n```\nbahn,zug\n```\n\n### name\n```\nName\n```\n'
	assert.equal(readStoreListingField(doc, '## de-DE', 'keywords'), 'bahn,zug')
})

test('a missing fence cannot read the next field or next locale instead', () => {
	const doc = '## de-DE\n### name\nNo fenced value\n### keywords\n```\nbahn\n```\n## en-US\n### name\n```\nEnglish\n```\n'
	assert.equal(readStoreListingField(doc, '## de-DE', 'name'), null)
	assert.equal(readStoreListingField(doc, '## en-US', 'name'), 'English')
})

test('the actual prepared Apple and Play sources contain every field within limits', async () => {
	const apple = await readFile(new URL('../../docs/app-store-listing.md', import.meta.url), 'utf8')
	const play = await readFile(new URL('../../docs/play-store-listing.md', import.meta.url), 'utf8')
	for (const heading of ['## de-DE', '## en-US']) {
		for (const [field, max] of Object.entries({ name: 30, subtitle: 30, promotionalText: 170, description: 4000, keywords: 100 })) {
			const value = readStoreListingField(apple, heading, field)
			assert(value, `${heading} ${field} is missing`)
			assert(value.length <= max, `${heading} ${field} exceeds ${max}`)
		}
		for (const [field, max] of Object.entries({ title: 30, shortDescription: 80, fullDescription: 4000 })) {
			const value = readStoreListingField(play, heading, field)
			assert(value && value.length <= max)
		}
	}
	assert.equal(readStoreListingField(apple, '## de-DE', 'name'), 'Bahnsparer: Zeit & Geld sparen')
	assert.equal(readStoreListingField(play, '## de-DE', 'title'), 'Bahnsparer: Zeit & Geld sparen')
	assert.match(readStoreListingField(apple, '## de-DE', 'keywords'), /preisalarm/)
})
