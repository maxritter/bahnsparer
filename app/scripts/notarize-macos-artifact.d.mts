/** Exit code and captured output of one `xcrun notarytool` run. */
export type NotarytoolResult = {
	exitCode: number
	stdout: string
	stderr: string
}

/** Runs `xcrun notarytool <args>`; injectable so tests need no Apple account. */
export type NotarytoolRunner = (args: string[]) => Promise<NotarytoolResult>

/** A notary submission and its last known status. */
export type NotarySubmission = {
	id: string
	status: string
}

/** Submit one DMG and resume that submission through bounded status retries. */
export declare const notarizeMacosArtifact: (options: {
	artifact: string
	statePath: string
	keyPath: string
	keyId: string
	issuerId: string
	maxAttempts?: number
	pollIntervalMs?: number
	submitOnly?: boolean
	requireRecoveryState?: boolean
	runNotarytool?: NotarytoolRunner
	sleep?: (delay: number) => Promise<unknown>
	log?: (message: string) => void
}) => Promise<NotarySubmission>
