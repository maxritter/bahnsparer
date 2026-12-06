import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { benchmarkSummary, type ProviderBenchmarkObservation } from '../src/lib/provider-benchmark.js'

export interface CheckpointIdentity {
	providerId: string
	target: number
	configSha256: string
}

export const CONFIG_RELATIVE_PATH = 'benchmarks/provider-savings/config.json'
const FINAL_BOOTSTRAP_SAMPLES = 5000
const REFERENCE_RESULTS: ReadonlySet<unknown> = new Set(['priced', 'unavailable', 'error'])

const plainObject = (value: unknown): value is Record<string, unknown> =>
	typeof value === 'object' && value !== null && !Array.isArray(value)

const validStoredRow = (row: unknown, providerId: string): boolean => {
	if (!plainObject(row) || row.providerId !== providerId) {
		return false
	}
	return typeof row.id === 'string' && row.id.length > 0 && REFERENCE_RESULTS.has(row.referenceResult)
}

const matchesIdentity = (checkpoint: Record<string, unknown>, expected: CheckpointIdentity): boolean =>
	checkpoint.schemaVersion === 1 &&
	checkpoint.providerId === expected.providerId &&
	checkpoint.target === expected.target &&
	checkpoint.configSha256 === expected.configSha256

const matchesRows = (checkpoint: Record<string, unknown>, expected: CheckpointIdentity): boolean => {
	const rows = checkpoint.observations
	if (!Array.isArray(rows) || checkpoint.observationCount !== rows.length || rows.length > expected.target) {
		return false
	}
	if (!rows.every(row => validStoredRow(row, expected.providerId))) {
		return false
	}
	return new Set(rows.map(row => (row as { id: string }).id)).size === rows.length
}

const readOptionalFile = async (path: string): Promise<string | null> => {
	try {
		return await readFile(path, 'utf8')
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
			return null
		}
		throw error
	}
}

/** Resume a partial run only from a checkpoint written for the same provider, target and config. */
export const loadCheckpoint = async <T extends ProviderBenchmarkObservation>(
	path: string,
	expected: CheckpointIdentity,
): Promise<{ completed: boolean, observations: T[] }> => {
	const source = await readOptionalFile(path)
	if (source === null) {
		return { completed: false, observations: [] }
	}
	let value: unknown
	try {
		value = JSON.parse(source)
	} catch {
		throw new Error(`Invalid benchmark checkpoint: ${path}`)
	}
	if (!plainObject(value)) {
		throw new Error(`Invalid benchmark checkpoint: ${path}`)
	}
	if (!matchesIdentity(value, expected) || !matchesRows(value, expected)) {
		throw new Error(`Benchmark checkpoint does not match this run: ${path}`)
	}
	return { completed: value.completed as boolean, observations: value.observations as T[] }
}

/** Atomically write the checkpoint envelope; the final write adds bootstrap intervals. */
export const writeCheckpoint = async (
	outputPath: string,
	identity: CheckpointIdentity,
	observations: readonly ProviderBenchmarkObservation[],
	completed: boolean,
): Promise<void> => {
	const bootstrapSamples = completed ? FINAL_BOOTSTRAP_SAMPLES : 0
	const envelope = {
		schemaVersion: 1,
		collectedAt: new Date().toISOString(),
		completed,
		target: identity.target,
		providerId: identity.providerId,
		configPath: CONFIG_RELATIVE_PATH,
		configSha256: identity.configSha256,
		observationCount: observations.length,
		summary: benchmarkSummary(observations, { bootstrapSamples, termsMode: 'known-tradeoffs' }),
		strictSummary: benchmarkSummary(observations, { bootstrapSamples }),
		observations,
	}
	const temporaryOutput = `${outputPath}.tmp`
	await writeFile(temporaryOutput, `${JSON.stringify(envelope, null, 2)}\n`, 'utf8')
	await rename(temporaryOutput, outputPath)
}

/** Resolve the output path, create its directory and load any checkpoint to resume. */
export const prepareRun = async <T extends ProviderBenchmarkObservation>(
	outputArgument: string | null,
	defaultOutput: () => string,
	identity: CheckpointIdentity,
): Promise<{ outputPath: string, completed: boolean, observations: T[] }> => {
	const outputPath = outputArgument ? resolve(process.cwd(), outputArgument) : defaultOutput()
	await mkdir(dirname(outputPath), { recursive: true })
	const resumed = await loadCheckpoint<T>(outputPath, identity)
	return { outputPath, ...resumed }
}
