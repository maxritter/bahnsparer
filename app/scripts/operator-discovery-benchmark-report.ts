import { createHash } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { basename, dirname, resolve } from 'node:path'
import {
	aggregateOperatorDiscovery, assertOperatorDiscoveryArtifact,
	type OperatorDiscoveryArtifact,
} from './operator-discovery-benchmark-lib.js'

interface DiscoveryConfig {
	version: number
	providers: Array<{
		id: string
		name: string
		role: 'operator' | 'journey-seller'
		target: number
		coverageLimitation: string
		routes: Array<{
			origin: { name: string }
			destination: { name: string }
			target: number
			days?: string[]
		}>
	}>
}

interface CohortProof {
	providerId: string
	sha256: string
	artifactConfigSha256: string
	usesCurrentGlobalConfig: boolean
}

const cohortHash = (value: unknown): string =>
	createHash('sha256').update(JSON.stringify(value)).digest('hex')

/** Publication needs every discovered trip to carry a complete price and an exact fare handoff. */
const allTripsPublishable = (artifact: OperatorDiscoveryArtifact): boolean => {
	const { completePricedTrips, exactFareHandoffTrips, independentlyDiscoveredTrips } = artifact.summary
	return completePricedTrips === independentlyDiscoveredTrips &&
		exactFareHandoffTrips === independentlyDiscoveredTrips
}

const argument = (name: string): string | null => {
	const index = process.argv.indexOf(name)
	return index >= 0 ? process.argv[index + 1] ?? null : null
}

const runArgument = argument('--run')
const outputArgument = argument('--output')

const main = async (): Promise<void> => {
	if (!runArgument || !outputArgument) {
		throw new Error('Usage: --run <provider artifact directory> --output <manifest.json>')
	}
	const appRoot = resolve(import.meta.dirname, '..')
	const repoRoot = resolve(appRoot, '..')
	const runDirectory = resolve(process.cwd(), runArgument)
	const outputPath = resolve(process.cwd(), outputArgument)
	const configPath = resolve(repoRoot, 'benchmarks/provider-discovery/config.json')
	const configText = await readFile(configPath, 'utf8')
	const config = JSON.parse(configText) as DiscoveryConfig
	if (config.version !== 1 || !Array.isArray(config.providers) || config.providers.length === 0) {
		throw new Error('Invalid discovery benchmark configuration')
	}
	const artifacts: OperatorDiscoveryArtifact[] = []
	const files: Array<{
		providerId: string
		path: string
		sha256: string
		artifactConfigSha256: string
	}> = []
	const cohorts: CohortProof[] = []
	const currentConfigSha256 = createHash('sha256').update(configText).digest('hex')
	for (const provider of config.providers) {
		const path = resolve(runDirectory, `${provider.id}.json`)
		const source = await readFile(path, 'utf8')
		const parsed = JSON.parse(source) as unknown
		assertOperatorDiscoveryArtifact(parsed)
		const expectedSamples = provider.routes.flatMap(route => (route.days ?? []).map(day =>
			`${route.origin.name} - ${route.destination.name}|${day}`)).sort()
		const actualSamples = parsed.observations.map(observation =>
			`${observation.corridor}|${observation.isoDay}`).sort()
		const currentCohort = {
			providerId: provider.id,
			providerName: provider.name,
			providerRole: provider.role,
			target: provider.target,
			coverageLimitation: provider.coverageLimitation,
			samples: expectedSamples,
		}
		const artifactCohort = {
			providerId: parsed.providerId,
			providerName: parsed.providerName,
			providerRole: parsed.providerRole,
			target: parsed.target,
			coverageLimitation: parsed.coverageLimitation,
			samples: actualSamples,
		}
		const matchesProvider = parsed.providerId === provider.id &&
			parsed.target === provider.target &&
			expectedSamples.length === provider.target
		const sameCohort = cohortHash(currentCohort) === cohortHash(artifactCohort)
		if (!parsed.completed || !matchesProvider || !sameCohort || !allTripsPublishable(parsed)) {
			throw new Error(`Provider artifact is not publication-ready: ${provider.id}`)
		}
		artifacts.push(parsed)
		cohorts.push({
			providerId: provider.id,
			sha256: cohortHash(currentCohort),
			artifactConfigSha256: parsed.configSha256,
			usesCurrentGlobalConfig: parsed.configSha256 === currentConfigSha256,
		})
		files.push({
			providerId: provider.id,
			path: `benchmarks/provider-discovery/runs/${basename(runDirectory)}/${provider.id}.json`,
			sha256: createHash('sha256').update(source).digest('hex'),
			artifactConfigSha256: parsed.configSha256,
		})
	}
	const manifest = {
		schemaVersion: 1,
		benchmark: 'independent-provider-discovery',
		generatedAt: new Date().toISOString(),
		run: basename(runDirectory),
		configPath: 'benchmarks/provider-discovery/config.json',
		configSha256: currentConfigSha256,
		provenance: {
			validation: 'normalized-provider-metadata-and-exact-route-date-samples',
			evidenceRewritten: false,
			artifactsUsingCurrentGlobalConfig: cohorts.filter(cohort => cohort.usesCurrentGlobalConfig).length,
			legacyArtifacts: cohorts.filter(cohort => !cohort.usesCurrentGlobalConfig).map(cohort => ({
				providerId: cohort.providerId,
				artifactConfigSha256: cohort.artifactConfigSha256,
				matchingCohortSha256: cohort.sha256,
			})),
		},
		safety: { readOnly: true, cartOrderPaymentCalls: 0, bookingPagesOpened: 0 },
		summary: aggregateOperatorDiscovery(artifacts),
		providers: artifacts.map((artifact, index) => ({
			providerId: artifact.providerId,
			providerName: artifact.providerName,
			providerRole: artifact.providerRole,
			coverageLimitation: artifact.coverageLimitation,
			summary: artifact.summary,
			requestCounts: artifact.requestCounts,
			cohortSha256: cohorts[index]?.sha256,
			artifactConfigSha256: artifact.configSha256,
			usesCurrentGlobalConfig: cohorts[index]?.usesCurrentGlobalConfig,
			samplesMatchCurrentCohort: true,
		})),
		files,
	}
	await mkdir(dirname(outputPath), { recursive: true })
	await writeFile(outputPath, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8')
	process.stdout.write(`Validated ${artifacts.length} providers and wrote ${outputPath}\n`)
}

void main().catch(error => {
	process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`)
	process.exitCode = 1
})
