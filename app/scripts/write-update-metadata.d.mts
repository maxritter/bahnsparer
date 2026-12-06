/** The manifest entry written for one desktop update artifact. */
export type WrittenUpdateMetadata = {
	file: string
	sha512: string
	size: number
	blockMapSize?: number
}

/** Write the update manifest for an already verified desktop artifact. */
export declare const writeUpdateMetadata: (options: {
	version: string
	artifact: string
	output: string
	releaseDate?: string
}) => Promise<WrittenUpdateMetadata>
