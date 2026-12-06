import type { DesktopArtifactIntegrity } from './verify-desktop-update-metadata.mjs'

/** Paths of one macOS release: the version, both artifacts and the latest-mac.yml feed. */
export type MacosUpdateMetadataOptions = {
	version: string
	dmg: string
	zip: string
	channel: string
}

/** Integrity of the finalized DMG and update ZIP, as the feed records them. */
export type MacosUpdateArtifacts = {
	dmg: DesktopArtifactIntegrity
	zip: DesktopArtifactIntegrity
}

/** Verify latest-mac.yml against the finalized DMG and update ZIP bytes. */
export declare const verifyMacosUpdateMetadata: (options: MacosUpdateMetadataOptions) => Promise<MacosUpdateArtifacts>

/** Refresh and verify latest-mac.yml after the DMG has been signed and stapled. */
export declare const finalizeMacosUpdateMetadata: (options: MacosUpdateMetadataOptions) => Promise<MacosUpdateArtifacts>
