import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdtemp, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
	benchmarkSummary, type ProviderBenchmarkObservation,
} from '../src/lib/provider-benchmark.js'
import { createDbApi } from '../src/lib/db-api.js'
import { createDbSellerReference, dbReferenceFareOffer } from '../src/lib/seller-db-reference.js'
import { createEcbRateProvider } from '../src/lib/seller-fx.js'
import {
	isCompleteSellerFareQuote, sellerFareTermTradeoffs,
	sellerFareTermsAtLeastAsGood, sellerQuoteMatchesRequest,
	type SellerFareQuote, type SellerQuoteProvider, type SellerQuoteRequest,
} from '../src/lib/seller-quotes.js'
import { sellerQuoteRequestForConnection } from '../src/lib/seller-request.js'
import { createPkpSellerProvider } from '../src/lib/seller-pkp.js'
import {
	createPkpAutomatedBookingResolver, createPkpCheckoutHandoffStore,
} from '../src/lib/seller-pkp-checkout.js'
import { createMavSellerProvider } from '../src/lib/seller-mav.js'
import {
	createMavAutomatedBookingResolver, createMavCheckoutHandoffStore,
} from '../src/lib/seller-mav-checkout.js'
import { createEuropeanSleeperSellerProvider } from '../src/lib/seller-european-sleeper.js'
import {
	createEuropeanSleeperAutomatedBookingResolver, createEuropeanSleeperCheckoutHandoffStore,
} from '../src/lib/seller-european-sleeper-checkout.js'
import { createSnalltagetSellerProvider } from '../src/lib/seller-snalltaget.js'
import {
	createSnalltagetAutomatedBookingResolver, createSnalltagetCheckoutHandoffStore,
} from '../src/lib/seller-snalltaget-checkout.js'
import { createCdSellerProvider } from '../src/lib/seller-cd.js'
import {
	createCdAutomatedBookingResolver, createCdSellerCheckoutStore,
	createCdWebFareEvidenceResolver,
} from '../src/lib/seller-cd-checkout.js'
import type { SellerCheckoutBrowserClient } from '../src/lib/seller-checkout-runtime.js'
import {
	measuredSellerStationAliases, resolveMavRequestStation,
	resolvePkpRequestStation, resolvePkpReturnedStation,
	resolveEuropeanSleeperRequestStation, resolveSnalltagetRequestStation,
	resolveMeasuredCdRoute,
} from '../src/lib/seller-stations.js'
import { createRequestPool, RateLimitError } from '../src/lib/throttle.js'
import {
	defaultFareOptions, type Connection, type FareOptions, type Station, type Transport,
} from '../src/lib/types.js'
import {
	createElectronOebbTransport, type ElectronTransportBridge,
} from './provider-benchmark-electron-client.js'
import {
	createElectronCdBrowserBridge, type ElectronCdBrowserBridge,
} from './provider-benchmark-cd-client.js'
import {
	createAndroidCapacitorHttpTransport, type AndroidHttpTransportBridge,
} from './provider-benchmark-android-http-client.js'

interface TimeBand { id: string, from: string, to: string }
interface TicketCohort { providerId: string, from: string, to: string, target: number }
interface BenchmarkConfig {
	version: number
	timezone: string
	maximumHorizonDays: number
	weekdays: number[]
	timeBands: TimeBand[]
	ticketCohorts: TicketCohort[]
	coverageCohorts: TicketCohort[]
}

interface CollectedTicketObservation extends ProviderBenchmarkObservation {
	train: string
	timeBand: string
	dbError: string | null
	providerError: string | null
	fareName: string | null
	requestLegs: Array<{
		origin: { identifiers: readonly string[], displayName?: string } | null
		destination: { identifiers: readonly string[], displayName?: string } | null
		departure: string | null
		arrival: string | null
		trainCategory: string | null
		trainNumber: string | null
	}>
}

interface Checkpoint {
	schemaVersion: number
	completed: boolean
	target: number
	providerId: string
	configSha256: string
	observationCount: number
	observations: CollectedTicketObservation[]
}

const scriptDirectory = dirname(fileURLToPath(import.meta.url))
const appRoot = resolve(scriptDirectory, '..')
const repoRoot = resolve(appRoot, '..')
const configPath = resolve(repoRoot, 'benchmarks/provider-savings/config.json')

const argument = (name: string): string | null => {
	const index = process.argv.indexOf(name)
	return index >= 0 ? process.argv[index + 1] ?? null : null
}

