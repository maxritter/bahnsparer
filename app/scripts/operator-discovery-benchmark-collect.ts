import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdtemp, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createDbApi } from '../src/lib/db-api.js'
import { createEuropeanSleeperOperator } from '../src/lib/operator-european-sleeper.js'
import { createMavOperator } from '../src/lib/operator-mav.js'
import { createSnalltagetOperator } from '../src/lib/operator-snalltaget.js'
import type { OperatorProvider, OperatorTrip } from '../src/lib/operators.js'
import { parseAutomatedSellerCheckoutLink } from '../src/lib/seller-checkout-link.js'
import {
	createEuropeanSleeperAutomatedBookingResolver, createEuropeanSleeperCheckoutHandoffStore,
} from '../src/lib/seller-european-sleeper-checkout.js'
import { createEcbRateProvider } from '../src/lib/seller-fx.js'
import {
	createMavAutomatedBookingResolver, createMavCheckoutHandoffStore,
} from '../src/lib/seller-mav-checkout.js'
import {
	createSnalltagetAutomatedBookingResolver, createSnalltagetCheckoutHandoffStore,
} from '../src/lib/seller-snalltaget-checkout.js'
import { createRequestPool } from '../src/lib/throttle.js'
import { defaultFareOptions, type Station, type Transport } from '../src/lib/types.js'
import {
	assertOperatorDiscoveryArtifact, summarizeOperatorDiscovery,
	type OperatorDiscoveryArtifact, type OperatorDiscoveryObservation,
	type OperatorDiscoveryTripEvidence,
} from './operator-discovery-benchmark-lib.js'

interface DiscoveryRouteConfig {
	origin: Station
	destination: Station
	target: number
	days?: string[]
}

interface DiscoveryProviderConfig {
	id: string
	name: string
	role: 'operator' | 'journey-seller'
	target: number
	weekdays: number[]
	coverageLimitation: string
	routes: DiscoveryRouteConfig[]
}

interface DiscoveryConfig {
	version: number
	timezone: string
	minimumHorizonDays: number
	maximumHorizonDays: number
	providers: DiscoveryProviderConfig[]
}

interface DiscoverySample {
	route: DiscoveryRouteConfig
	isoDay: string
	corridor: string
}

interface RequestMetrics {
	totalTransport: number
	browserSessions: number
	handoffPreparations: number
	cartOrderPaymentCalls: number
	byHostAndMethod: Record<string, number>
}

const scriptDirectory = dirname(fileURLToPath(import.meta.url))
const appRoot = resolve(scriptDirectory, '..')
const repoRoot = resolve(appRoot, '..')
const configPath = resolve(repoRoot, 'benchmarks/provider-discovery/config.json')

const argument = (name: string): string | null => {
	const index = process.argv.indexOf(name)
	return index >= 0 ? process.argv[index + 1] ?? null : null
}

const providerId = argument('--provider') ?? ''
const outputArgument = argument('--output')
const targetArgument = argument('--target')
const trace = process.argv.includes('--trace')

const cleanError = (error: unknown): string =>
	(error instanceof Error ? error.message : String(error)).replace(/[\r\n\t]+/g, ' ').slice(0, 240)

const curlOnce = (cookieFile: string, request: Parameters<Transport>[0]): Promise<{
	status: number
	body: string
}> => new Promise((resolveRequest, reject) => {
	const args = [
		'-sS', '--compressed', '--max-time', '60', '-b', cookieFile, '-c', cookieFile,
		'-D', '-', '-w', '\n__STATUS__%{http_code}', '-X', request.method,
	]
	if (new URL(request.url).hostname === 'api-gateway.intercity.pl') args.unshift('--http1.1')
	for (const [name, value] of Object.entries(request.headers)) args.push('-H', `${name}: ${value}`)
	if (request.body !== null && request.method !== 'GET' && request.method !== 'HEAD') {
		args.push('--data-binary', '@-')
	}
	args.push(request.url)
	const child = execFile('curl', args, { maxBuffer: 64 * 1024 * 1024 }, (error, stdout) => {
		if (error) { reject(error); return }
		const statusIndex = stdout.lastIndexOf('\n__STATUS__')
		if (statusIndex < 0) { reject(new Error('curl response has no status marker')); return }
		const payload = stdout.slice(0, statusIndex)
		let bodyIndex = 0
		while (payload.slice(bodyIndex).startsWith('HTTP/')) {
			const unixEnd = payload.indexOf('\n\n', bodyIndex)
			const windowsEnd = payload.indexOf('\r\n\r\n', bodyIndex)
			const headerEnd = windowsEnd >= 0 && (unixEnd < 0 || windowsEnd < unixEnd)
				? windowsEnd + 4 : unixEnd >= 0 ? unixEnd + 2 : -1
			if (headerEnd < 0) break
			bodyIndex = headerEnd
		}
		resolveRequest({ status: Number(stdout.slice(statusIndex + 11)), body: payload.slice(bodyIndex) })
	})
	if (request.body !== null && request.method !== 'GET' && request.method !== 'HEAD') {
		child.stdin?.end(request.body)
	}
})

