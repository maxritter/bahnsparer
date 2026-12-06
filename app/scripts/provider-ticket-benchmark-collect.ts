import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createDbApi } from '../src/lib/db-api.js'
import { createEcbRateProvider } from '../src/lib/seller-fx.js'
import { createCurlTransport } from './provider-benchmark-collect-curl.js'
import {
	CONFIG_RELATIVE_PATH, argument, createDbPool, createProviderPool, createStationResolver, prepareRun,
	resolveTarget, runStamp, sha256Hex, singleAdultFareOptions, writeCheckpoint, type CheckpointIdentity,
} from './provider-benchmark-collect-shared.js'
import {
	createElectronOebbTransport, type ElectronTransportBridge,
} from './provider-benchmark-electron-client.js'
import {
	createElectronCdBrowserBridge, type ElectronCdBrowserBridge,
} from './provider-benchmark-cd-client.js'
import {
	createAndroidCapacitorHttpTransport, type AndroidHttpTransportBridge,
} from './provider-benchmark-android-http-client.js'
import { providerFor } from './provider-ticket-benchmark-collect-providers.js'
import type { CollectedTicketObservation } from './provider-ticket-benchmark-collect-observation.js'
import {
	TicketCollector, type TicketBenchmarkConfig, type TicketCohort,
} from './provider-ticket-benchmark-collect-sample.js'
import { PKP_API_HOST, createTicketProviderTransport } from './provider-ticket-benchmark-collect-transport.js'

interface NativeClients {
	androidHttp: AndroidHttpTransportBridge | null
	electronTransport: ElectronTransportBridge | null
	cdBrowser: ElectronCdBrowserBridge | null
}

interface TicketRun {
	config: TicketBenchmarkConfig
	cohorts: TicketCohort[]
	identity: CheckpointIdentity
	outputPath: string
	resumed: CollectedTicketObservation[]
}

const scriptDirectory = dirname(fileURLToPath(import.meta.url))
const appRoot = resolve(scriptDirectory, '..')
const repoRoot = resolve(appRoot, '..')
const configPath = resolve(repoRoot, CONFIG_RELATIVE_PATH)

const providerId = argument('--provider') ?? ''
const outputArgument = argument('--output')
const targetArgument = argument('--target')
const androidProviderDevice = argument('--android-provider-device')
const hasAndroidProviderDevice = process.argv.includes('--android-provider-device')
const traceProvider = process.argv.includes('--trace-provider')

const defaultOutput = (): string =>
	resolve(repoRoot, `benchmarks/provider-savings/runs/${runStamp()}/${providerId}-tickets.json`)

const validConfig = (config: TicketBenchmarkConfig): boolean =>
	config.version === 1 &&
	config.timezone === 'Europe/Berlin' &&
	Array.isArray(config.ticketCohorts) &&
	Array.isArray(config.timeBands)

const assertArguments = (config: TicketBenchmarkConfig): void => {
	if (!validConfig(config) || !providerId) {
		throw new Error('Invalid ticket benchmark configuration')
	}
	if (hasAndroidProviderDevice && (!androidProviderDevice || providerId !== 'pkp')) {
		throw new Error('--android-provider-device requires an explicit serial and --provider pkp')
	}
}

const providerCohorts = (config: TicketBenchmarkConfig): TicketCohort[] => {
	const cohorts = [...config.ticketCohorts, ...(config.coverageCohorts ?? [])]
		.filter(cohort => cohort.providerId === providerId)
	if (cohorts.length === 0) {
		throw new Error(`No ticket cohort for provider ${providerId}`)
	}
	return cohorts
}

/** Start the native clients this provider needs; PKP prefers a connected Android device over Electron. */
const openNativeClients = async (clients: NativeClients): Promise<void> => {
	clients.androidHttp = providerId === 'pkp' && androidProviderDevice
		? await createAndroidCapacitorHttpTransport({
			serial: androidProviderDevice,
			trace: traceProvider,
		}) : null
	clients.electronTransport = providerId === 'pkp' && !clients.androidHttp
		? createElectronOebbTransport(appRoot, scriptDirectory, 'pkp') : null
	clients.cdBrowser = providerId === 'cd'
		? createElectronCdBrowserBridge(appRoot, scriptDirectory, { trace: traceProvider }) : null
}

const collect = async (
	{ config, cohorts, identity, outputPath, resumed }: TicketRun,
	clients: NativeClients,
	temporary: string,
): Promise<void> => {
	const transport = createCurlTransport(join(temporary, 'cookies.txt'), {
		http1Hosts: new Set([PKP_API_HOST]),
	})
	await openNativeClients(clients)
	const providerTransport = createTicketProviderTransport({
		providerId,
		pool: createProviderPool(providerId === 'oebb' ? 1250 : 500),
		fallback: transport,
		android: clients.androidHttp?.transport ?? null,
		electron: clients.electronTransport?.transport ?? null,
		trace: traceProvider,
	})
	const db = createDbApi({ transport, retries: 2 })
	const dbPool = createDbPool()
	const observations = [...resumed]
	const collector = new TicketCollector({
		providerId,
		identity,
		outputPath,
		config,
		cohorts,
		db,
		dbPool,
		provider: providerFor(providerId, providerTransport, {
			cdBrowser: clients.cdBrowser?.client ?? null,
			trace: traceProvider,
		}),
		rates: createEcbRateProvider({ transport }),
		options: singleAdultFareOptions(),
		station: createStationResolver(db, dbPool),
		observations,
	})
	if (observations.length > 0) {
		process.stdout.write(`Resuming at ${observations.length}/${identity.target}\n`)
	}
	await collector.collect()
	if (observations.length !== identity.target) {
		await writeCheckpoint(outputPath, identity, observations, false)
		throw new Error(`Ticket benchmark ended at ${observations.length}/${identity.target}`)
	}
	await writeCheckpoint(outputPath, identity, observations, true)
	process.stdout.write(`Wrote ${outputPath}\n`)
}

const main = async (): Promise<void> => {
	const configText = await readFile(configPath, 'utf8')
	const config = JSON.parse(configText) as TicketBenchmarkConfig
	assertArguments(config)
	const cohorts = providerCohorts(config)
	const configuredTarget = cohorts.reduce((sum, cohort) => sum + cohort.target, 0)
	const identity = {
		providerId,
		target: resolveTarget(targetArgument, configuredTarget),
		configSha256: sha256Hex(configText),
	}
	const run = await prepareRun<CollectedTicketObservation>(outputArgument, defaultOutput, identity)
	if (run.completed && run.observations.length === identity.target) {
		process.stdout.write(`Already complete: ${run.outputPath}\n`)
		return
	}
	const temporary = await mkdtemp(join(tmpdir(), 'bahnsparer-ticket-benchmark-'))
	const clients: NativeClients = { androidHttp: null, electronTransport: null, cdBrowser: null }
	try {
		await collect({
			config, cohorts, identity, outputPath: run.outputPath, resumed: run.observations,
		}, clients, temporary)
	} finally {
		await clients.androidHttp?.close().catch(() => undefined)
		await clients.cdBrowser?.close().catch(() => undefined)
		await clients.electronTransport?.close().catch(() => undefined)
		await rm(temporary, { recursive: true, force: true })
	}
}

await main()
