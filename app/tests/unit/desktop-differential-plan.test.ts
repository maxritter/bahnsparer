import { describe, expect, it } from 'vitest'
import { differentialPlan } from '../../scripts/desktop-differential-plan.mjs'

const blockMap = (checksums: string[], sizes: number[]) => ({
	version: '2',
	files: [{ name: 'file', offset: 0, checksums, sizes }],
})

describe('desktop differential plan', () => {
	it('counts reusable and changed blocks exactly', () => {
		expect(differentialPlan({
			oldBlockMap: blockMap(['same', 'old'], [10, 10]),
			newBlockMap: blockMap(['same', 'new'], [10, 10]),
			artifactBytes: 20,
		})).toEqual({
			artifactBytes: 20,
			copyBytes: 10,
			downloadBytes: 10,
			downloadPercent: 50,
			operations: 2,
		})
	})

	it('includes embedded AppImage metadata in downloaded bytes', () => {
		expect(differentialPlan({
			oldBlockMap: blockMap(['same'], [10]),
			newBlockMap: blockMap(['same'], [10]),
			artifactBytes: 14,
			metadataBytes: 4,
		})).toMatchObject({ copyBytes: 10, downloadBytes: 4, downloadPercent: 28.6 })
	})

	it('rejects a plan that cannot reconstruct the complete artifact', () => {
		expect(() => differentialPlan({
			oldBlockMap: blockMap(['same'], [10]),
			newBlockMap: blockMap(['same'], [10]),
			artifactBytes: 11,
		})).toThrow('plan covers 10 bytes, artifact has 11')
	})
})
