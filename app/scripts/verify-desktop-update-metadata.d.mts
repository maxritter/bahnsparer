/** SHA-512, size and (for AppImages) embedded blockmap size of one update artifact. */
export type DesktopArtifactIntegrity = {
	file: string
	sha512: string
	size: number
	blockMapSize?: number
}

/** Read and validate the blockmap electron-builder appends to an AppImage. */
export declare const appImageEmbeddedBlockMapSize: (artifact: string, artifactSize: number) => Promise<number>

/** Stream the SHA-512 and size of one immutable desktop update artifact. */
export declare const desktopArtifactIntegrity: (artifact: string) => Promise<DesktopArtifactIntegrity>

/** Assert exact artifact integrity and primary compatibility fields in an updater feed. */
export declare const assertDesktopUpdateMetadata: (options: {
	source: string
	version: string
	artifacts: DesktopArtifactIntegrity[]
	primary: DesktopArtifactIntegrity
	channelName?: string
}) => void

/** Verify a latest*.yml feed against exact local desktop artifact bytes. */
export declare const verifyDesktopUpdateMetadata: (options: {
	version: string
	channel: string
	primaryArtifact: string
	artifactPaths: string[]
}) => Promise<{ artifacts: DesktopArtifactIntegrity[], primary: DesktopArtifactIntegrity }>
