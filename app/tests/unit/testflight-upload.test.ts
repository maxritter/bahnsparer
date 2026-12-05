import { describe, expect, it } from 'vitest'

import { acceptedBuild } from '../../scripts/testflight-upload.mjs'

const response = (version: string, build: string) => ({
	data: [{
		type: 'builds',
		id: 'build-id',
		attributes: { version: build },
		relationships: { preReleaseVersion: { data: { id: 'version-id' } } },
	}],
	included: [{
		type: 'preReleaseVersions',
		id: 'version-id',
		attributes: { version },
	}],
})

describe('acceptedBuild', () => {
	it('recognizes the exact marketing version and build identity', () => {
		expect(acceptedBuild(response('1.2.0', '1042'), '1.2.0', '1042')).toMatchObject({
			id: 'build-id',
		})
		expect(acceptedBuild({ data: [], included: [] }, '1.2.0', '1042')).toBeNull()
	})

	it('refuses to reuse the build number for another marketing version', () => {
		expect(() => acceptedBuild(response('1.1.0', '1042'), '1.2.0', '1042')).toThrow(
			'Build 1042 belongs to 1.1.0, expected 1.2.0.',
		)
	})
})
