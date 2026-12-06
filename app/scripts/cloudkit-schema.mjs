import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const TEAM_ID = process.env.CLOUDKIT_TEAM_ID ?? 'T9RHL46525'
const CONTAINER_ID = process.env.CLOUDKIT_CONTAINER_ID ?? 'iCloud.de.bahnsparer.app'
const DEVELOPER_DIR = process.env.DEVELOPER_DIR ?? '/Applications/Xcode.app/Contents/Developer'
const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url))
const SCHEMA_PATH = join(SCRIPT_DIR, '..', 'ios', 'cloudkit', 'schema.ckdb')

const fail = (message) => {
	console.error(message)
	process.exit(1)
}

const assertSchema = (schema, environment) => {
	if (!/RECORD TYPE SyncItem\s*\(/.test(schema)) {
		fail(`${environment} schema is missing record type SyncItem`)
	}
	if (!/envelope\s+ENCRYPTED\s+BYTES\b/.test(schema)) {
		fail(`${environment} schema is missing encrypted field SyncItem.envelope`)
	}
	if (!/"___recordID"\s+REFERENCE\s+QUERYABLE\b/.test(schema)) {
		fail(`${environment} schema is missing the queryable SyncItem record ID`)
	}
	if (/envelope\s+ENCRYPTED\s+BYTES\s+(?:QUERYABLE|SORTABLE|SEARCHABLE)\b/.test(schema)) {
		fail(`${environment} schema indexes encrypted field SyncItem.envelope`)
	}
}

const runCktool = (args) => {
	const result = spawnSync('xcrun', ['cktool', ...args], {
		stdio: 'inherit',
		env: { ...process.env, DEVELOPER_DIR },
	})
	if (result.error) {
		fail(`Unable to start cktool: ${result.error.message}`)
	}
	if (result.status !== 0) {
		process.exit(result.status ?? 1)
	}
}

const commonArgs = ['--team-id', TEAM_ID, '--container-id', CONTAINER_ID]

const checkLocal = () => {
	assertSchema(readFileSync(SCHEMA_PATH, 'utf8'), 'Local')
	console.log(`CloudKit schema is valid for ${CONTAINER_ID}`)
}

const applyDevelopment = () => {
	checkLocal()
	runCktool([
		'validate-schema',
		...commonArgs,
		'--environment', 'development',
		'--file', SCHEMA_PATH,
	])
	runCktool([
		'import-schema',
		...commonArgs,
		'--environment', 'development',
		'--validate',
		'--file', SCHEMA_PATH,
	])
}

const verifyProduction = () => {
	const temporaryDirectory = mkdtempSync(join(tmpdir(), 'bahnsparer-cloudkit-'))
	const productionSchema = join(temporaryDirectory, 'production.ckdb')
	try {
		runCktool([
			'export-schema',
			...commonArgs,
			'--environment', 'production',
			'--output-file', productionSchema,
		])
		assertSchema(readFileSync(productionSchema, 'utf8'), 'Production')
		console.log(`Production CloudKit schema is ready for ${CONTAINER_ID}`)
	} finally {
		rmSync(temporaryDirectory, { recursive: true, force: true })
	}
}

const usage = () => {
	console.log('usage: node scripts/cloudkit-schema.mjs <command>')
	console.log('')
	console.log('commands:')
	console.log('  check-local        Check the versioned schema without network access')
	console.log('  apply-development  Validate and import the schema into Development')
	console.log('  verify-production  Export and verify the deployed Production schema')
}

switch (process.argv[2]) {
	case 'check-local':
		checkLocal()
		break
	case 'apply-development':
		applyDevelopment()
		break
	case 'verify-production':
		verifyProduction()
		break
	default:
		usage()
		process.exitCode = 1
}
