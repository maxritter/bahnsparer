import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdtemp, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
	createCdReservationBookingResolver, createCdReservationCheckoutStore,
} from '../src/lib/cd-reservation-checkout.js'
import { createCdReservationProvider } from '../src/lib/cd-reservation-provider.js'
import { createDbApi } from '../src/lib/db-api.js'
import {
	benchmarkSummary, type ProviderBenchmarkObservation,
} from '../src/lib/provider-benchmark.js'
import { createEcbCurrencyConverter } from '../src/lib/reservation-providers.js'
import type { ReservationProvider } from '../src/lib/reservation-providers.js'
import { seatReservationRequest } from '../src/lib/seat-reservation.js'
import {
	createMavReservationProvider, resolveMavReservationStation,
} from '../src/lib/mav-reservation-provider.js'
import {
	createMavReservationBookingResolver, createMavReservationCheckoutStore,
} from '../src/lib/mav-reservation-checkout.js'
import {
	createOebbDirectReservationResolver, createOebbReservationProvider,
} from '../src/lib/seller-oebb.js'
import {
	createOebbCheckoutHandoffStore, createOebbReservationBookingResolver,
} from '../src/lib/seller-oebb-checkout.js'
import { resolveOebbReservationStation } from '../src/lib/seller-stations.js'
import { createRequestPool, RateLimitError } from '../src/lib/throttle.js'
import {
	defaultFareOptions, type Connection, type Station, type Transport,
} from '../src/lib/types.js'
import {
	createElectronOebbTransport, type ElectronTransportBridge,
} from './provider-benchmark-electron-client.js'

interface TimeBand {
	id: string
	from: string
	to: string
}

interface SeatCohort {
	providerId: string
	target: number
	routes: Array<[string, string]>
}

interface BenchmarkConfig {
	version: number
	timezone: string
	maximumHorizonDays: number
	weekdays: number[]
	timeBands: TimeBand[]
	seatCohorts: SeatCohort[]
}

interface CollectedObservation extends ProviderBenchmarkObservation {
	train: string
	originId: string | null
	destinationId: string | null
	timeBand: string
	dbError: string | null
	providerError: string | null
}

interface BenchmarkCheckpoint {
	schemaVersion: number
	completed: boolean
	target: number
	providerId: string
	configSha256: string
	observationCount: number
	observations: CollectedObservation[]
}

const scriptDirectory = dirname(fileURLToPath(import.meta.url))
const appRoot = resolve(scriptDirectory, '..')
const repoRoot = resolve(appRoot, '..')
const configPath = resolve(repoRoot, 'benchmarks/provider-savings/config.json')

const argument = (name: string): string | null => {
	const index = process.argv.indexOf(name)
	return index >= 0 ? process.argv[index + 1] ?? null : null
}

const providerId = argument('--provider') ?? 'cd-reservation'
const outputArgument = argument('--output')
const targetArgument = argument('--target')

const cleanError = (error: unknown): string => {
	const value = error instanceof Error ? error.message : String(error)
	return value.replace(/[\r\n\t]+/g, ' ').slice(0, 240)
}

const checkpointRows = async (
	path: string,
	expected: { providerId: string, target: number, configSha256: string },
): Promise<{ completed: boolean, observations: CollectedObservation[] }> => {
	let source: string
	try {
		source = await readFile(path, 'utf8')
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
			return { completed: false, observations: [] }
		}
		throw error
	}
	let value: unknown
	try {
		value = JSON.parse(source)
	} catch {
		throw new Error(`Invalid benchmark checkpoint: ${path}`)
	}
	if (typeof value !== 'object' || value === null || Array.isArray(value)) {
		throw new Error(`Invalid benchmark checkpoint: ${path}`)
	}
	const checkpoint = value as BenchmarkCheckpoint
	if (checkpoint.schemaVersion !== 1 || checkpoint.providerId !== expected.providerId ||
		checkpoint.target !== expected.target || checkpoint.configSha256 !== expected.configSha256 ||
		!Array.isArray(checkpoint.observations) ||
		checkpoint.observationCount !== checkpoint.observations.length ||
		checkpoint.observations.length > expected.target ||
		checkpoint.observations.some(row => typeof row !== 'object' || row === null ||
			row.providerId !== expected.providerId || typeof row.id !== 'string' || row.id.length === 0 ||
			!['priced', 'unavailable', 'error'].includes(row.referenceResult)) ||
		new Set(checkpoint.observations.map(row => row.id)).size !== checkpoint.observations.length) {
		throw new Error(`Benchmark checkpoint does not match this run: ${path}`)
	}
	return { completed: checkpoint.completed, observations: checkpoint.observations }
}

