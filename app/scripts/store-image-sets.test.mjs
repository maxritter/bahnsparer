import test from 'node:test'
import assert from 'node:assert/strict'
import { storeImagePaths, RESULT_FIRST_ORDER } from './store-image-sets.mjs'

test('English upload paths use separate source assets across all store devices', () => {
	for (const preset of ['ios-6.9', 'ipad-13', 'android-phone', 'android-tablet']) {
		const de = storeImagePaths('/repo', preset, 'de-DE')
		const en = storeImagePaths('/repo', preset, 'en-US')
		assert.equal(en.length, 8)
		assert(en.every(path => path.includes('/docs/store/en/')))
		assert(de.every(path => !en.includes(path)))
	}
	assert.throws(() => storeImagePaths('/repo', 'ios-6.9', 'fr-FR'), /Unsupported store locale/)
})

test('a prepared experiment cannot replace the default upload set implicitly', () => {
	const control = storeImagePaths('/repo', 'ios-6.9', 'de-DE')
	const variant = storeImagePaths('/repo', 'ios-6.9', 'de-DE', 'results-first')
	assert(variant.every(path => path.includes('/experiments/results-first/')))
	assert(control.every(path => !variant.includes(path)))
	assert.deepEqual(RESULT_FIRST_ORDER.slice(0, 3), ['02', '04', '03'])
	assert.equal(new Set(RESULT_FIRST_ORDER).size, 8)
})
