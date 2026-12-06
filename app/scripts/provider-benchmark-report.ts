import { createHash } from 'node:crypto'
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import {
	buildProviderBenchmarkPublication, parseProviderBenchmarkCheckpoint,
	validateProviderBenchmarkPublicationCohorts, type ProviderBenchmarkPublicationConfig,
} from './provider-benchmark-report-lib.js'

interface Manifest { artifacts: Array<{ path: string }> }

const appRoot = resolve(import.meta.dirname, '..')
const repoRoot = resolve(appRoot, '..')
const manifestPath = resolve(repoRoot, 'benchmarks/provider-savings/publish.json')
const configPath = resolve(repoRoot, 'benchmarks/provider-savings/config.json')
const rawOutput = resolve(repoRoot, 'benchmarks/provider-savings/publication.json')
const summaryOutput = resolve(repoRoot, 'site/src/data/provider-savings-benchmark.json')

const atomicJson = async (path: string, value: unknown): Promise<void> => {
	await mkdir(dirname(path), { recursive: true })
	const temporary = `${path}.tmp`
	await writeFile(temporary, `${JSON.stringify(value, null, 2)}\n`, 'utf8')
	await rename(temporary, path)
}

const manifest = JSON.parse(await readFile(manifestPath, 'utf8')) as Manifest
if (!Array.isArray(manifest.artifacts) || manifest.artifacts.length === 0) {
	throw new Error('Provider benchmark publish manifest is empty')
}
const artifacts = await Promise.all(manifest.artifacts.map(async item => {
	const absolute = resolve(repoRoot, item.path)
	if (!absolute.startsWith(`${repoRoot}/`)) {
		throw new Error('Benchmark artifact escapes repository')
	}
	const source = await readFile(absolute, 'utf8')
	return {
		path: item.path,
		sha256: createHash('sha256').update(source).digest('hex'),
		checkpoint: parseProviderBenchmarkCheckpoint(JSON.parse(source) as unknown),
	}
}))
const configText = await readFile(configPath, 'utf8')
const configSha256 = createHash('sha256').update(configText).digest('hex')
validateProviderBenchmarkPublicationCohorts(
	JSON.parse(configText) as ProviderBenchmarkPublicationConfig,
	configSha256,
	artifacts.map(artifact => artifact.checkpoint),
)
const data = buildProviderBenchmarkPublication(artifacts)
const dataSha256 = createHash('sha256').update(JSON.stringify(data)).digest('hex')
await atomicJson(rawOutput, { dataSha256, data })
await atomicJson(summaryOutput, {
	schemaVersion: data.schemaVersion,
	collectedAt: data.collectedAt,
	configSha256: data.configSha256,
	dataSha256,
	sampleWindow: data.sampleWindow,
	sources: data.sources,
	summary: data.summary,
	strictSummary: data.strictSummary,
})
