/** One resource of an App Store Connect JSON:API response, as far as the upload reads it. */
export type AscResource = {
	type: string
	id: string
	attributes?: { version?: string | number | null }
	relationships?: { preReleaseVersion?: { data?: { id?: string } | null } }
}

/** The `GET /builds?include=preReleaseVersion` answer. */
export type AscBuildsResponse = {
	data?: AscResource[]
	included?: AscResource[]
} | null | undefined

/**
 * The single build numbered `buildNumber`, or null when App Store Connect has
 * none yet. Throws when several builds share the number or the build belongs
 * to another marketing version.
 */
export declare const acceptedBuild: (
	response: AscBuildsResponse,
	marketingVersion: string,
	buildNumber: string | number,
) => AscResource | null