const curlOnce = (cookieFile: string, request: Parameters<Transport>[0]) => new Promise<{
	status: number
	body: string
}>((resolveRequest, reject) => {
	const args = [
		'-sS', '--compressed', '--max-time', '60', '-b', cookieFile, '-c', cookieFile,
		'-D', '-', '-w', '\n__STATUS__%{http_code}', '-X', request.method,
	]
	for (const [name, value] of Object.entries(request.headers)) args.push('-H', `${name}: ${value}`)
	if (request.body !== null && request.method !== 'GET' && request.method !== 'HEAD') {
		args.push('--data-binary', '@-')
	}
	args.push(request.url)
	const child = execFile('curl', args, { maxBuffer: 64 * 1024 * 1024 }, (error, stdout) => {
		if (error) {
			reject(error)
			return
		}
		const statusIndex = stdout.lastIndexOf('\n__STATUS__')
		if (statusIndex < 0) {
			reject(new Error('curl response has no status marker'))
			return
		}
		const payload = stdout.slice(0, statusIndex)
		let bodyIndex = 0
		while (payload.slice(bodyIndex).startsWith('HTTP/')) {
			const unixEnd = payload.indexOf('\n\n', bodyIndex)
			const windowsEnd = payload.indexOf('\r\n\r\n', bodyIndex)
			const headerEnd = windowsEnd >= 0 && (unixEnd < 0 || windowsEnd < unixEnd)
				? windowsEnd + 4
				: unixEnd >= 0 ? unixEnd + 2 : -1
			if (headerEnd < 0) break
			bodyIndex = headerEnd
		}
		resolveRequest({
			status: Number(stdout.slice(statusIndex + 11)),
			body: payload.slice(bodyIndex),
		})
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
		const weekday = new Date(`${day}T12:00:00Z`).getUTCDay()
		if (config.weekdays.includes(weekday)) days.push(day)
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

const firstReservable = (connections: Connection[], band: TimeBand): Connection | null =>
	connections.find(connection => connection.changes === 0 && inBand(connection, band) &&
		seatReservationRequest(connection, false) !== null) ?? null

const reservationProvider = (
	id: string,
	transport: Transport,
	pool: ReturnType<typeof createRequestPool>,
): ReservationProvider => {
	if (id === 'cd-reservation') return createCdReservationProvider({
		transport,
		pool,
		resolveExactBooking: createCdReservationBookingResolver(createCdReservationCheckoutStore({
			maxEntries: 32,
		})),
	})
	if (id === 'mav-reservation') {
		const store = createMavReservationCheckoutStore({ maxEntries: 32 })
		return createMavReservationProvider({
			transport,
			pool,
			resolveStation: resolveMavReservationStation,
			resolveExactBooking: createMavReservationBookingResolver(store),
		})
	}
	if (id === 'oebb-reservation') {
		const store = createOebbCheckoutHandoffStore({ maxEntries: 32 })
		return createOebbReservationProvider({
			resolveStation: resolveOebbReservationStation,
			resolveExactReservation: createOebbDirectReservationResolver({
				transport,
			}),
			resolveExactBooking: createOebbReservationBookingResolver(store),
		})
	}
	throw new Error(`Collector not implemented for provider ${id}`)
}

const defaultOutput = (): string => {
	const stamp = new Date().toISOString().replace(/[:.]/g, '-').replace('Z', 'Z')
	return resolve(repoRoot, `benchmarks/provider-savings/runs/${stamp}/${providerId}.json`)
}

const main = async (): Promise<void> => {
	const configText = await readFile(configPath, 'utf8')
	const config = JSON.parse(configText) as BenchmarkConfig
	if (config.version !== 1 || config.timezone !== 'Europe/Berlin' ||
		!Number.isInteger(config.maximumHorizonDays) || config.maximumHorizonDays < 1 ||
		!Array.isArray(config.weekdays) || !Array.isArray(config.timeBands)) {
		throw new Error('Invalid provider benchmark config')
	}
	const cohort = config.seatCohorts.find(value => value.providerId === providerId)
	if (!cohort) {
		throw new Error(`Collector not implemented for provider ${providerId}`)
	}
	const target = targetArgument === null ? cohort.target : Number(targetArgument)
	if (!Number.isInteger(target) || target < 1 || target > cohort.target) {
		throw new Error(`Invalid target ${targetArgument ?? ''}`)
	}
	const outputPath = outputArgument ? resolve(process.cwd(), outputArgument) : defaultOutput()
	await mkdir(dirname(outputPath), { recursive: true })
	const configSha256 = createHash('sha256').update(configText).digest('hex')
	const resumed = await checkpointRows(outputPath, { providerId, target, configSha256 })
	if (resumed.completed && resumed.observations.length === target) {
		process.stdout.write(`Already complete: ${outputPath}\n`)
		return
	}
	const temporary = await mkdtemp(join(tmpdir(), 'bahnsparer-provider-benchmark-'))
	let electronTransport: ElectronTransportBridge | null = null
	try {
		const transport = curlTransport(join(temporary, 'cookies.txt'))
		electronTransport = providerId === 'oebb-reservation'
			? createElectronOebbTransport(appRoot, scriptDirectory) : null
		const db = createDbApi({ transport, retries: 2 })
		const dbPool = createRequestPool({
			concurrency: 1, spacingMs: 500, maxSpacingMs: 8_000,
			retries: 5, burst: 48, refillPerMinute: 12,
		})
		const providerPool = createRequestPool({
			concurrency: 1, spacingMs: providerId === 'oebb-reservation' ? 1_250 : 500,
			maxSpacingMs: 20_000, retries: 6, burst: 12, refillPerMinute: 10,
		})
		const providerTransport: Transport = providerId === 'oebb-reservation'
			? request => providerPool.run(async () => {
				const response = await electronTransport!.transport(request)
				if (response.status === 429) throw new RateLimitError(response.status)
				return response
			})
			: transport
		const provider = reservationProvider(providerId, providerTransport, providerPool)
		const converter = createEcbCurrencyConverter({ transport, pool: providerPool })
		const options = defaultFareOptions()
		options.travellers = [{ type: 'ERWACHSENER', age: 30, bahncard: null }]
		const stationCache = new Map<string, Station>()
		const station = async (name: string): Promise<Station> => {
			const cached = stationCache.get(name)
			if (cached) return cached
			const matches = await dbPool.run(() => db.locations(name, { limit: 12 }))
			const exact = matches.find(value => value.name === name)
			if (!exact) throw new Error(`Station not found: ${name}`)
			stationCache.set(name, exact)
			return exact
		}
		const observations: CollectedObservation[] = [...resumed.observations]
		const seen = new Set(observations.map(row => row.id))
		const seenSamples = new Set(observations.map(row =>
			`${row.corridor}:${row.departure.slice(0, 10)}:${row.timeBand}`))
		let attempts = 0
		const checkpoint = async (completed: boolean): Promise<void> => {
			const envelope = {
				schemaVersion: 1,
				collectedAt: new Date().toISOString(),
				completed,
				target,
				providerId,
				configPath: 'benchmarks/provider-savings/config.json',
				configSha256,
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
		if (observations.length > 0) {
			process.stdout.write(`Resuming ${outputPath} at ${observations.length}/${target}\n`)
		}
		for (const day of sampleDays(config)) {
			for (const [fromName, toName] of cohort.routes) {
				const corridor = `${fromName} - ${toName}`
				if (config.timeBands.every(band => seenSamples.has(`${corridor}:${day}:${band.id}`))) continue
				let from: Station
				let to: Station
				try {
					[from, to] = await Promise.all([station(fromName), station(toName)])
				} catch (error) {
					process.stdout.write(`[station] ${fromName} - ${toName}: ${cleanError(error)}\n`)
					continue
				}
				for (const band of config.timeBands) {
					if (observations.length >= target) break
					const sampleKey = `${corridor}:${day}:${band.id}`
					if (seenSamples.has(sampleKey)) continue
					attempts += 1
					let connection: Connection | null = null
					let dbError: string | null = null
					try {
						connection = firstReservable(await dbPool.run(() => db.journeysAt(
							from.id, to.id, `${day}T${band.from}:00`, options,
						)), band)
					} catch (error) {
						dbError = cleanError(error)
					}
					if (!connection) {
						if (dbError || attempts % 10 === 0) {
							process.stdout.write(`[attempt ${attempts}] ${day} ${fromName} - ${toName} ` +
								`${band.id}: ${dbError ?? 'no direct reservable train'}\n`)
						}
						continue
					}
					const request = seatReservationRequest(connection, false)
					if (!request) continue
					const key = `${providerId}:${request.train.fromExtId}:${request.train.toExtId}:` +
						`${request.train.departure}:${request.train.line}`
					if (seen.has(key)) continue
					seen.add(key)
					let referenceEur: number | null = null
					let referenceResult: ProviderBenchmarkObservation['referenceResult'] = 'unavailable'
					let providerResult: ProviderBenchmarkObservation['providerResult'] = 'error'
					let candidate: ProviderBenchmarkObservation['candidate'] = null
					let automaticBooking = false
					let providerError: string | null = null
					try {
						if (!db.reservationPrice) throw new Error('DB reservation API unavailable')
						referenceEur = await dbPool.run(() => db.reservationPrice!(connection, options))
						referenceResult = referenceEur === null ? 'unavailable' : 'priced'
					} catch (error) {
						dbError = cleanError(error)
						referenceResult = 'error'
					}
					try {
						const quote = await provider.quote(request)
						if (quote.kind === 'unavailable') {
							providerResult = 'unavailable'
						} else {
							const euro = await converter.toEuro(quote.price)
						candidate = {
							amount: quote.price.amount,
							currency: quote.price.currency,
							approximateEur: euro?.amount ?? null,
							...(euro?.rate ? { fx: {
								source: 'ECB' as const,
								observedOn: euro.rate.observedOn,
								unitsPerEuro: euro.rate.unitsPerEuro,
								cardOrIssuerFxFeesExcluded: true as const,
							} } : {}),
						}
							automaticBooking = quote.booking.precision === 'fare' &&
								quote.booking.automation === 'same-origin-webview'
							providerResult = 'priced'
						}
					} catch (error) {
						providerError = cleanError(error)
					}
					observations.push({
						id: key,
						kind: 'seat',
						providerId,
						providerName: provider.name,
						corridor,
						departure: request.train.departure,
						exactMatch: true,
						automaticBooking,
						partyTotalComplete: providerResult === 'priced',
						itineraryComplete: providerResult === 'priced',
						termsKnown: providerResult === 'priced',
						termsAtLeastAsGood: providerResult === 'priced',
						termTradeoffs: [],
						referenceResult,
						referenceEur,
						candidate,
						providerResult,
						train: request.train.line,
						originId: request.train.fromExtId,
						destinationId: request.train.toExtId,
						timeBand: band.id,
						dbError,
						providerError,
					})
					seenSamples.add(sampleKey)
					await checkpoint(false)
					process.stdout.write(
						`[${observations.length}/${target}] ${day} ${fromName} - ${toName} ` +
						`${request.train.line} ${providerResult}\n`,
					)
				}
				if (observations.length >= target) break
			}
			if (observations.length >= target) break
		}
		if (observations.length !== target) {
			await checkpoint(false)
			throw new Error(`Seat benchmark ended at ${observations.length}/${target}`)
		}
		await checkpoint(true)
		process.stdout.write(`Wrote ${outputPath}\n`)
	} finally {
		await electronTransport?.close().catch(() => undefined)
		await rm(temporary, { recursive: true, force: true })
	}
}

await main()