const curlTransport = (cookieFile: string): Transport => async request => {
	for (let attempt = 0; ; attempt += 1) {
		try {
			return await curlOnce(cookieFile, request)
		} catch (error) {
			if (attempt >= 2) throw error
			await new Promise(resolveDelay => setTimeout(resolveDelay, 500 * (2 ** attempt)))
		}
	}
}

const purchaseSidePath = (url: URL): boolean =>
	/(?:^|\/)(?:cart|order|payment|purchase|preorder)(?:\/|$)/i.test(url.pathname)

const measuredTransport = (
	base: Transport,
	metrics: RequestMetrics,
): Transport => async request => {
	const url = new URL(request.url)
	if (purchaseSidePath(url)) {
		metrics.cartOrderPaymentCalls += 1
		throw new Error(`Purchase-side benchmark request blocked: ${url.hostname}${url.pathname}`)
	}
	metrics.totalTransport += 1
	const key = `${request.method} ${url.hostname}`
	metrics.byHostAndMethod[key] = (metrics.byHostAndMethod[key] ?? 0) + 1
	if (trace) process.stdout.write(`[request] ${key} ${url.pathname}\n`)
	return base(request)
}

const berlinDay = (): string => new Intl.DateTimeFormat('en-CA', {
	timeZone: 'Europe/Berlin', year: 'numeric', month: '2-digit', day: '2-digit',
}).format(new Date())

const addDays = (day: string, offset: number): string =>
	new Date(Date.parse(`${day}T12:00:00Z`) + offset * 86_400_000).toISOString().slice(0, 10)

const sampleDays = (
	minimumHorizonDays: number,
	maximumHorizonDays: number,
	weekdays: readonly number[],
): string[] => {
	const today = berlinDay()
	const result: string[] = []
	for (let offset = minimumHorizonDays; offset <= maximumHorizonDays; offset += 1) {
		const day = addDays(today, offset)
		if (weekdays.includes(new Date(`${day}T12:00:00Z`).getUTCDay())) result.push(day)
	}
	return result
}

const samplesFor = (
	config: DiscoveryConfig,
	provider: DiscoveryProviderConfig,
	target: number,
): DiscoverySample[] => {
	const days = sampleDays(config.minimumHorizonDays, config.maximumHorizonDays, provider.weekdays)
	const samples: DiscoverySample[] = []
	for (const route of provider.routes) {
		const routeDays = route.days ?? days.slice(0, route.target)
		if (routeDays.length !== route.target || new Set(routeDays).size !== routeDays.length ||
			routeDays.some(day => !/^\d{4}-\d{2}-\d{2}$/.test(day) ||
				new Date(`${day}T12:00:00Z`).toISOString().slice(0, 10) !== day)) {
			throw new Error(`Invalid explicit sample days for ${provider.id}`)
		}
		for (const isoDay of routeDays) {
			samples.push({
				route,
				isoDay,
				corridor: `${route.origin.name} - ${route.destination.name}`,
			})
		}
	}
	if (samples.length < target) throw new Error(`Not enough configured samples for ${provider.id}`)
	return samples.slice(0, target)
}

const operatorFor = async (
	id: string,
	transport: Transport,
	metrics: RequestMetrics,
): Promise<OperatorProvider> => {
	const rates = createEcbRateProvider({ transport })
	if (id === 'european-sleeper') {
		const base = createEuropeanSleeperAutomatedBookingResolver(
			createEuropeanSleeperCheckoutHandoffStore(),
		)
		return createEuropeanSleeperOperator({
			transport,
			resolveExactBooking: async context => {
				metrics.handoffPreparations += 1
				return base(context)
			},
		})
	}
	if (id === 'snalltaget') {
		const base = createSnalltagetAutomatedBookingResolver(createSnalltagetCheckoutHandoffStore())
		return createSnalltagetOperator({
			transport,
			rates,
			resolveExactBooking: async context => {
				metrics.handoffPreparations += 1
				return base(context)
			},
		})
	}
	if (id === 'mav') {
		const base = createMavAutomatedBookingResolver(createMavCheckoutHandoffStore())
		return createMavOperator({
			transport,
			resolveExactBooking: async context => {
				metrics.handoffPreparations += 1
				return base(context)
			},
		})
	}
	throw new Error(`Discovery benchmark not implemented for ${id}`)
}

