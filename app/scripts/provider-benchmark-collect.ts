import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createDbApi } from '../src/lib/db-api.js'
import { createEcbCurrencyConverter } from '../src/lib/reservation-providers.js'
import { RateLimitError, type RequestPool } from '../src/lib/throttle.js'
import type { Transport } from '../src/lib/types.js'
import { createCurlTransport } from './provider-benchmark-collect-curl.js'
import { reservationProvider } from './provider-benchmark-collect-providers.js'
import {
	SeatCollector, type CollectedObservation, type SeatBenchmarkConfig, type SeatCohort,
} from './provider-benchmark-collect-seat.js'
import {
	CONFIG_RELATIVE_PATH, argument, createDbPool, createProviderPool, createStationResolver, prepareRun,
	resolveTarget, runStamp, sha256Hex, singleAdultFareOptions, writeCheckpoint, type CheckpointIdentity,
} from './provider-benchmark-collect-shared.js'
import {
	createElectronOebbTransport, type ElectronTransportBridge,
} from './provider-benchmark-electron-client.js'

const scriptDirectory = dirname(fileURLToPath(import.meta.url))
const appRoot = resolve(scriptDirectory, '..')
const repoRoot = resolve(appRoot, '..')
const configPath = resolve(repoRoot, CONFIG_RELATIVE_PATH)

const providerId = argument('--provider') ?? 'cd-reservation'
const outputArgument = argument('--output')
const targetArgument = argument('--target')
const usesElectron = providerId === 'oebb-reservation'

const defaultOutput = (): string =>
	resolve(repoRoot, `benchmarks/provider-savings/runs/${runStamp()}/${providerId}.json`)

const validConfig = (config: SeatBenchmarkConfig): boolean =>
	config.version === 1 &&
	config.timezone === 'Europe/Berlin' &&
	Number.isInteger(config.maximumHorizonDays) &&
	config.maximumHorizonDays >= 1

const assertConfig = (config: SeatBenchmarkConfig): void => {
	if (!validConfig(config) || !Array.isArray(config.weekdays) || !Array.isArray(config.timeBands)) {
		throw new Error('Invalid provider benchmark config')
	}
}

/** OeBB answers only to Electron's Chromium session; a 429 feeds the pool's backoff. */
const electronProviderTransport = (bridge: ElectronTransportBridge, pool: RequestPool): Transport =>
	request => pool.run(async () => {
		const response = await bridge.transport(request)
		if (response.status === 429) {
			throw new RateLimitError(response.status)
		}
		return response
	})

interface SeatRun {
	config: SeatBenchmarkConfig
	cohort: SeatCohort
	identity: CheckpointIdentity
	outputPath: string
	resumed: CollectedObservation[]
}

const collect = async (
	{ config, cohort, identity, outputPath, resumed }: SeatRun,
	electronTransport: ElectronTransportBridge | null,
	temporary: string,
): Promise<void> => {
	const transport = createCurlTransport(join(temporary, 'cookies.txt'))
	const db = createDbApi({ transport, retries: 2 })
	const dbPool = createDbPool()
	const providerPool = createProviderPool(usesElectron ? 1250 : 500)
	const providerTransport = electronTransport
		? electronProviderTransport(electronTransport, providerPool)
		: transport
	const observations = [...resumed]
	const collector = new SeatCollector({
		identity,
		outputPath,
		config,
		cohort,
		db,
		dbPool,
		provider: reservationProvider(providerId, providerTransport, providerPool),
		converter: createEcbCurrencyConverter({ transport, pool: providerPool }),
		options: singleAdultFareOptions(),
		station: createStationResolver(db, dbPool),
		observations,
	})
	if (observations.length > 0) {
		process.stdout.write(`Resuming ${outputPath} at ${observations.length}/${identity.target}\n`)
	}
	await collector.collect()
	if (observations.length !== identity.target) {
		await writeCheckpoint(outputPath, identity, observations, false)
		throw new Error(`Seat benchmark ended at ${observations.length}/${identity.target}`)
	}
	await writeCheckpoint(outputPath, identity, observations, true)
	process.stdout.write(`Wrote ${outputPath}\n`)
}

const main = async (): Promise<void> => {
	const configText = await readFile(configPath, 'utf8')
	const config = JSON.parse(configText) as SeatBenchmarkConfig
	assertConfig(config)
	const cohort = config.seatCohorts.find(value => value.providerId === providerId)
	if (!cohort) {
		throw new Error(`Collector not implemented for provider ${providerId}`)
	}
	const identity = {
		providerId,
		target: resolveTarget(targetArgument, cohort.target),
		configSha256: sha256Hex(configText),
	}
	const run = await prepareRun<CollectedObservation>(outputArgument, defaultOutput, identity)
	if (run.completed && run.observations.length === identity.target) {
		process.stdout.write(`Already complete: ${run.outputPath}\n`)
		return
	}
	const temporary = await mkdtemp(join(tmpdir(), 'bahnsparer-provider-benchmark-'))
	let electronTransport: ElectronTransportBridge | null = null
	try {
		electronTransport = usesElectron ? createElectronOebbTransport(appRoot, scriptDirectory) : null
		await collect({
			config, cohort, identity, outputPath: run.outputPath, resumed: run.observations,
		}, electronTransport, temporary)
	} finally {
		await electronTransport?.close().catch(() => undefined)
		await rm(temporary, { recursive: true, force: true })
	}
}

await main()
