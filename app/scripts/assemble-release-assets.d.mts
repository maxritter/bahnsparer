/** One desktop download in the public release manifest. */
export type ReleaseDesktopArtifact = {
	platform: string
	arch: string
	format: string
	file: string
	url: string
	sha256: string
	bytes: number
}

/** The public `release.json` manifest. */
export type ReleaseManifest = {
	schemaVersion: number
	version: string
	sourceCommit: string
	publishedAt: string
	artifacts: ReleaseDesktopArtifact[]
}

/** The public `android-release.json` manifest. */
export type AndroidReleaseManifest = {
	version: string
	versionCode: number
	publishedAt: string
	apk: { url: string, sha256: string, bytes: number }
	changelog: string
}

export type AssembledReleaseAssets = {
	version: string
	versionCode: number
	releaseTag: string
	publishedAt: string
	artifacts: string[]
	manifest: ReleaseManifest
	android: AndroidReleaseManifest
}

/** Build public manifests and checksums from locally verified release packages. */
export declare const assembleReleaseAssets: (options: {
	version: string
	versionCode: number
	sourceCommit: string
	releaseTag?: string
	artifactsDirectory: string
	notePath: string
	publishedAt?: string
}) => Promise<AssembledReleaseAssets>