const safeTrip = (provider: OperatorProvider, trip: OperatorTrip): OperatorDiscoveryTripEvidence => {
	const booking = trip.booking
	const state = booking ? parseAutomatedSellerCheckoutLink(booking.href) : null
	const exactFareHandoff = booking?.precision === 'fare' && state?.providerId === provider.id
	const original = trip.originalPrice ?? null
	const approximation = trip.priceApproximation ?? null
	return {
		id: trip.id,
		operator: trip.operator,
		departure: trip.departure,
		arrival: trip.arrival,
		durationMs: trip.durationMs,
		changes: trip.changes,
		fareName: trip.className ?? null,
		price: original && approximation ? {
			eur: trip.price,
			kind: 'ecb-approximation',
			original: { ...original },
			ecb: { ...approximation },
		} : {
			eur: trip.price,
			kind: 'exact-eur',
			original: null,
			ecb: null,
		},
		exactFareHandoff,
	}
}

const defaultOutput = (): string => {
	const stamp = new Date().toISOString().replace(/[:.]/g, '-')
	return resolve(repoRoot, `benchmarks/provider-discovery/runs/${stamp}/${providerId}.json`)
}

const loadArtifact = async (path: string): Promise<OperatorDiscoveryArtifact | null> => {
	let source: string
	try {
		source = await readFile(path, 'utf8')
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
		throw error
	}
	const parsed = JSON.parse(source) as unknown
	assertOperatorDiscoveryArtifact(parsed)
	return parsed
}

