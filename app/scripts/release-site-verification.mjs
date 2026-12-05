const RELEASE_METADATA = new Set([
	'site/src/data/android-release.json',
	'site/src/data/desktop-release.json',
	'site/src/data/release-history.json',
	'site/public/sitemap.xml',
])

export const siteVerificationCommands = ({ verifiedSource, changedPaths }) => {
	if (verifiedSource && changedPaths.every(path => RELEASE_METADATA.has(path))) {
		return [
			['bun', ['run', 'test',
				'src/lib/android-release.test.ts',
				'src/lib/desktop-release.test.ts',
				'src/lib/release-history.test.ts',
				'src/lib/app-policy.test.ts',
				'src/lib/release-notifications.test.ts',
			]],
			['node', ['scripts/generate-sitemap.mjs']],
		]
	}
	return [
		['bun', ['run', 'lint']],
		['bun', ['run', 'typecheck']],
		['bun', ['run', 'test']],
		['bun', ['run', 'build:dev']],
	]
}
