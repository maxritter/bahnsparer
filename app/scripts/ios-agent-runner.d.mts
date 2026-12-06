/** Signing and output settings for the agent-device XCTest host build. */
export type RunnerBuildSettings = {
	project: string
	derivedDataPath: string
	teamId: string
	bundleId: string
	profile: string
	signingIdentity: string
}

/** Replaceable lookups, so tests can describe an install without touching the machine. */
export type AgentDeviceLookup = {
	/** Path of the `agent-device` binary on PATH; may throw when it is missing. */
	which?: () => string
	/** Output of `npm root -g`; may throw when npm is missing. */
	npmRoot?: () => string
	realpath?: (target: string) => string
}

export type AgentRunnerProjectLookup = AgentDeviceLookup & {
	exists?: (path: string) => boolean
}

/** The `xcodebuild build-for-testing` arguments with manual signing. */
export declare const runnerBuildArgs: (settings: RunnerBuildSettings) => string[]

/** The canonical runner `.xctestrun` under `directory`, ignoring per-session descriptors, or null. */
export declare const findXctestrun: (directory: string) => string | null

/** `AGENT_DEVICE_IOS_RUNNER_CACHE`, or the durable Bahnsparer cache directory. */
export declare const defaultIosRunnerCache: () => string

/** Every `agent-device` install root: the copy on PATH first, then the npm global root. */
export declare const agentDeviceRoots: (lookup?: AgentDeviceLookup) => string[]

/** The runner Xcode project; throws a message naming every path it tried. */
export declare const findAgentRunnerProject: (options?: AgentRunnerProjectLookup) => string

/** Builds the runner and returns its `.xctestrun` path. */
export declare const buildIosAgentRunner: (settings?: Partial<Omit<RunnerBuildSettings, 'project'>>) => string
