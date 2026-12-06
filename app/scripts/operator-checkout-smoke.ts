import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { OperatorProvider, OperatorRoute } from '../src/lib/operators.js'
import { createDbApi } from '../src/lib/db-api.js'
import { createProviderCheckoutInfrastructure } from '../src/lib/provider-checkout.js'
import { defaultFareOptions, type Station, type Transport } from '../src/lib/types.js'
import {
	createAndroidCapacitorHttpTransport, type AndroidHttpTransportBridge,
} from './provider-benchmark-android-http-client.js'
import {
	ACTIVE_OPERATOR_CHECKOUT_SMOKE_PROVIDER_IDS, type OperatorCheckoutSmokeProviderId,
	type OperatorCheckoutSmokeProviderResult,
} from './operator-checkout-smoke-lib.js'
import { pinnedSampleDay, upcomingSampleDay } from './operator-checkout-smoke-day.js'
import {
	writeBlockedArtifact, writeCompleteArtifact, type CheckoutBlocker,
} from './operator-checkout-smoke-artifacts.js'
import {
	createOperatorCheckoutElectronHarness, type OperatorCheckoutElectronHarness,
} from './operator-checkout-smoke-electron.js'
import {
	argument, cleanError, createStationHydrator, curlTransport,
} from './operator-checkout-smoke-live.js'
import {
	ADULT_TRAVELLER, providerFor, required, selectedTrip, tracing, type CheckoutInfrastructure, type CheckoutSmokeSample,
} from './operator-checkout-smoke-providers.js'

const TUESDAY = 2
const FRIDAY = 5
// `--day YYYY-MM-DD` pins every sample; otherwise the samples keep their
// weekdays (Tuesday; Friday for European Sleeper) three weeks ahead.
const pinnedArgument = argument('--day')
const pinnedDay = pinnedArgument === null ? null : pinnedSampleDay(pinnedArgument)
const SAMPLE_DAY = pinnedDay ?? upcomingSampleDay(TUESDAY)
const SLEEPER_DAY = pinnedDay ?? upcomingSampleDay(FRIDAY)

/** A configured DB station whose id is also its EVA number. */
const dbStation = (id: string, name: string): Station => ({ id, extId: id, name })

const SAMPLES: readonly CheckoutSmokeSample[] = [{
	providerId: 'mav', providerName: 'M\u00c1V',
	origin: dbStation('8000261', 'M\u00fcnchen Hbf'),
	destination: dbStation('5500003', 'Budapest-Keleti'),
	isoDay: SAMPLE_DAY,
}, {
	providerId: 'cd', providerName: '\u010cD',
	origin: dbStation('8011160', 'Berlin Hbf'),
	destination: dbStation('5400014', 'Praha hl.n.'),
	isoDay: SAMPLE_DAY,
}, {
	providerId: 'european-sleeper', providerName: 'European Sleeper',
	origin: dbStation('8000147', 'Hamburg-Harburg'),
	destination: dbStation('8800004', 'Bruxelles Midi'),
	isoDay: SLEEPER_DAY,
}, {
	providerId: 'snalltaget', providerName: 'Sn\u00e4llt\u00e5get',
	origin: dbStation('8011160', 'Berlin Hbf'),
	destination: dbStation('7400002', 'Stockholm Central'),
	isoDay: SAMPLE_DAY,
}, {
	providerId: 'pkp', providerName: 'PKP Intercity',
	// PKP's own search lists the Warsaw EC trains from Berlin Hbf; from
	// Gesundbrunnen every offer answered "no offers" (error 254) in December 2026.
	origin: dbStation('8011160', 'Berlin Hbf'),
	destination: dbStation('5100065', 'Warszawa Centralna'),
	isoDay: SAMPLE_DAY,
}]

const scriptDirectory = dirname(fileURLToPath(import.meta.url))
const appRoot = resolve(scriptDirectory, '..')

const androidProviderDevice = argument('--android-provider-device')
const onlyProvider = argument('--only-provider') as OperatorCheckoutSmokeProviderId | null
const providerTimeoutArgument = argument('--provider-timeout-ms')
const outputPath = resolve(process.cwd(), argument('--output') ??
	'../benchmarks/provider-discovery/checkout-smoke.json')
const reportPath = resolve(process.cwd(), argument('--report') ??
	'../benchmarks/provider-discovery/checkout-smoke.md')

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
		if (timer !== null) {
			clearTimeout(timer)
		}
	}
}

const smokeProvider = async (
	sample: CheckoutSmokeSample,
	provider: OperatorProvider,
	harness: OperatorCheckoutElectronHarness,
	runtime: NonNullable<ReturnType<typeof createProviderCheckoutInfrastructure>['runtime']>,
): Promise<OperatorCheckoutSmokeProviderResult> => {
	harness.tracker.suspend()
	const options = defaultFareOptions()
	options.travellers = [{ ...ADULT_TRAVELLER }]
	const route = provider.serves(sample.origin, sample.destination) as OperatorRoute | null
	if (!route) {
		throw new Error(`Configured route is not served by ${sample.providerId}`)
	}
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
		if (openedId) {
			await harness.client.close({ id: openedId }).catch(() => undefined)
		}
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
	if (!runtimeOpened) {
		throw new Error(`${sample.providerId} checkout failed: ${runtimeError ?? 'unknown'}`)
	}
	return result
}

