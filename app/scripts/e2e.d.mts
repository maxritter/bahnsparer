/** The parsed runner options; `parseArgs` fills every field. */
export type E2eArgs = {
	platform: string
	target: string
	set: string
	device: string | null
	appId: string
	appFile: string | null
	out: string
	allowClearState: boolean
	analyze: boolean
	list: boolean
}

/** One runnable top-level Maestro Flow. */
export type E2eFlow = {
	name: string
	path: string
	tags: string[]
	destructive: boolean
}

/** One reusable subflow and its text. */
export type E2eReusableFlow = {
	name: string
	text: string
}

/** Stable report and artifact paths for one Flow. */
export type E2eFlowArtifacts = {
	root: string
	junit: string
	artifacts: string
	debug: string
}

/** Parse runner arguments without touching devices or the filesystem. */
export declare const parseArgs: (argv: readonly string[], cwd?: string) => E2eArgs

/** Throws unless the platform/target pair is one supported lane. */
export declare const validatePlatformTarget: (platform: string, target: string) => void

/** Return true only for a runnable top-level Flow, never Maestro config files. */
export declare const isRunnableFlowFile: (name: string) => boolean

/** Read tags and destructive commands from one Flow's text. */
export declare const parseFlow: (name: string, path: string, text: string) => E2eFlow

/** Detect state-wiping commands even when they appear in a reusable subflow. */
export declare const hasDestructiveCommand: (text: string) => boolean

/** Names of reusable subflows that clear state. */
export declare const destructiveReusableFlows: (flows: readonly E2eReusableFlow[]) => string[]

/** Read all runnable root Flows. */
export declare const readFlows: (flowDir?: string) => E2eFlow[]

/** Select the requested offline/network test layer without reordering Flows. */
export declare const selectFlows: <F extends { tags: readonly string[] }>(flows: F[], set: string) => F[]

/** Explain a destructive non-disposable refusal, or return null when safe. */
export declare const destructiveRunViolation: (run: {
	platform: string
	target: string
	allowClearState: boolean
	flows: readonly { name: string, destructive: boolean }[]
}) => string | null

/** Stable artifact paths for one independently reported Flow. */
export declare const flowArtifactPaths: (outputRoot: string, flowName: string) => E2eFlowArtifacts

/** Build one serial Maestro invocation with deterministic reports and artifacts. */
export declare const buildMaestroArgs: (run: {
	platform: string
	device: string
	appId: string
	flowPath: string
	artifacts: Pick<E2eFlowArtifacts, 'junit' | 'artifacts' | 'debug'>
	analyze?: boolean
}) => string[]

/** Runs the selected flows for the given command line. */
export declare const main: (argv?: readonly string[]) => void
