import { createHash } from 'node:crypto'
import { mkdtemp, mkdir, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createDbApi } from '../src/lib/db-api.js'
import type { OperatorProvider } from '../src/lib/operators.js'
import { defaultFareOptions } from '../src/lib/types.js'
import {
	assertOperatorDiscoveryArtifact, summarizeOperatorDiscovery,
	type OperatorDiscoveryArtifact, type OperatorDiscoveryObservation,
} from './operator-discovery-benchmark-lib.js'
import {
	argument, cleanError, createStationHydrator, curlTransport, writeAtomic,
} from './operator-checkout-smoke-live.js'
import {
	samplesFor, validConfig, validRouteTargets,
	type DiscoveryConfig, type DiscoveryProviderConfig, type DiscoverySample,
} from './operator-discovery-benchmark-collect-config.js'
import {
	measuredTransport, observeSample, operatorFor, type RequestMetrics, type SampleContext,
} from './operator-discovery-benchmark-collect-provider.js'

const scriptDirectory = dirname(fileURLToPath(import.meta.url))
const appRoot = resolve(scriptDirectory, '..')
const repoRoot = resolve(appRoot, '..')
const configPath = resolve(repoRoot, 'benchmarks/provider-discovery/config.json')

const providerId = argument('--provider') ?? ''
const outputArgument = argument('--output')
const targetArgument = argument('--target')
const trace = process.argv.includes('--trace')

const defaultOutput = (): string => {
	const stamp = new Date().toISOString().replaceAll(/[:.]/g, '-')
	return resolve(repoRoot, `benchmarks/provider-discovery/runs/${stamp}/${providerId}.json`)
}

const loadArtifact = async (path: string): Promise<OperatorDiscoveryArtifact | null> => {
	let source: string
	try {
		source = await readFile(path, 'utf8')
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
			return null
		}
		throw error
	}
	const parsed = JSON.parse(source) as unknown
	assertOperatorDiscoveryArtifact(parsed)
	return parsed
}

const resolveTarget = (provider: DiscoveryProviderConfig): number => {
	const target = targetArgument === null ? provider.target : Number(targetArgument)
	if (!Number.isSafeInteger(target) || target < 1 || target > provider.target) {
		throw new Error(`Invalid target ${targetArgument ?? ''}`)
	}
	return target
}

/** The configuration, this run's provider entry and the sample target, all validated. */
const loadRunConfig = async () => {
	const configText = await readFile(configPath, 'utf8')
	const config = JSON.parse(configText) as DiscoveryConfig
	if (!validConfig(config) || !providerId) {
		throw new Error('Invalid operator discovery benchmark configuration')
	}
	const providerConfig = config.providers.find(provider => provider.id === providerId)
	if (!providerConfig) {
		throw new Error(`No discovery benchmark configuration for ${providerId}`)
	}
	const target = resolveTarget(providerConfig)
	if (!validRouteTargets(providerConfig)) {
		throw new Error(`Invalid route targets for ${providerId}`)
	}
	return { config, providerConfig, target, configSha256: createHash('sha256').update(configText).digest('hex') }
}

const matchesRun = (artifact: OperatorDiscoveryArtifact, target: number, configSha256: string): boolean =>
	artifact.providerId === providerId && artifact.target === target && artifact.configSha256 === configSha256

const resumedMetrics = (resumed: OperatorDiscoveryArtifact | null): RequestMetrics => ({
	totalTransport: resumed?.requestCounts.totalTransport ?? 0,
	browserSessions: resumed?.requestCounts.browserSessions ?? 0,
	handoffPreparations: resumed?.requestCounts.handoffPreparations ?? 0,
	cartOrderPaymentCalls: resumed?.safety.cartOrderPaymentCalls ?? 0,
	byHostAndMethod: { ...resumed?.requestCounts.byHostAndMethod },
})

const progressLine = (count: number, target: number, sample: DiscoverySample, observation: OperatorDiscoveryObservation): string => {
	const trips = observation.trips.length > 0 ? ` (${observation.trips.length} trips)` : ''
	return `[${count}/${target}] ${sample.isoDay} ${sample.corridor}: ${observation.result}${trips}\n`
}

interface ArtifactInput {
	completed: boolean
	provider: OperatorProvider
	providerConfig: DiscoveryProviderConfig
	target: number
	configSha256: string
	metrics: RequestMetrics
	observations: OperatorDiscoveryObservation[]
}