const providerId = argument('--provider') ?? ''
const outputArgument = argument('--output')
const targetArgument = argument('--target')
const androidProviderDevice = argument('--android-provider-device')
const hasAndroidProviderDevice = process.argv.includes('--android-provider-device')
const traceProvider = process.argv.includes('--trace-provider')

const cleanError = (error: unknown): string =>
	(error instanceof Error ? error.message : String(error)).replace(/[\r\n\t]+/g, ' ').slice(0, 240)

const objectValue = (value: unknown): Record<string, unknown> | null =>
	typeof value === 'object' && value !== null && !Array.isArray(value)
		? value as Record<string, unknown> : null

const cdTrace = (url: string, status: number, body: string): void => {
	if (!traceProvider) return
	const operation = new URL(url).pathname.split('/').filter(Boolean).at(-1) ?? ''
	let decoded: unknown
	try { decoded = JSON.parse(body) } catch {
		process.stdout.write(`[cd-trace] ${operation} ${status} ${body.length} bytes non-json\n`)
		return
	}
	const data = objectValue(decoded)?.d
	let summary: unknown = { shape: Array.isArray(data) ? `array:${data.length}` : typeof data }
	if (operation === 'SearchConnectionInfo1') {
		const connectionInfo = objectValue(objectValue(data)?.oConnInfo)
		summary = {
			connections: Array.isArray(connectionInfo?.aoConnections)
				? connectionInfo.aoConnections.map(value => {
					const connection = objectValue(value)
					return {
						id: connection?.iID,
						trains: Array.isArray(connection?.aoTrains) ? connection.aoTrains.map(trainValue => {
							const train = objectValue(trainValue)
							return {
								from: { key: train?.iStationKey1, name: train?.sStationName1, time: train?.dtDateTime1 },
								to: { key: train?.iStationKey2, name: train?.sStationName2, time: train?.dtDateTime2 },
								category: train?.sType,
								number: train?.sNum1,
								type: objectValue(train?.oTransportDetail),
							}
						}) : null,
					}
				}) : null,
		}
	}
	if (operation === 'GetConnectionsPrice') {
		summary = {
			prices: Array.isArray(data) ? data.map(value => {
				const price = objectValue(value)
				return { price: price?.iPrice, flags: price?.iFlags }
			}) : null,
		}
	}
	process.stdout.write(`[cd-trace] ${operation} ${status} ${JSON.stringify(summary)}\n`)
}

const curlOnce = (cookieFile: string, request: Parameters<Transport>[0]) => new Promise<{
	status: number, body: string
}>((resolveRequest, reject) => {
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
			if (attempt >= 3) throw error
			await new Promise(resolveDelay => setTimeout(resolveDelay, 500 * (2 ** attempt)))
		}
	}
}

const berlinDay = (): string => new Intl.DateTimeFormat('en-CA', {
	timeZone: 'Europe/Berlin', year: 'numeric', month: '2-digit', day: '2-digit',
}).format(new Date())

const addDays = (day: string, offset: number): string =>
	new Date(Date.parse(`${day}T12:00:00Z`) + offset * 86_400_000).toISOString().slice(0, 10)

const sampleDays = (config: BenchmarkConfig): string[] => {
	const today = berlinDay()
	const days: string[] = []
	for (let offset = 1; offset <= config.maximumHorizonDays; offset += 1) {
		const day = addDays(today, offset)
		if (config.weekdays.includes(new Date(`${day}T12:00:00Z`).getUTCDay())) days.push(day)
	}
	return days
}

const clockMinutes = (iso: string): number | null => {
	const match = /T(\d{2}):(\d{2})/.exec(iso)
	return match ? Number(match[1]) * 60 + Number(match[2]) : null
}

const inBand = (connection: Connection, band: TimeBand): boolean => {
	const value = clockMinutes(connection.departure)
	const from = clockMinutes(`T${band.from}`)
	const to = clockMinutes(`T${band.to}`)
	return value !== null && from !== null && to !== null && value >= from && value <= to
}

const firstDirect = (
	connections: Connection[], band: TimeBand, origin: Station, destination: Station, options: FareOptions,
): { connection: Connection, request: SellerQuoteRequest } | null => {
	for (const connection of connections) {
		if (connection.cancelled || connection.changes !== 0 || !inBand(connection, band)) continue
		const request = sellerQuoteRequestForConnection(
			connection, origin, destination, options, measuredSellerStationAliases,
		)
		if (request) return { connection, request }
	}
	return null
}

