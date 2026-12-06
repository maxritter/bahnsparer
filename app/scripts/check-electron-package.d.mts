import type { FuseState } from '@electron/fuses'

/** A fuse wire as read from an Electron binary: a version plus one state per fuse index. */
export type ElectronFuseWire = { version: string } & { [fuse: number]: FuseState }

/** Rejects any archive entry outside the compiled application roots. */
export declare const inspectPackageEntries: (entries: string[]) => { files: number }

/** Rejects a binary whose fuses differ from the hardened set. */
export declare const inspectFuseWire: (wire: ElectronFuseWire) => { fuses: number }

/** Rejects an update config that points anywhere but the public repository. */
export declare const inspectUpdateConfig: (source: string) => { updater: string }

/** Checks the archive, fuses and update config of a packaged Electron binary. */
export declare const inspectElectronPackage: (value: string) => Promise<{
	files: number
	fuses: number
	updater: string
	asar: string
}>
