/** One device as `agent-device devices --json` lists it. */
export type AgentDevice = {
	platform: string
	kind: string
	booted: boolean
	id: string
	name: string
}

/** Bundle identity read from a built or installed app. */
export type IosAppIdentity = {
	bundleId: string
	version: string
	build: string
}

/** `xcrun devicectl device info apps --json-output` payload, as far as it is read. */
export type DevicectlAppsPayload = {
	result?: {
		apps?: Array<{
			bundleIdentifier: string
			version: string
			bundleVersion: string
			url?: string
		}>
	}
}

/** Evidence written after a local current-tree install. */
export type IosLocalManifest = {
	kind: 'local-current-tree'
	platform: 'ios'
	device: { id: string, name: string }
	sourceRevision: string
	sourceDirty: boolean
	webDistSha256: string
	appBundleSha256: string
	appPath: string
	built: IosAppIdentity
	installed: IosAppIdentity & { url: string | undefined }
	completedAt: string
	manifestPath: string
}

/** xcodebuild arguments for the existing app scheme on one physical device. */
export declare const iosAppBuildArgs: (options: { deviceId: string, derivedDataPath: string }) => string[]

/** The one booted physical iOS device, or the one matching `requestedDevice` by id or name. */
export declare const selectPhysicalIosDevice: (
	devices: AgentDevice[],
	requestedDevice?: string | null,
) => AgentDevice

/** SHA-256 over the relative paths and bytes of every file below `directory`. */
export declare const directorySha256: (directory: string) => string

/** Confirm that the installed app has the built bundle id, version and build. */
export declare const installedAppEvidence: (
	payload: DevicectlAppsPayload,
	expected: IosAppIdentity,
) => IosAppIdentity & { url: string | undefined }

/** Build, install and verify the current tree on one physical iOS device. */
export declare const installIosLocal: (options?: {
	device?: AgentDevice
	requestedDevice?: string | null
	derivedDataPath?: string
	sync?: boolean
}) => IosLocalManifest