const providerFor = (
	id: string,
	transport: Transport,
	cdBrowser: SellerCheckoutBrowserClient | null = null,
): SellerQuoteProvider => {
	if (id === 'cd' && cdBrowser) {
		const store = createCdSellerCheckoutStore()
		return createCdSellerProvider({
			transport,
			resolveRoute: resolveMeasuredCdRoute,
			resolveFareEvidence: createCdWebFareEvidenceResolver({
				client: cdBrowser,
				timeoutMs: 90_000,
				onDiagnostic: diagnostic => {
					if (!traceProvider) return
					process.stdout.write(`[cd-fare-evidence] ${diagnostic.phase}` +
						`${diagnostic.reason ? ` ${diagnostic.reason}` : ''}\n`)
				},
			}),
			resolveExactBooking: createCdAutomatedBookingResolver(store),
		})
	}
	if (id === 'pkp') {
		const store = createPkpCheckoutHandoffStore()
		return createPkpSellerProvider({
			transport, resolveRequestStation: resolvePkpRequestStation,
			resolveReturnedStation: resolvePkpReturnedStation,
			resolveExactBooking: createPkpAutomatedBookingResolver(store),
		})
	}
	if (id === 'mav') {
		const store = createMavCheckoutHandoffStore()
		return createMavSellerProvider({
			transport, resolveStation: resolveMavRequestStation,
			resolveExactBooking: createMavAutomatedBookingResolver(store),
		})
	}
	if (id === 'european-sleeper') {
		const store = createEuropeanSleeperCheckoutHandoffStore()
		return createEuropeanSleeperSellerProvider({
			transport, resolveStation: resolveEuropeanSleeperRequestStation,
			resolveExactBooking: createEuropeanSleeperAutomatedBookingResolver(store),
		})
	}
	if (id === 'snalltaget') {
		const store = createSnalltagetCheckoutHandoffStore()
		return createSnalltagetSellerProvider({
			transport, resolveStation: resolveSnalltagetRequestStation,
			resolveExactBooking: createSnalltagetAutomatedBookingResolver(store),
		})
	}
	throw new Error(`Ticket collector not implemented for provider ${id}`)
}

const quoteWithRetries = async (
	provider: SellerQuoteProvider,
	request: SellerQuoteRequest,
): ReturnType<SellerQuoteProvider['quotes']> => {
	for (let attempt = 0; ; attempt += 1) {
		const result = await provider.quotes(request)
		if (result.kind !== 'failure' || !result.failure.retryable || attempt >= 2) return result
		await new Promise(resolveDelay => setTimeout(resolveDelay, 1_000 * (attempt + 1)))
	}
}

const loadCheckpoint = async (
	path: string, expected: { providerId: string, target: number, configSha256: string },
): Promise<{ completed: boolean, observations: CollectedTicketObservation[] }> => {
	let source: string
	try {
		source = await readFile(path, 'utf8')
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { completed: false, observations: [] }
		throw error
	}
	let value: unknown
	try { value = JSON.parse(source) } catch { throw new Error(`Invalid benchmark checkpoint: ${path}`) }
	if (typeof value !== 'object' || value === null || Array.isArray(value)) {
		throw new Error(`Invalid benchmark checkpoint: ${path}`)
	}
	const checkpoint = value as Checkpoint
	if (checkpoint.schemaVersion !== 1 || checkpoint.providerId !== expected.providerId ||
		checkpoint.target !== expected.target || checkpoint.configSha256 !== expected.configSha256 ||
		!Array.isArray(checkpoint.observations) ||
		checkpoint.observationCount !== checkpoint.observations.length ||
		checkpoint.observations.length > expected.target ||
		checkpoint.observations.some(row => row.providerId !== expected.providerId ||
			typeof row.id !== 'string' || !['priced', 'unavailable', 'error'].includes(row.referenceResult)) ||
		new Set(checkpoint.observations.map(row => row.id)).size !== checkpoint.observations.length) {
		throw new Error(`Benchmark checkpoint does not match this run: ${path}`)
	}
	return { completed: checkpoint.completed, observations: checkpoint.observations }
}

const defaultOutput = (): string => {
	const stamp = new Date().toISOString().replace(/[:.]/g, '-')
	return resolve(repoRoot, `benchmarks/provider-savings/runs/${stamp}/${providerId}-tickets.json`)
}

