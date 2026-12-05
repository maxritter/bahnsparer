import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, rename, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createCdOperator } from '../src/lib/operator-cd.js'
import { createCdWebFareEvidenceResolver } from '../src/lib/seller-cd-checkout.js'
import { createEuropeanSleeperOperator } from '../src/lib/operator-european-sleeper.js'
import { createMavOperator } from '../src/lib/operator-mav.js'
import { createPkpOperator } from '../src/lib/operator-pkp.js'
import { createSnalltagetOperator } from '../src/lib/operator-snalltaget.js'
import type { OperatorProvider, OperatorRoute, OperatorTrip } from '../src/lib/operators.js'
import { createDbApi } from '../src/lib/db-api.js'
import { createProviderCheckoutInfrastructure } from '../src/lib/provider-checkout.js'
import { parseAutomatedSellerCheckoutLink } from '../src/lib/seller-checkout-link.js'
import { createEcbRateProvider } from '../src/lib/seller-fx.js'
import type { SellerCheckoutBrowserClient } from '../src/lib/seller-checkout-runtime.js'
import type { SellerQuoteRequest } from '../src/lib/seller-quotes.js'
import { measuredSellerStationAliases, resolveMeasuredCdRoute } from '../src/lib/seller-stations.js'
import { createRequestPool } from '../src/lib/throttle.js'
import { defaultFareOptions, type Station, type Transport } from '../src/lib/types.js'
import {
	createAndroidCapacitorHttpTransport, type AndroidHttpTransportBridge,
} from './provider-benchmark-android-http-client.js'
import {
	ACTIVE_OPERATOR_CHECKOUT_SMOKE_PROVIDER_IDS,
	assertOperatorCheckoutSmokeArtifact, assertOperatorCheckoutSmokeBlockedArtifact,
	operatorCheckoutSmokeMarkdown,
	summarizeOperatorCheckoutSmoke, type OperatorCheckoutSmokeArtifact,
	type OperatorCheckoutSmokeBlockedArtifact, type OperatorCheckoutSmokeProviderId,
	type OperatorCheckoutSmokeProviderResult,
} from './operator-checkout-smoke-lib.js'
import {
	createOperatorCheckoutElectronHarness, type OperatorCheckoutElectronHarness,
} from './operator-checkout-smoke-electron.js'

interface CheckoutSmokeSample {
	providerId: OperatorCheckoutSmokeProviderId
	providerName: string
	origin: Station
	destination: Station
	isoDay: string
}

const SAMPLES: readonly CheckoutSmokeSample[] = [{
	providerId: 'mav', providerName: 'M\u00c1V',
	origin: { id: '8000261', extId: '8000261', name: 'M\u00fcnchen Hbf' },
	destination: { id: '5500003', extId: '5500003', name: 'Budapest-Keleti' },
	isoDay: '2026-09-15',
}, {
	providerId: 'cd', providerName: '\u010cD',
	origin: { id: '8011160', extId: '8011160', name: 'Berlin Hbf' },
	destination: { id: '5400014', extId: '5400014', name: 'Praha hl.n.' },
	isoDay: '2026-09-15',
}, {
	providerId: 'european-sleeper', providerName: 'European Sleeper',
	origin: { id: '8000147', extId: '8000147', name: 'Hamburg-Harburg' },
	destination: { id: '8800004', extId: '8800004', name: 'Bruxelles Midi' },
	isoDay: '2026-09-18',
}, {
	providerId: 'snalltaget', providerName: 'Sn\u00e4llt\u00e5get',
	origin: { id: '8011160', extId: '8011160', name: 'Berlin Hbf' },
	destination: { id: '7400002', extId: '7400002', name: 'Stockholm Central' },
	isoDay: '2026-09-15',
}, {
	providerId: 'pkp', providerName: 'PKP Intercity',
	origin: { id: '8011102', extId: '8011102', name: 'Berlin Gesundbrunnen' },
	destination: { id: '5100065', extId: '5100065', name: 'Warszawa Centralna' },
	isoDay: '2026-09-15',
}]

const scriptDirectory = dirname(fileURLToPath(import.meta.url))
const appRoot = resolve(scriptDirectory, '..')

const argument = (name: string): string | null => {
	const index = process.argv.indexOf(name)
	return index >= 0 ? process.argv[index + 1] ?? null : null
}

