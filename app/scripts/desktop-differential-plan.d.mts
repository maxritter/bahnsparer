/** One file of an electron-builder blockmap. */
export type BlockMapFile = {
	name: string
	offset: number
	checksums: string[]
	sizes: number[]
}

/** An electron-builder version 2 blockmap. */
export type BlockMap = { version: string, files: BlockMapFile[] }

/** The changed-byte plan electron-updater uses for a differential download. */
export type DifferentialPlan = {
	artifactBytes: number
	copyBytes: number
	downloadBytes: number
	downloadPercent: number
	operations: number
}

/** Read the gzip blockmap published beside an NSIS installer or macOS ZIP. */
export declare const readExternalBlockMap: (path: string) => Promise<BlockMap>

/** Read the deflate blockmap electron-builder appends to an AppImage. */
export declare const readEmbeddedAppImageBlockMap: (path: string) => Promise<{
	blockMap: BlockMap
	metadataBytes: number
	artifactBytes: number
}>

/** Calculate the exact changed-byte plan electron-updater will use. */
export declare const differentialPlan: (options: {
	oldBlockMap: BlockMap
	newBlockMap: BlockMap
	artifactBytes: number
	metadataBytes?: number
}) => DifferentialPlan

export declare const externalDifferentialPlan: (options: {
	oldArtifact: string
	oldBlockMap: string
	newArtifact: string
	newBlockMap: string
}) => Promise<DifferentialPlan>

export declare const appImageDifferentialPlan: (options: {
	oldArtifact: string
	newArtifact: string
}) => Promise<DifferentialPlan>
