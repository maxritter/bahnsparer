// Resumable state and the run lock of release-local.mjs: which phases a
// release has completed, and which source and build it is bound to.

import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { REPOSITORY, SITE, option, readJson, run } from './release-local-shell.mjs'

const BUILD_NUMBER = /^[1-9]\d*$/
const PHASES = new Set([
	'gates',
	'android',
	'ios',
	'desktop',
	'stores',
	'public-release',
	'website',
	'source-release',
	'readback',
])

const readState = async statePath => {
	try {
		return JSON.parse(await readFile(statePath, 'utf8'))
	} catch (error) {
		if (error && typeof error === 'object' && error.code === 'ENOENT') {
			return null
		}
		throw error
	}
}

export const saveState = (statePath, state) =>
	writeFile(statePath, `${JSON.stringify(state, null, 2)}\n`, { mode: 0o600 })

const processIsRunning = pid => {
	if (!Number.isSafeInteger(pid) || pid <= 0) {
		return false
	}
	try {
		process.kill(pid, 0)
		return true
	} catch (error) {
		return !(error && typeof error === 'object' && error.code === 'ESRCH')
	}
}

const readLockOwner = async lockPath => {
	try {
		return JSON.parse(await readFile(join(lockPath, 'owner.json'), 'utf8'))
	} catch {
		return null
	}
}

export const acquireLock = async (lockPath, resume) => {
	try {
		await mkdir(lockPath)
	} catch {
		const owner = await readLockOwner(lockPath)
		if (!resume || processIsRunning(owner?.pid)) {
			throw new Error(`Another local release owns ${lockPath}`)
		}
		await rm(lockPath, { recursive: true, force: true })
		await mkdir(lockPath)
	}
	const owner = { pid: process.pid, startedAt: new Date().toISOString() }
	await writeFile(join(lockPath, 'owner.json'), `${JSON.stringify(owner, null, 2)}\n`, { mode: 0o600 })
}

const assertNotYetReleased = (version, releaseTag) => {
	const publicRelease = run('gh', [
		'release', 'view', releaseTag, '--repo', REPOSITORY,
	], { capture: true, allowFailure: true })
	const sourceTag = run('git', ['rev-parse', '-q', '--verify', `refs/tags/v${version}`], {
		capture: true,
		allowFailure: true,
	})
	if (publicRelease.status === 0 || sourceTag.status === 0) {
		throw new Error(`${version} already exists; pass --replace only for an intentional repair`)
	}
}

const resolveBuildNumber = async (state, args) => {
	const publishedBuild = await readJson(join(SITE, 'src', 'data', 'android-release.json'))
	const requestedBuild = option(args, '--build-number')
	const derivedBuild = requestedBuild ? Number(requestedBuild) : Number(publishedBuild.versionCode) + 1
	const buildNumber = state?.buildNumber ?? derivedBuild
	if (state && requestedBuild && Number(requestedBuild) !== state.buildNumber) {
		throw new Error(`Local release state already owns build number ${state.buildNumber}`)
	}
	if (!BUILD_NUMBER.test(String(buildNumber))) {
		throw new Error(`Invalid build number: ${buildNumber}`)
	}
	return buildNumber
}

const assertSourceAncestor = (sourceCommit, currentHead) => {
	const ancestor = run('git', ['merge-base', '--is-ancestor', sourceCommit, currentHead], {
		allowFailure: true,
	})
	if (ancestor.status !== 0) {
		throw new Error(`Local release source ${sourceCommit} is not an ancestor of ${currentHead}`)
	}
}

const matchesIdentity = (state, identity) =>
	state.version === identity.version && state.buildNumber === identity.buildNumber &&
	state.releaseTag === identity.releaseTag && state.sourceCommit === identity.sourceCommit

/** The release state to continue, created on a fresh run and checked on a resumed one. */
export const loadReleaseState = async ({ statePath, cli }) => {
	const { version, releaseTag, resume, replace, args } = cli
	const stored = await readState(statePath)
	if (stored && !resume) {
		throw new Error(`${statePath} exists; pass --resume or remove the explicit version directory`)
	}
	if (!stored && !replace) {
		assertNotYetReleased(version, releaseTag)
	}
	const buildNumber = await resolveBuildNumber(stored, args)
	const currentHead = run('git', ['rev-parse', 'HEAD'], { capture: true }).stdout
	const sourceCommit = stored?.sourceCommit ?? currentHead
	if (stored) {
		assertSourceAncestor(sourceCommit, currentHead)
	}
	const identity = { version, buildNumber, releaseTag, sourceCommit }
	const state = stored ?? { schemaVersion: 1, ...identity, completed: [] }
	if (!matchesIdentity(state, identity)) {
		throw new Error('Local release state belongs to another source or build identity')
	}
	return { state, currentHead }
}

/** Runs each phase once; a resumed release skips the phases its state records. */
export const phaseRunner = (state, statePath) => async (name, action) => {
	if (!PHASES.has(name)) {
		throw new Error(`Unknown release phase ${name}`)
	}
	if (state.completed.includes(name)) {
		console.log(`✓ ${name} already complete`)
		return
	}
	console.log(`\n## ${name}`)
	await action()
	state.completed.push(name)
	await saveState(statePath, state)
}