const androidProviderDevice = argument('--android-provider-device')
const onlyProvider = argument('--only-provider') as OperatorCheckoutSmokeProviderId | null
const providerTimeoutArgument = argument('--provider-timeout-ms')
const outputPath = resolve(process.cwd(), argument('--output') ??
	'../benchmarks/provider-discovery/checkout-smoke.json')
const reportPath = resolve(process.cwd(), argument('--report') ??
	'../benchmarks/provider-discovery/checkout-smoke.md')

const cleanError = (error: unknown): string =>
	(error instanceof Error ? error.message : String(error)).replace(/[\r\n\t]+/g, ' ').slice(0, 240)

const providerTimeoutMs = providerTimeoutArgument === null ? 120_000 : Number(providerTimeoutArgument)

const withProviderDeadline = async <T>(
	providerId: OperatorCheckoutSmokeProviderId,
	work: Promise<T>,
): Promise<T> => {
	if (!Number.isSafeInteger(providerTimeoutMs) || providerTimeoutMs < 30_000 || providerTimeoutMs > 180_000) {
		throw new Error('Invalid --provider-timeout-ms')
	}
	let timer: ReturnType<typeof setTimeout> | null = null
	try {
		return await Promise.race([
			work,
			new Promise<never>((_resolve, reject) => {
				timer = setTimeout(() => reject(new Error(
					`${providerId} checkout smoke exceeded ${providerTimeoutMs} ms`,
				)), providerTimeoutMs)
			}),
		])
	} finally {
		if (timer !== null) clearTimeout(timer)
	}
}