const selectSamples = (): CheckoutSmokeSample[] => {
	if (onlyProvider && !SAMPLES.some(sample => sample.providerId === onlyProvider)) {
		throw new Error(`Unknown --only-provider ${onlyProvider}`)
	}
	if (onlyProvider) {
		return SAMPLES.filter(sample => sample.providerId === onlyProvider)
	}
	return SAMPLES.filter(sample => ACTIVE_OPERATOR_CHECKOUT_SMOKE_PROVIDER_IDS.includes(sample.providerId))
}

interface SmokeSession {
	harness: OperatorCheckoutElectronHarness
	infrastructure: CheckoutInfrastructure
	runtime: NonNullable<CheckoutInfrastructure['runtime']>
	transport: Transport
	hydrateStation: (configured: Station) => Promise<Station>
}

const smokeSample = async (session: SmokeSession, sample: CheckoutSmokeSample): Promise<OperatorCheckoutSmokeProviderResult> => {
	const hydratedSample = {
		...sample,
		origin: await session.hydrateStation(sample.origin),
		destination: await session.hydrateStation(sample.destination),
	}
	const provider = await providerFor(
		hydratedSample, session.transport, session.harness.client, session.infrastructure,
	)
	return withProviderDeadline(
		sample.providerId,
		smokeProvider(hydratedSample, provider, session.harness, session.runtime),
	)
}

/**
 * Smokes every sample in order. A failure becomes a blocker, except in a
 * single-provider run, where it is rethrown.
 */
const smokeSamples = async (
	session: SmokeSession,
	samples: readonly CheckoutSmokeSample[],
	prepareSample: (sample: CheckoutSmokeSample) => Promise<void>,
): Promise<{ providers: OperatorCheckoutSmokeProviderResult[], blockers: CheckoutBlocker[] }> => {
	const providers: OperatorCheckoutSmokeProviderResult[] = []
	const blockers: CheckoutBlocker[] = []
	for (const sample of samples) {
		await prepareSample(sample)
		try {
			providers.push(await smokeSample(session, sample))
			process.stdout.write(`[${providers.length}/${samples.length}] ${sample.providerId}: ready\n`)
		} catch (error) {
			if (onlyProvider) {
				throw error
			}
			blockers.push({
				providerId: sample.providerId,
				stage: 'discovery-or-checkout',
				error: cleanError(error),
			})
			process.stdout.write(`[${providers.length + blockers.length}/${samples.length}] ` +
				`${sample.providerId}: blocked\n`)
		}
	}
	return { providers, blockers }
}

const main = async (): Promise<void> => {
	const samples = selectSamples()
	const androidSerial = androidProviderDevice
	if (!androidSerial && samples.some(sample => sample.providerId === 'pkp')) {
		throw new Error('--android-provider-device is required for PKP discovery')
	}
	const temporary = await mkdtemp(join(tmpdir(), 'bahnsparer-operator-checkout-live-'))
	let harness: OperatorCheckoutElectronHarness | null = null
	const android: { http: AndroidHttpTransportBridge | null } = { http: null }
	try {
		harness = await createOperatorCheckoutElectronHarness(appRoot)
		const infrastructure = createProviderCheckoutInfrastructure(harness.client)
		const direct = curlTransport(join(temporary, 'cookies.txt'))
		const session: SmokeSession = {
			harness,
			infrastructure,
			runtime: required(infrastructure.runtime, 'Provider checkout runtime'),
			transport: request => {
				if (new URL(request.url).hostname === 'api-gateway.intercity.pl') {
					return required(android.http, 'Android PKP transport').transport(request)
				}
				return direct(request)
			},
			// Hydrated through the app's own Electron transport: only int.bahn.de's
			// answer carries the `@i=` station codes the MAV and CD route gates read,
			// and its bot manager can refuse curl with 403 OPS_BLOCKED.
			hydrateStation: createStationHydrator(createDbApi({ transport: harness.dbTransport, retries: 0 })),
		}
		const prepareSample = async (sample: CheckoutSmokeSample): Promise<void> => {
			if (sample.providerId === 'pkp' && !android.http) {
				android.http = await createAndroidCapacitorHttpTransport({
					serial: required(androidSerial, 'Android provider device'),
					trace: tracing(),
				})
			}
		}
		const { providers, blockers } = await smokeSamples(session, samples, prepareSample)
		if (onlyProvider) {
			return
		}
		if (blockers.length > 0) {
			await writeBlockedArtifact({ outputPath, reportPath }, samples, providers, blockers)
			throw new Error(`${blockers.length} provider checkout smoke blocked`)
		}
		await writeCompleteArtifact({ outputPath, reportPath }, providers)
	} finally {
		await Promise.allSettled([android.http?.close(), harness?.close()])
		await rm(temporary, { recursive: true, force: true })
	}
}

void main().catch(error => {
	process.stderr.write(`${cleanError(error)}\n`)
	process.exitCode = 1
})