const main = async (): Promise<void> => {
	const configText = await readFile(configPath, 'utf8')
	const config = JSON.parse(configText) as BenchmarkConfig
	if (config.version !== 1 || config.timezone !== 'Europe/Berlin' || !providerId ||
		!Array.isArray(config.ticketCohorts) || !Array.isArray(config.timeBands)) {
		throw new Error('Invalid ticket benchmark configuration')
	}
	if (hasAndroidProviderDevice && (!androidProviderDevice || providerId !== 'pkp')) {
		throw new Error('--android-provider-device requires an explicit serial and --provider pkp')
	}
	const cohorts = [...config.ticketCohorts, ...(config.coverageCohorts ?? [])]
		.filter(cohort => cohort.providerId === providerId)
	if (cohorts.length === 0) throw new Error(`No ticket cohort for provider ${providerId}`)
	const configuredTarget = cohorts.reduce((sum, cohort) => sum + cohort.target, 0)
	const target = targetArgument === null ? configuredTarget : Number(targetArgument)
	if (!Number.isInteger(target) || target < 1 || target > configuredTarget) {
		throw new Error(`Invalid target ${targetArgument ?? ''}`)
	}
	const outputPath = outputArgument ? resolve(process.cwd(), outputArgument) : defaultOutput()
	await mkdir(dirname(outputPath), { recursive: true })
	const configSha256 = createHash('sha256').update(configText).digest('hex')
	const resumed = await loadCheckpoint(outputPath, { providerId, target, configSha256 })
	if (resumed.completed && resumed.observations.length === target) {
		process.stdout.write(`Already complete: ${outputPath}\n`)
		return
	}
	const temporary = await mkdtemp(join(tmpdir(), 'bahnsparer-ticket-benchmark-'))
	let electronTransport: ElectronTransportBridge | null = null
	let cdBrowser: ElectronCdBrowserBridge | null = null
	let androidHttp: AndroidHttpTransportBridge | null = null
	try {
		const transport = curlTransport(join(temporary, 'cookies.txt'))
		androidHttp = providerId === 'pkp' && androidProviderDevice
			? await createAndroidCapacitorHttpTransport({
				serial: androidProviderDevice,
				trace: traceProvider,
			}) : null
		electronTransport = providerId === 'pkp' && !androidHttp
			? createElectronOebbTransport(
				appRoot,
				scriptDirectory,
				'pkp',
			) : null
		cdBrowser = providerId === 'cd'
			? createElectronCdBrowserBridge(appRoot, scriptDirectory, { trace: traceProvider }) : null
		const providerPool = createRequestPool({
			concurrency: 1, spacingMs: providerId === 'oebb' ? 1_250 : 500,
			maxSpacingMs: 20_000, retries: 6, burst: 12, refillPerMinute: 10,
		})
		const providerTransport: Transport = async request => {
			let response: Awaited<ReturnType<Transport>>
			try {
				response = await providerPool.run(async () => {
					const hostname = new URL(request.url).hostname
					const nativeProviderHost = providerId === 'pkp' &&
						hostname === 'api-gateway.intercity.pl'
					let loaded: Awaited<ReturnType<Transport>>
					if (androidHttp && providerId === 'pkp' && hostname === 'api-gateway.intercity.pl') {
						loaded = await androidHttp.transport(request)
					} else if (electronTransport && nativeProviderHost) {
						try {
							loaded = await electronTransport.transport(request)
						} catch (error) {
							if (providerId !== 'pkp' || !cleanError(error).includes('ERR_HTTP2_PROTOCOL_ERROR')) throw error
							loaded = await transport(request)
						}
					} else {
						loaded = await transport(request)
					}
					if (loaded.status === 429) throw new RateLimitError(loaded.status)
					return loaded
				})
			} catch (error) {
				if (traceProvider && providerId === 'pkp') {
					process.stdout.write(`[pkp-trace] transport ${cleanError(error)}\n`)
				}
				throw error
			}
			if (traceProvider && providerId === 'pkp') {
				process.stdout.write(`[pkp-trace] ${new URL(request.url).pathname} ` +
					`${response.status} ${response.body.length} bytes\n`)
			}
			if (providerId === 'cd') cdTrace(request.url, response.status, response.body)
			return response
		}
		const db = createDbApi({ transport, retries: 2 })
		const dbPool = createRequestPool({
			concurrency: 1, spacingMs: 500, maxSpacingMs: 8_000,
			retries: 5, burst: 48, refillPerMinute: 12,
		})
		const provider = providerFor(providerId, providerTransport, cdBrowser?.client ?? null)
		const rates = createEcbRateProvider({ transport })
		const options = defaultFareOptions()
		options.travellers = [{ type: 'ERWACHSENER', age: 30, bahncard: null }]
		const stations = new Map<string, Station>()
		const station = async (name: string): Promise<Station> => {
			const cached = stations.get(name)
			if (cached) return cached
			const matches = await dbPool.run(() => db.locations(name, { limit: 12 }))
			const exact = matches.find(value => value.name === name)
			if (!exact) throw new Error(`Station not found: ${name}`)
			stations.set(name, exact)
			return exact
		}
		const observations = [...resumed.observations]
		const seen = new Set(observations.map(row => row.id))
		const seenSamples = new Set(observations.map(row =>
			`${row.corridor}:${row.departure.slice(0, 10)}:${row.timeBand}`))
		const checkpoint = async (completed: boolean): Promise<void> => {
			const envelope = {
				schemaVersion: 1, collectedAt: new Date().toISOString(), completed, target, providerId,
				configPath: 'benchmarks/provider-savings/config.json', configSha256,
				observationCount: observations.length,
				summary: benchmarkSummary(observations, {
					bootstrapSamples: completed ? 5_000 : 0,
					termsMode: 'known-tradeoffs',
				}),
				strictSummary: benchmarkSummary(observations, {
					bootstrapSamples: completed ? 5_000 : 0,
				}),
				observations,
			}
			const temporaryOutput = `${outputPath}.tmp`
			await writeFile(temporaryOutput, `${JSON.stringify(envelope, null, 2)}\n`, 'utf8')
			await rename(temporaryOutput, outputPath)
		}
		if (observations.length > 0) process.stdout.write(`Resuming at ${observations.length}/${target}\n`)

		for (const cohort of cohorts) {
			const corridor = `${cohort.from} - ${cohort.to}`
			for (const day of sampleDays(config)) {
				if (observations.length >= target ||
					observations.filter(row => row.corridor === corridor).length >= cohort.target) break
				let origin: Station
				let destination: Station
				try {
					[origin, destination] = await Promise.all([station(cohort.from), station(cohort.to)])
				} catch (error) {
					process.stdout.write(`[station] ${corridor}: ${cleanError(error)}\n`)
					continue
				}
				for (const band of config.timeBands) {
					if (observations.length >= target ||
						observations.filter(row => row.corridor === corridor).length >= cohort.target) break
					const sampleKey = `${corridor}:${day}:${band.id}`
					if (seenSamples.has(sampleKey)) continue
					let selected: ReturnType<typeof firstDirect> = null
					let dbError: string | null = null
					try {
						selected = firstDirect(await dbPool.run(() => db.journeysAt(
							origin.id, destination.id, `${day}T${band.from}:00`, options,
						)), band, origin, destination, options)
					} catch (error) {
						dbError = cleanError(error)
					}
					if (!selected) {
						if (dbError) process.stdout.write(`[journey] ${day} ${corridor}: ${dbError}\n`)
						continue
					}
					const { connection, request } = selected
					const train = connection.legs.filter(leg => leg.product !== 'WALK')
						.map(leg => `${leg.category ?? ''} ${leg.number ?? ''}`.trim()).join(' + ')
					const id = `${providerId}:${corridor}:${connection.departure}:${train}`
					if (seen.has(id)) { seenSamples.add(sampleKey); continue }

					let reference: SellerFareQuote | null = null
					let referenceResult: ProviderBenchmarkObservation['referenceResult'] = 'unavailable'
					if (connection.price !== null && !connection.hasPartialPrice) {
						referenceResult = 'error'
						if (!connection.refreshToken) {
							dbError = 'DB fare refresh token missing'
						} else {
							try {
								const offers = await dbPool.run(() => db.fareLadder(
									connection.refreshToken as string, connection.departure, options,
								))
								const offer = dbReferenceFareOffer(offers, connection, options)
								const candidate = offer ? createDbSellerReference({
									request, offer, bookingHref: 'https://int.bahn.de/', options,
									operatorNames: connection.legs.map(leg => leg.operator ?? '').filter(Boolean),
								}) : null
								if (candidate && isCompleteSellerFareQuote(candidate) &&
									sellerQuoteMatchesRequest(candidate, request)) {
									reference = candidate
									referenceResult = 'priced'
								} else dbError = 'DB fare could not be verified'
							} catch (error) {
								dbError = cleanError(error)
							}
						}
					}

					let providerResult: ProviderBenchmarkObservation['providerResult'] = 'error'
					let providerError: string | null = null
					let picked: SellerFareQuote | null = null
					const blocker = provider.blocks(request)
					if (blocker) {
						providerResult = 'priced'
						providerError = `blocked:${blocker.code}`
					} else {
						try {
							const result = await quoteWithRetries(provider, request)
							if (result.kind === 'failure') {
								providerError = `${result.failure.code}:${result.failure.message ?? ''}`
							} else if (result.quotes.length === 0) {
								providerResult = 'unavailable'
							} else {
								providerResult = 'priced'
									const complete = result.quotes.filter(quote =>
										isCompleteSellerFareQuote(quote) && sellerQuoteMatchesRequest(quote, request))
									const actionable = complete.filter(quote => quote.booking.precision === 'fare')
									const choices = actionable.length > 0 ? actionable :
										complete.length > 0 ? complete : result.quotes
								const priced = await Promise.all(choices.map(async quote => ({
									quote,
									euro: quote.total.currency === 'EUR' ? quote.total.amount :
										(await rates.toApproximateEur(quote.total))?.approximateEur ?? Infinity,
								})))
								picked = priced.sort((left, right) => left.euro - right.euro)[0]?.quote ?? null
							}
						} catch (error) {
							providerError = cleanError(error)
						}
					}

					const converted = picked && picked.total.currency !== 'EUR'
						? await rates.toApproximateEur(picked.total) : null
					const approximation = picked?.total.currency === 'EUR'
						? picked.total.amount : converted?.approximateEur ?? null
					const exactMatch = picked ? sellerQuoteMatchesRequest(picked, request) : false
					const complete = picked ? isCompleteSellerFareQuote(picked) : false
					const termsKnown = complete
					const termsAtLeastAsGood = picked && complete
						? reference ? sellerFareTermsAtLeastAsGood(reference.terms, picked.terms) : true
						: false
					const termTradeoffs = picked && complete && reference
						? sellerFareTermTradeoffs(reference.terms, picked.terms) ?? [] : []
					observations.push({
						id, kind: 'ticket', providerId, providerName: provider.name, corridor,
						departure: connection.departure, exactMatch,
						automaticBooking: picked?.booking.precision === 'fare',
						partyTotalComplete: complete,
						itineraryComplete: complete && exactMatch,
						termsKnown,
						termsAtLeastAsGood,
						termTradeoffs,
						referenceResult,
						referenceEur: reference?.total.amount ?? null,
						candidate: picked ? {
							amount: picked.total.amount, currency: picked.total.currency,
							approximateEur: approximation,
							...(converted ? { fx: {
								source: 'ECB' as const,
								observedOn: converted.rate.observedOn,
								unitsPerEuro: converted.rate.unitsPerEuro,
								cardOrIssuerFxFeesExcluded: true as const,
							} } : {}),
						} : null,
						providerResult, train, timeBand: band.id, dbError, providerError,
						fareName: picked?.fareName ?? null,
						requestLegs: request.itinerary.legs.map(leg => ({
							origin: leg.origin ? {
								identifiers: leg.origin.identifiers,
								...(leg.origin.displayName ? { displayName: leg.origin.displayName } : {}),
							} : null,
							destination: leg.destination ? {
								identifiers: leg.destination.identifiers,
								...(leg.destination.displayName ? { displayName: leg.destination.displayName } : {}),
							} : null,
							departure: leg.departure,
							arrival: leg.arrival,
							trainCategory: leg.trainCategory,
							trainNumber: leg.trainNumber,
						})),
					})
					seen.add(id)
					seenSamples.add(sampleKey)
					await checkpoint(false)
					process.stdout.write(`[${observations.length}/${target}] ${day} ${corridor} ${providerResult}\n`)
				}
			}
		}
		if (observations.length !== target) {
			await checkpoint(false)
			throw new Error(`Ticket benchmark ended at ${observations.length}/${target}`)
		}
		await checkpoint(true)
		process.stdout.write(`Wrote ${outputPath}\n`)
	} finally {
		await androidHttp?.close().catch(() => undefined)
		await cdBrowser?.close().catch(() => undefined)
		await electronTransport?.close().catch(() => undefined)
		await rm(temporary, { recursive: true, force: true })
	}
}

await main()