const curlOnce = (cookieFile: string, request: Parameters<Transport>[0]): Promise<{
	status: number
	body: string
}> => new Promise((resolveRequest, reject) => {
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

const required = <T>(value: T | null, name: string): T => {
	if (value === null) throw new Error(`${name} is unavailable`)
	return value
}

const providerFor = async (
	sample: CheckoutSmokeSample,
	transport: Transport,
	browserClient: SellerCheckoutBrowserClient,
	infrastructure: ReturnType<typeof createProviderCheckoutInfrastructure>,
): Promise<OperatorProvider> => {
	const rates = createEcbRateProvider({ transport })
	if (sample.providerId === 'mav') return createMavOperator({
		transport,
		resolveExactBooking: required(infrastructure.mavBooking, 'MAV booking resolver'),
	})
	if (sample.providerId === 'cd') {
		let accepted = false
		const operator = createCdOperator({
			transport,
			rates,
			resolveFareEvidence: async context => {
				if (accepted) return null
				const evidence = await createCdWebFareEvidenceResolver({
					client: browserClient,
					timeoutMs: 90_000,
					onDiagnostic: diagnostic => {
						if (process.argv.includes('--trace')) {
							process.stdout.write(`[cd-fare-evidence] ${diagnostic.phase}` +
								`${diagnostic.reason ? ` ${diagnostic.reason}` : ''}\n`)
						}
					},
				})(context)
				if (evidence) accepted = true
				return evidence
			},
			resolveExactBooking: required(infrastructure.cdBooking, 'CD booking resolver'),
		})
		return {
			...operator,
			serves (origin, destination) {
				const identity = (station: Station) => {
					const extId = station.extId || station.id
					return {
						identifiers: [
							`eva:${extId}`, `db:${extId}`,
							...measuredSellerStationAliases(extId, station.name),
						],
						displayName: station.name,
					}
				}
				const request: SellerQuoteRequest = {
					origin: identity(origin),
					destination: identity(destination),
					isoDay: sample.isoDay,
					travelClass: 'second',
					travellers: [{ type: 'ERWACHSENER', age: 30, bahncard: null }],
					bikeCarriage: false,
					itinerary: { legs: [] },
				}
				const cd = resolveMeasuredCdRoute(request)
				return cd ? { providerId: 'cd', origin, destination, cd } : null
			},
		}
	}
	if (sample.providerId === 'european-sleeper') return createEuropeanSleeperOperator({
		transport,
		resolveExactBooking: required(
			infrastructure.europeanSleeperBooking,
			'European Sleeper booking resolver',
		),
	})
	if (sample.providerId === 'snalltaget') return createSnalltagetOperator({
		transport,
		rates,
		resolveExactBooking: required(infrastructure.snalltagetBooking, 'Snalltaget booking resolver'),
	})
	if (sample.providerId === 'pkp') return createPkpOperator({
		transport,
		rates,
		resolveExactBooking: required(infrastructure.pkpBooking, 'PKP booking resolver'),
	})
	throw new Error(`Unsupported checkout smoke provider: ${sample.providerId}`)
}

const selectedTrip = (trips: OperatorTrip[]): OperatorTrip => {
	const ordered = [...trips].sort((left, right) =>
		Date.parse(left.departure) - Date.parse(right.departure) || left.price - right.price)
	const selected = ordered[0]
	if (!selected || !Number.isFinite(selected.price) || selected.price <= 0 ||
		selected.booking?.precision !== 'fare' ||
		parseAutomatedSellerCheckoutLink(selected.booking.href)?.providerId !== selected.providerId) {
		throw new Error('Provider returned no complete trip with exact fare handoff')
	}
	return selected
}

const smokeProvider = async (
	sample: CheckoutSmokeSample,
	provider: OperatorProvider,
	harness: OperatorCheckoutElectronHarness,
	runtime: NonNullable<ReturnType<typeof createProviderCheckoutInfrastructure>['runtime']>,
): Promise<OperatorCheckoutSmokeProviderResult> => {
	harness.tracker.suspend()
	const options = defaultFareOptions()
	options.travellers = [{ type: 'ERWACHSENER', age: 30, bahncard: null }]
	const route = provider.serves(sample.origin, sample.destination) as OperatorRoute | null
	if (!route) throw new Error(`Configured route is not served by ${sample.providerId}`)
	const trips = await provider.day(route, sample.isoDay, options)
	const trip = selectedTrip(trips)
	const booking = provider.bookingLink(route, sample.isoDay, options, trip)
	if (booking.precision !== 'fare' || booking.href !== trip.booking?.href) {
		throw new Error('Provider booking link is not bound to the selected trip')
	}

	await harness.tracker.begin(sample.providerId)
	let runtimeOpened = false
	let runtimeError: string | null = null
	try {
		await runtime.open(booking.href)
		runtimeOpened = true
	} catch (error) {
		runtimeError = cleanError(error)
	} finally {
		const openedId = harness.tracker.activeCheckoutId()
		if (openedId) await harness.client.close({ id: openedId }).catch(() => undefined)
	}
	const evidence = await harness.tracker.evidence(runtimeOpened)
	if (!runtimeOpened && process.argv.includes('--trace')) {
		process.stdout.write(`[checkout] evidence ${sample.providerId} ${JSON.stringify(evidence)}\n`)
	}
	const result: OperatorCheckoutSmokeProviderResult = {
		providerId: sample.providerId,
		providerName: sample.providerName,
		corridor: `${sample.origin.name} - ${sample.destination.name}`,
		isoDay: sample.isoDay,
		discoveredTrips: trips.length,
		selectedTrip: {
			completePrice: true,
			priceCurrency: trip.originalPrice?.currency ?? 'EUR',
			exactFareHandoff: true,
		},
		checkout: {
			result: runtimeOpened ? 'ready' : 'error',
			...evidence,
		},
		error: runtimeError,
	}
	if (!runtimeOpened) throw new Error(`${sample.providerId} checkout failed: ${runtimeError ?? 'unknown'}`)
	return result
}

const writeAtomic = async (path: string, source: string): Promise<void> => {
	await mkdir(dirname(path), { recursive: true })
	const temporary = `${path}.tmp`
	await writeFile(temporary, source, 'utf8')
	await rename(temporary, path)
}

const main = async (): Promise<void> => {
	if (!androidProviderDevice) throw new Error('--android-provider-device is required for PKP discovery')
	if (onlyProvider && !SAMPLES.some(sample => sample.providerId === onlyProvider)) {
		throw new Error(`Unknown --only-provider ${onlyProvider}`)
	}
	const selectedSamples = onlyProvider
		? SAMPLES.filter(sample => sample.providerId === onlyProvider)
		: SAMPLES.filter(sample => ACTIVE_OPERATOR_CHECKOUT_SMOKE_PROVIDER_IDS.some(
			providerId => providerId === sample.providerId,
		))
	const samples = [...selectedSamples]
	const temporary = await mkdtemp(join(tmpdir(), 'bahnsparer-operator-checkout-live-'))
	let harness: OperatorCheckoutElectronHarness | null = null
	let androidHttp: AndroidHttpTransportBridge | null = null
	try {
		harness = await createOperatorCheckoutElectronHarness(appRoot)
		const infrastructure = createProviderCheckoutInfrastructure(harness.client)
		const runtime = required(infrastructure.runtime, 'Provider checkout runtime')
		const direct = curlTransport(join(temporary, 'cookies.txt'))
		const transport: Transport = request => {
			if (new URL(request.url).hostname === 'api-gateway.intercity.pl') {
				return required(androidHttp, 'Android PKP transport').transport(request)
			}
			return direct(request)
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
		const providers: OperatorCheckoutSmokeProviderResult[] = []
		const blockers: Array<{
			providerId: OperatorCheckoutSmokeProviderId
			stage: 'discovery-or-checkout'
			error: string
		}> = []
		for (const sample of samples) {
			if (sample.providerId === 'pkp' && !androidHttp) {
				androidHttp = await createAndroidCapacitorHttpTransport({
					serial: androidProviderDevice,
					trace: process.argv.includes('--trace'),
				})
			}
			try {
				const hydratedSample = {
					...sample,
					origin: await hydrateStation(sample.origin),
					destination: await hydrateStation(sample.destination),
				}
				const provider = await providerFor(
					hydratedSample, transport, harness.client, infrastructure,
				)
				const result = await withProviderDeadline(
					sample.providerId,
					smokeProvider(hydratedSample, provider, harness, runtime),
				)
				providers.push(result)
				process.stdout.write(`[${providers.length}/${samples.length}] ${sample.providerId}: ready\n`)
			} catch (error) {
				if (onlyProvider) throw error
				blockers.push({
					providerId: sample.providerId,
					stage: 'discovery-or-checkout',
					error: cleanError(error),
				})
				process.stdout.write(`[${providers.length + blockers.length}/${samples.length}] ` +
					`${sample.providerId}: blocked\n`)
			}
		}
		if (onlyProvider) return
		if (blockers.length > 0) {
			const blocked: OperatorCheckoutSmokeBlockedArtifact = {
				schemaVersion: 1,
				benchmark: 'operator-checkout-smoke',
				collectedAt: new Date().toISOString(),
				completed: false,
				safety: {
					purchaseActions: 0,
					cartOrderPaymentRequests: providers.reduce((sum, provider) =>
						sum + provider.checkout.cartOrderPaymentRequests, 0),
					checkoutUrlsStored: 0,
					checkoutTokensStored: 0,
				},
				summary: { providers: samples.length, ready: providers.length, blocked: blockers.length },
				providers,
				blockers,
			}
			assertOperatorCheckoutSmokeBlockedArtifact(blocked)
			const encoded = JSON.stringify(blocked, null, 2)
			await writeAtomic(outputPath, `${encoded}\n`)
			await writeAtomic(reportPath, `# Anbieter-Checkout-Smoke\n\n` +
				`${providers.length} von ${samples.length} Anbieter-Checkouts live bereit.\n\n` +
				`Blockiert: ${blockers.map(blocker => `${blocker.providerId}: ${blocker.error}`).join('; ')}.\n\n` +
				`Kauf-, Warenkorb-, Bestell- oder Zahlungsaufrufe: 0.\n`)
			throw new Error(`${blockers.length} provider checkout smoke blocked`)
		}
		const artifact: OperatorCheckoutSmokeArtifact = {
			schemaVersion: 1,
			benchmark: 'operator-checkout-smoke',
			collectedAt: new Date().toISOString(),
			completed: true,
			safety: {
				purchaseActions: 0,
				cartOrderPaymentRequests: providers.reduce((sum, provider) =>
					sum + provider.checkout.cartOrderPaymentRequests, 0),
				checkoutUrlsStored: 0,
				checkoutTokensStored: 0,
			},
			summary: summarizeOperatorCheckoutSmoke(providers),
			providers,
		}
		assertOperatorCheckoutSmokeArtifact(artifact)
		await writeAtomic(outputPath, `${JSON.stringify(artifact, null, 2)}\n`)
		await writeAtomic(reportPath, operatorCheckoutSmokeMarkdown(artifact))
		process.stdout.write(`Wrote ${outputPath}\nWrote ${reportPath}\n`)
	} finally {
		await Promise.allSettled([androidHttp?.close(), harness?.close()])
		await rm(temporary, { recursive: true, force: true })
	}
}

void main().catch(error => {
	process.stderr.write(`${cleanError(error)}\n`)
	process.exitCode = 1
})