const main = async (): Promise<void> => {
	const configText = await readFile(configPath, 'utf8')
	const config = JSON.parse(configText) as DiscoveryConfig
	if (config.version !== 1 || config.timezone !== 'Europe/Berlin' || !providerId ||
		!Number.isSafeInteger(config.minimumHorizonDays) || config.minimumHorizonDays < 1 ||
		!Number.isSafeInteger(config.maximumHorizonDays) || config.maximumHorizonDays < 1 ||
		config.minimumHorizonDays > config.maximumHorizonDays ||
		!Array.isArray(config.providers)) {
		throw new Error('Invalid operator discovery benchmark configuration')
	}
	const providerConfig = config.providers.find(provider => provider.id === providerId)
	if (!providerConfig) throw new Error(`No discovery benchmark configuration for ${providerId}`)
	const target = targetArgument === null ? providerConfig.target : Number(targetArgument)
	if (!Number.isSafeInteger(target) || target < 1 || target > providerConfig.target) {
		throw new Error(`Invalid target ${targetArgument ?? ''}`)
	}
	if (providerConfig.routes.reduce((sum, route) => sum + route.target, 0) !== providerConfig.target ||
		providerConfig.weekdays.some(day => !Number.isSafeInteger(day) || day < 0 || day > 6)) {
		throw new Error(`Invalid route targets for ${providerId}`)
	}
	const outputPath = outputArgument ? resolve(process.cwd(), outputArgument) : defaultOutput()
	await mkdir(dirname(outputPath), { recursive: true })
	const configSha256 = createHash('sha256').update(configText).digest('hex')
	const resumed = await loadArtifact(outputPath)
	if (resumed && (resumed.providerId !== providerId || resumed.target !== target ||
		resumed.configSha256 !== configSha256)) {
		throw new Error(`Existing artifact does not match this run: ${outputPath}`)
	}
	if (resumed?.completed) {
		process.stdout.write(`Already complete: ${outputPath}\n`)
		return
	}
	const observations = resumed ? [...resumed.observations] : []
	const metrics: RequestMetrics = {
		totalTransport: resumed?.requestCounts.totalTransport ?? 0,
		browserSessions: resumed?.requestCounts.browserSessions ?? 0,
		handoffPreparations: resumed?.requestCounts.handoffPreparations ?? 0,
		cartOrderPaymentCalls: resumed?.safety.cartOrderPaymentCalls ?? 0,
		byHostAndMethod: { ...(resumed?.requestCounts.byHostAndMethod ?? {}) },
	}
	const temporary = await mkdtemp(join(tmpdir(), 'bahnsparer-operator-discovery-'))
	try {
		const direct = curlTransport(join(temporary, 'cookies.txt'))
		const transport = measuredTransport(direct, metrics)
		const provider = await operatorFor(providerId, transport, metrics)
		if (provider.name !== providerConfig.name || provider.role !== providerConfig.role) {
			throw new Error(`Provider catalogue mismatch for ${providerId}`)
		}
		const db = createDbApi({ transport: direct, retries: 0 })
		const dbPool = createRequestPool({ concurrency: 1, spacingMs: 500, retries: 2 })
		const hydratedStations = new Map<string, Station>()
		const hydrateStation = async (configured: Station): Promise<Station> => {
			const extId = configured.extId || configured.id
			const cached = hydratedStations.get(extId)
			if (cached) return cached
			const matches = await dbPool.run(() => db.locations(configured.name, { limit: 12 }))
			const exact = matches.filter(candidate => candidate.extId === extId)
			if (exact.length !== 1) throw new Error(`DB station identity is ambiguous: ${configured.name}`)
			hydratedStations.set(extId, exact[0]!)
			return exact[0]!
		}
		const options = defaultFareOptions()
		options.travellers = [{ type: 'ERWACHSENER', age: 30, bahncard: null }]
		const samples = samplesFor(config, providerConfig, target)
		const completedIds = new Set(observations.map(row => row.id))
		const writeCheckpoint = async (completed: boolean): Promise<void> => {
			const artifact: OperatorDiscoveryArtifact = {
				schemaVersion: 1,
				benchmark: 'independent-provider-discovery',
				collectedAt: new Date().toISOString(),
				completed,
				providerId,
				providerName: provider.name,
				providerRole: provider.role ?? 'operator',
				target,
				configPath: 'benchmarks/provider-discovery/config.json',
				configSha256,
				coverageLimitation: providerConfig.coverageLimitation,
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
				summary: summarizeOperatorDiscovery(observations),
				observations,
			}
			assertOperatorDiscoveryArtifact(artifact)
			const temporaryOutput = `${outputPath}.tmp`
			await writeFile(temporaryOutput, `${JSON.stringify(artifact, null, 2)}\n`, 'utf8')
			await rename(temporaryOutput, outputPath)
		}
		for (const sample of samples) {
			const id = `${providerId}:${sample.corridor}:${sample.isoDay}`
			if (completedIds.has(id)) continue
			const beforeTransport = metrics.totalTransport
			const beforeBrowser = metrics.browserSessions
			const beforeHandoffs = metrics.handoffPreparations
			let observation: OperatorDiscoveryObservation
			const [origin, destination] = await Promise.all([
				hydrateStation(sample.route.origin), hydrateStation(sample.route.destination),
			])
			const route = provider.serves(origin, destination)
			if (!route) {
				observation = {
					id, providerId, corridor: sample.corridor, isoDay: sample.isoDay,
					result: 'error', transportRequestCount: 0, browserSessionCount: 0,
					handoffPreparationCount: 0, error: 'Measured route was not served by runtime adapter', trips: [],
				}
			} else {
				try {
					const trips: OperatorTrip[] = await provider.day(route, sample.isoDay, options)
					const evidence = trips.map(trip => safeTrip(provider, trip))
					observation = {
						id, providerId, corridor: sample.corridor, isoDay: sample.isoDay,
						result: evidence.length > 0 ? 'discovered' : 'unavailable',
						transportRequestCount: metrics.totalTransport - beforeTransport,
						browserSessionCount: metrics.browserSessions - beforeBrowser,
						handoffPreparationCount: metrics.handoffPreparations - beforeHandoffs,
						error: null,
						trips: evidence,
					}
				} catch (error) {
					observation = {
						id, providerId, corridor: sample.corridor, isoDay: sample.isoDay,
						result: 'error',
						transportRequestCount: metrics.totalTransport - beforeTransport,
						browserSessionCount: metrics.browserSessions - beforeBrowser,
						handoffPreparationCount: metrics.handoffPreparations - beforeHandoffs,
						error: cleanError(error),
						trips: [],
					}
				}
			}
			observations.push(observation)
			completedIds.add(id)
			await writeCheckpoint(observations.length === target)
			process.stdout.write(
				`[${observations.length}/${target}] ${sample.isoDay} ${sample.corridor}: ${observation.result}` +
				`${observation.trips.length > 0 ? ` (${observation.trips.length} trips)` : ''}\n`,
			)
		}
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
