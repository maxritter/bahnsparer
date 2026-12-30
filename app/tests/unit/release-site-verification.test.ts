import { describe, expect, it } from 'vitest'
import { siteVerificationCommands } from '../../scripts/release-site-verification.mjs'

describe('release website verification', () => {
	it('checks both manifests, complete history, policy and notifications after metadata-only writes', () => {
		const commands = siteVerificationCommands({
			verifiedSource: true,
			changedPaths: [
				'site/src/data/android-release.json',
				'site/src/data/desktop-release.json',
				'site/src/data/release-history.json',
				'site/public/sitemap.xml',
			],
		})
		expect(commands[0][1]).toEqual(['run', 'test',
			'src/lib/android-release.test.ts',
			'src/lib/desktop-release.test.ts',
			'src/lib/release-history.test.ts',
			'src/lib/app-policy.test.ts',
			'src/lib/release-notifications.test.ts',
		])
		expect(commands[1]).toEqual(['node', ['scripts/generate-sitemap.mjs']])
	})

	it.each([
		'site/src/routes/index.tsx',
		'site/package.json',
		'site/src/data/rail-data.json',
		'site/src/data/press-coverage.ts',
		'app/src/styles.css',
		'design/system/tokens.json',
	])('keeps the full site gates when %s changes after the source check', path => {
		expect(siteVerificationCommands({ verifiedSource: true, changedPaths: [path] }))
			.toEqual([
				['bun', ['run', 'lint']],
				['bun', ['run', 'typecheck']],
				['bun', ['run', 'test']],
				['bun', ['run', 'build:dev']],
			])
	})

	it('keeps full verification for an old or bypassed checkpoint without source proof', () => {
		expect(siteVerificationCommands({
			verifiedSource: false,
			changedPaths: ['site/src/data/desktop-release.json'],
		})).toHaveLength(4)
	})
})