const discoveryArtifact = (input: ArtifactInput): OperatorDiscoveryArtifact => {
	const { metrics, provider } = input
	return {
		schemaVersion: 1,
		benchmark: 'independent-provider-discovery',
		collectedAt: new Date().toISOString(),
		completed: input.completed,
		providerId,
		providerName: provider.name,
		providerRole: provider.role ?? 'operator',
		target: input.target,
		configPath: 'benchmarks/provider-discovery/config.json',
		configSha256: input.configSha256,
		coverageLimitation: input.providerConfig.coverageLimitation,
		safety: {
			readOnly: true,
			cartOrderPaymentCalls: metrics.cartOrderPaymentCalls,
			bookingPagesOpened: 0,
		},
		requestCounts: {
			totalTransport: metrics.totalTransport,
			browserSessions: metrics.browserSessions,
			handoffPreparations: metrics.handoffPreparations,
			byHostAndMethod: Object.fromEntries(
				Object.entries(metrics.byHostAndMethod).sort(([left], [right]) => left.localeCompare(right)),
			),
		},
		summary: summarizeOperatorDiscovery(input.observations),
		observations: input.observations,
	}
}

/** The run to continue, or null when the output already holds a complete one. */
const prepareRun = async () => {
	const run = await loadRunConfig()
	const outputPath = outputArgument ? resolve(process.cwd(), outputArgument) : defaultOutput()
	await mkdir(dirname(outputPath), { recursive: true })
	const resumed = await loadArtifact(outputPath)
	if (resumed && !matchesRun(resumed, run.target, run.configSha256)) {
		throw new Error(`Existing artifact does not match this run: ${outputPath}`)
	}
	if (resumed?.completed) {
		process.stdout.write(`Already complete: ${outputPath}\n`)
		return null
	}
	return { ...run, outputPath, resumed }
}

/** Observes every sample not yet in `observations`, checkpointing after each one. */
const collectSamples = async (
	context: SampleContext,
	samples: readonly DiscoverySample[],
	observations: OperatorDiscoveryObservation[],
	target: number,
	writeCheckpoint: (completed: boolean) => Promise<void>,
): Promise<void> => {
	const completedIds = new Set(observations.map(row => row.id))
	for (const sample of samples) {
		const id = `${providerId}:${sample.corridor}:${sample.isoDay}`
		if (completedIds.has(id)) {
			continue
		}
		const observation = await observeSample(context, sample, id)
		observations.push(observation)
		completedIds.add(id)
		await writeCheckpoint(observations.length === target)
		process.stdout.write(progressLine(observations.length, target, sample, observation))
	}
}

const main = async (): Promise<void> => {
	const run = await prepareRun()
	if (!run) {
		return
	}
	const { config, providerConfig, target, configSha256, outputPath, resumed } = run
	const observations = resumed ? [...resumed.observations] : []
	const metrics = resumedMetrics(resumed)
	const temporary = await mkdtemp(join(tmpdir(), 'bahnsparer-operator-discovery-'))
	try {
		const direct = curlTransport(join(temporary, 'cookies.txt'), ['api-gateway.intercity.pl'])
		const transport = measuredTransport(direct, metrics, trace)
		const provider = await operatorFor(providerId, transport, metrics)
		if (provider.name !== providerConfig.name || provider.role !== providerConfig.role) {
			throw new Error(`Provider catalogue mismatch for ${providerId}`)
		}
		const options = defaultFareOptions()
		options.travellers = [{ type: 'ERWACHSENER', age: 30, bahncard: null }]
		const context: SampleContext = {
			providerId,
			provider,
			metrics,
			options,
			hydrateStation: createStationHydrator(createDbApi({ transport: direct, retries: 0 })),
		}
		const writeCheckpoint = async (completed: boolean): Promise<void> => {
			const artifact = discoveryArtifact({
				completed, provider, providerConfig, target, configSha256, metrics, observations,
			})
			assertOperatorDiscoveryArtifact(artifact)
			await writeAtomic(outputPath, `${JSON.stringify(artifact, null, 2)}\n`)
		}
		await collectSamples(context, samplesFor(config, providerConfig, target), observations, target, writeCheckpoint)
		await writeCheckpoint(true)
		process.stdout.write(`Wrote ${outputPath}\n`)
	} finally {
		await rm(temporary, { recursive: true, force: true })
	}
}

void main().catch(error => {
	process.stderr.write(`${cleanError(error)}\n`)
	process.exitCode = 1
})
