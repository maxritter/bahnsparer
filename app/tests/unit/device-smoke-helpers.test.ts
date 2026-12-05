import { describe, expect, it } from 'vitest'

import {
	bottomTabRef, isRetryableAndroidSnapshotFailure, latestRunnerScreenshot, topFlowStepRef,
	uniqueNodeRef, versionAtLeast,
} from '../../scripts/device-smoke-helpers.mjs'

describe('physical-device smoke helpers', () => {
	it('selects the bottom navigation tab instead of a similarly named content action', () => {
		const nodes = [
			{ type: 'Application', rect: { height: 1000 } },
			{ type: 'Button', label: 'Preise für 7 Tage suchen', rect: { y: 500 }, ref: 'e10' },
			{ type: 'Button', label: 'Preise, 2', rect: { y: 940 }, ref: 'e20' },
		]

		expect(bottomTabRef(nodes, 'Preise')).toBe('@e20')
	})

	/*
	 * The tree agent-device actually returns on this app, captured from a
	 * Pixel 7a on 2026-08-18.
	 *
	 * Two things differ from the iOS shape above, and both used to break the
	 * smoke run on its very first tab press: there is no `application` node to
	 * take the screen height from, and the tabs arrive as `android.view.View`
	 * rather than as a role. The old fixture was iOS-shaped for both platforms,
	 * so the test passed while `npm run device:smoke --platform android` could
	 * never work.
	 */
	it('selects the bottom navigation tab from an Android tree with no application node', () => {
		const nodes = [
			{ type: 'android.webkit.WebView', rect: { x: 0, y: 0, width: 1080, height: 2400 }, ref: 'e1' },
			{
				type: 'android.widget.Button',
				label: 'Preise für 14 Tage suchen',
				rect: { x: 42, y: 1204, width: 996, height: 132 },
				ref: 'e12',
			},
			{
				type: 'android.view.View',
				label: 'Preise',
				rect: { x: 267, y: 2168, width: 273, height: 170 },
				ref: 'e32',
			},
		]

		expect(bottomTabRef(nodes, 'Preise')).toBe('@e32')
	})

	it('selects the top search-flow step instead of the same-named bottom tab', () => {
		const nodes = [
			{ type: 'android.webkit.WebView', rect: { x: 0, y: 0, width: 1080, height: 2400 }, ref: 'e1' },
			{ type: 'android.view.View', label: 'Suche', rect: { y: 250 }, ref: 'e7' },
			{ type: 'android.view.View', label: 'Suche', rect: { y: 2200 }, ref: 'e32' },
		]

		expect(topFlowStepRef(nodes, 'Suche')).toBe('@e7')
	})

	it('fails closed when a bottom tab is ambiguous', () => {
		const nodes = [
			{ type: 'Application', rect: { height: 1000 } },
			{ type: 'Button', label: 'Fahrten', rect: { y: 940 }, ref: 'e20' },
			{ type: 'Button', label: 'Fahrten, 2', rect: { y: 940 }, ref: 'e21' },
		]

		expect(() => bottomTabRef(nodes, 'Fahrten')).toThrow('Expected one bottom navigation button')
	})

	it('fails closed when nothing in the tree carries bounds', () => {
		expect(() => bottomTabRef([{ type: 'android.view.View', label: 'Profil', ref: 'e9' }], 'Profil'))
			.toThrow('no bounds on any node')
	})

	it('uses the exact fresh node reference for a unique dialog action', () => {
		const nodes = [
			{ type: 'Button', label: 'Schließen', ref: 'e5' },
			{ type: 'Text', label: 'Preisalarm hinzufügen', ref: 'e6' },
		]

		expect(uniqueNodeRef(nodes, 'Schließen')).toBe('@e5')
		expect(() => uniqueNodeRef([...nodes, { label: 'Schließen', ref: 'e9' }], 'Schließen'))
			.toThrow('Expected one node labelled Schließen')
	})

	it('retries only the named Android snapshot-helper retirement race', () => {
		expect(isRetryableAndroidSnapshotFailure(
			'"reason":"android_snapshot_helper_retirement_unconfirmed"',
		)).toBe(true)
		expect(isRetryableAndroidSnapshotFailure(
			'Android snapshot helper could not confirm release of device automation ownership',
		)).toBe(true)
		expect(isRetryableAndroidSnapshotFailure('Expected one bottom navigation button')).toBe(false)
	})

	it('compares dotted tool versions numerically', () => {
		expect(versionAtLeast('0.20.10', '0.20.10')).toBe(true)
		expect(versionAtLeast('0.21.0', '0.20.10')).toBe(true)
		expect(versionAtLeast('0.20.8', '0.20.10')).toBe(false)
	})

	it('selects only the newest runner screenshot created by the failed capture', () => {
		expect(latestRunnerScreenshot([
			'screenshot-1788044000000.png',
			'notes.txt',
			'screenshot-1788044123597.png',
			'screenshot-1788044123000.png',
		], 1788044122000, 1788044124000)).toBe('screenshot-1788044123597.png')
		expect(latestRunnerScreenshot([
			'screenshot-1788044000000.png',
		], 1788044122000, 1788044124000)).toBeNull()
	})
})
