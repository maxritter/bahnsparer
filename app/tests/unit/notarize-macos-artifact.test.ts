import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { notarizeMacosArtifact, type NotarytoolRunner } from '../../scripts/notarize-macos-artifact.mjs'

const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../../..')
const submissionId = '12345678-1234-1234-1234-123456789abc'
const temporaryDirectories: string[] = []

const createCredentials = async () => {
	const directory = await mkdtemp(join(tmpdir(), 'bahnsparer-notary-state-'))
	temporaryDirectories.push(directory)
	const artifact = join(directory, 'Bahnsparer-1.10.0-mac-universal.dmg')
	await writeFile(artifact, 'signed dmg fixture')
	return {
		artifact,
		statePath: join(directory, 'macos-notary-state.json'),
		keyPath: '/tmp/AuthKey.p8',
		keyId: 'ABCDEFGHIJ',
		issuerId: '87654321-4321-4321-4321-cba987654321',
	}
}

afterEach(async () => {
	await Promise.all(temporaryDirectories.splice(0).map(directory => rm(directory, {
		recursive: true,
		force: true,
	})))
})

describe('direct macOS notarization', () => {
	it('submits once, persists the ID and resumes it through status timeouts', async () => {
		const credentials = await createCredentials()
		const results = [
			{ exitCode: 0, stdout: JSON.stringify({ id: submissionId, message: 'Successfully uploaded file' }), stderr: '' },
			{ exitCode: 1, stdout: '', stderr: 'status request timed out' },
			{ exitCode: 0, stdout: JSON.stringify({ id: submissionId, status: 'In Progress' }), stderr: '' },
			{ exitCode: 0, stdout: JSON.stringify({ id: submissionId, status: 'Accepted' }), stderr: '' },
		]
		const calls: string[][] = []
		const runNotarytool = vi.fn(async (args: string[]) => {
			calls.push(args)
			const result = results.shift()
			if (!result) throw new Error('Unexpected notarytool call')
			return result
		})
		const sleep = vi.fn(async () => {})

		await expect(notarizeMacosArtifact({
			...credentials,
			maxAttempts: 3,
			pollIntervalMs: 1,
			runNotarytool,
			sleep,
			log: () => {},
		})).resolves.toEqual({ id: submissionId, status: 'Accepted' })

		expect(calls.filter(([command]) => command === 'submit')).toHaveLength(1)
		expect(calls.filter(([command]) => command === 'info')).toHaveLength(3)
		expect(calls[0]).toContain('--no-progress')
		for (const args of calls.filter(([command]) => command === 'info')) {
			expect(args[1]).toBe(submissionId)
			expect(args).not.toContain('--no-progress')
		}
		expect(sleep).toHaveBeenCalledTimes(2)
		const state = JSON.parse(await readFile(credentials.statePath, 'utf8'))
		expect(state).toEqual({
			schemaVersion: 1,
			submissionId,
			artifact: {
				file: 'Bahnsparer-1.10.0-mac-universal.dmg',
				sha512: createHash('sha512').update('signed dmg fixture').digest('base64'),
				size: 18,
			},
		})
	})

	it('resumes a persisted submission for unchanged artifact bytes without submitting again', async () => {
		const credentials = await createCredentials()
		const firstRun = vi.fn(async () => ({
			exitCode: 0,
			stdout: JSON.stringify({ id: submissionId, status: 'Accepted' }),
			stderr: '',
		}))
		await notarizeMacosArtifact({ ...credentials, runNotarytool: firstRun, log: () => {} })

		const resumedRun = vi.fn(async (args: string[]) => {
			if (args[0] === 'submit') throw new Error('must not resubmit unchanged bytes')
			return { exitCode: 0, stdout: JSON.stringify({ id: submissionId, status: 'Accepted' }), stderr: '' }
		})
		await expect(notarizeMacosArtifact({
			...credentials,
			maxAttempts: 1,
			runNotarytool: resumedRun,
			log: () => {},
		})).resolves.toEqual({ id: submissionId, status: 'Accepted' })
		expect(resumedRun).toHaveBeenCalledTimes(1)
		expect(resumedRun.mock.calls[0][0][0]).toBe('info')
	})

	it('checkpoints a submission before polling and requires that checkpoint to resume', async () => {
		const credentials = await createCredentials()
		const submitRun = vi.fn<NotarytoolRunner>(async () => ({
			exitCode: 0,
			stdout: JSON.stringify({ id: submissionId, status: 'Uploaded' }),
			stderr: '',
		}))

		await expect(notarizeMacosArtifact({
			...credentials,
			submitOnly: true,
			runNotarytool: submitRun,
			log: () => {},
		})).resolves.toEqual({ id: submissionId, status: 'Uploaded' })
		expect(submitRun).toHaveBeenCalledTimes(1)
		expect(submitRun.mock.calls[0][0][0]).toBe('submit')
		expect(JSON.parse(await readFile(credentials.statePath, 'utf8')).submissionId).toBe(submissionId)

		const resumeRun = vi.fn(async (args: string[]) => {
			if (args[0] === 'submit') throw new Error('a checkpointed identity must not be resubmitted')
			return { exitCode: 0, stdout: JSON.stringify({ id: submissionId, status: 'Accepted' }), stderr: '' }
		})
		await expect(notarizeMacosArtifact({
			...credentials,
			requireRecoveryState: true,
			maxAttempts: 1,
			runNotarytool: resumeRun,
			log: () => {},
		})).resolves.toEqual({ id: submissionId, status: 'Accepted' })
		expect(resumeRun).toHaveBeenCalledTimes(1)
		expect(resumeRun.mock.calls[0][0][0]).toBe('info')
	})

	it('refuses a resume-only poll without a checkpointed submission', async () => {
		const credentials = await createCredentials()
		const runNotarytool = vi.fn(async () => {
			throw new Error('notarytool must not run without a recovery state')
		})

		await expect(notarizeMacosArtifact({
			...credentials,
			requireRecoveryState: true,
			runNotarytool,
			log: () => {},
		})).rejects.toThrow('Notary recovery state is required before polling')
		expect(runNotarytool).not.toHaveBeenCalled()
	})

	it('fails closed instead of resubmitting after recovered artifact bytes change', async () => {
		const credentials = await createCredentials()
		const firstRun = vi.fn(async () => ({
			exitCode: 0,
			stdout: JSON.stringify({ id: submissionId, status: 'Accepted' }),
			stderr: '',
		}))
		await notarizeMacosArtifact({ ...credentials, runNotarytool: firstRun, log: () => {} })
		await writeFile(credentials.artifact, 'different signed dmg fixture')
		const replacementRun = vi.fn(async () => {
			throw new Error('notarytool must not run for mismatched recovery state')
		})

		await expect(notarizeMacosArtifact({
			...credentials,
			runNotarytool: replacementRun,
			log: () => {},
		})).rejects.toThrow(`Notary recovery state for submission ${submissionId} does not match the exact`)

		expect(replacementRun).not.toHaveBeenCalled()
		expect(JSON.parse(await readFile(credentials.statePath, 'utf8')).submissionId).toBe(submissionId)
	})

	it('treats an uploaded submit status as non-terminal and polls its ID', async () => {
		const credentials = await createCredentials()
		const runNotarytool = vi.fn(async (args: string[]) => args[0] === 'submit'
			? { exitCode: 0, stdout: JSON.stringify({ id: submissionId, status: 'Uploaded' }), stderr: '' }
			: { exitCode: 0, stdout: JSON.stringify({ id: submissionId, status: 'Accepted' }), stderr: '' })

		await expect(notarizeMacosArtifact({
			...credentials,
			maxAttempts: 1,
			pollIntervalMs: 0,
			runNotarytool,
			sleep: async () => {},
			log: () => {},
		})).resolves.toEqual({ id: submissionId, status: 'Accepted' })
		expect(runNotarytool).toHaveBeenCalledTimes(2)
	})

	it('fails with the reusable submission ID after bounded polling', async () => {
		const credentials = await createCredentials()
		const runNotarytool = vi.fn(async (args: string[]) => args[0] === 'submit'
			? { exitCode: 0, stdout: JSON.stringify({ id: submissionId, status: 'In Progress' }), stderr: '' }
			: { exitCode: 1, stdout: '', stderr: 'temporary status timeout' })

		await expect(notarizeMacosArtifact({
			...credentials,
			maxAttempts: 2,
			pollIntervalMs: 0,
			runNotarytool,
			sleep: async () => {},
			log: () => {},
		})).rejects.toThrow(`Notary submission ${submissionId} did not reach Accepted after 2 status checks`)
		expect(runNotarytool.mock.calls.filter(([args]) => args[0] === 'submit')).toHaveLength(1)
		expect(JSON.parse(await readFile(credentials.statePath, 'utf8')).submissionId).toBe(submissionId)
	})

	it.each([
		'HTTP status code: 400 Bad Request',
		'HTTP status code: 401 Unauthorized',
		'HTTP status code: 403 Forbidden',
		'HTTP status code: 404 Not Found',
	])('fails fast on deterministic info failure: %s', async stderr => {
		const credentials = await createCredentials()
		const runNotarytool = vi.fn(async (args: string[]) => args[0] === 'submit'
			? { exitCode: 0, stdout: JSON.stringify({ id: submissionId, status: 'In Progress' }), stderr: '' }
			: { exitCode: 1, stdout: '', stderr })
		const sleep = vi.fn(async () => {})

		await expect(notarizeMacosArtifact({
			...credentials,
			maxAttempts: 80,
			runNotarytool,
			sleep,
			log: () => {},
		})).rejects.toThrow(`Notary submission ${submissionId} status check failed permanently`)
		expect(runNotarytool).toHaveBeenCalledTimes(2)
		expect(sleep).not.toHaveBeenCalled()
	})

	it.each([408, 425, 429, 503])('retries allowlisted transient HTTP %s responses', async statusCode => {
		const credentials = await createCredentials()
		const results = [
			{ exitCode: 0, stdout: JSON.stringify({ id: submissionId, status: 'In Progress' }), stderr: '' },
			{ exitCode: 1, stdout: '', stderr: `HTTP status code: ${statusCode}` },
			{ exitCode: 0, stdout: JSON.stringify({ id: submissionId, status: 'Accepted' }), stderr: '' },
		]
		const runNotarytool = vi.fn(async () => {
			const result = results.shift()
			if (!result) throw new Error('Unexpected notarytool call')
			return result
		})

		await expect(notarizeMacosArtifact({
			...credentials,
			maxAttempts: 2,
			pollIntervalMs: 0,
			runNotarytool,
			sleep: async () => {},
			log: () => {},
		})).resolves.toEqual({ id: submissionId, status: 'Accepted' })
		expect(runNotarytool).toHaveBeenCalledTimes(3)
	})

	it('fails fast with the submission ID on malformed info JSON', async () => {
		const credentials = await createCredentials()
		const runNotarytool = vi.fn(async (args: string[]) => args[0] === 'submit'
			? { exitCode: 0, stdout: JSON.stringify({ id: submissionId, status: 'In Progress' }), stderr: '' }
			: { exitCode: 0, stdout: 'not json', stderr: '' })

		await expect(notarizeMacosArtifact({
			...credentials,
			maxAttempts: 80,
			runNotarytool,
			log: () => {},
		})).rejects.toThrow(`Notary submission ${submissionId} status response was invalid`)
		expect(runNotarytool).toHaveBeenCalledTimes(2)
	})

	it('does not staple a rejected submission', async () => {
		const credentials = await createCredentials()
		const runNotarytool = vi.fn(async (args: string[]) => args[0] === 'submit'
			? { exitCode: 0, stdout: JSON.stringify({ id: submissionId, status: 'In Progress' }), stderr: '' }
			: { exitCode: 0, stdout: JSON.stringify({ id: submissionId, status: 'Invalid' }), stderr: '' })

		await expect(notarizeMacosArtifact({
			...credentials,
			maxAttempts: 1,
			pollIntervalMs: 0,
			runNotarytool,
			sleep: async () => {},
			log: () => {},
		})).rejects.toThrow(`Notary submission ${submissionId} finished with status Invalid`)
	})

	// release.yml is local-only (gitignored), so a hosted checkout has just the desktop workflow.
	it.skipIf(!['release-desktop.yml', 'release.yml'].every(name =>
		existsSync(resolve(repositoryRoot, '.github/workflows', name))))(
		'recovers and retains one exact same-run DMG notarization bundle', async () => {
		const [workflow, releaseWorkflow] = await Promise.all([
			readFile(resolve(repositoryRoot, '.github/workflows/release-desktop.yml'), 'utf8'),
			readFile(resolve(repositoryRoot, '.github/workflows/release.yml'), 'utf8'),
		])
		const desktopCaller = releaseWorkflow.slice(
			releaseWorkflow.indexOf('  desktop:\n'),
			releaseWorkflow.indexOf('  site-verify:\n'),
		)
		const recoverySteps = workflow.slice(
			workflow.indexOf('- name: Locate prior DMG notarization recovery bundle'),
			workflow.indexOf('- name: Verify signing state and start DMG notarization'),
		)
		const artifactStep = workflow.slice(
			workflow.indexOf('- name: Verify signing state and start DMG notarization'),
			workflow.indexOf('- name: Upload macOS package'),
		)
		const submit = artifactStep.indexOf('node scripts/notarize-macos-artifact.mjs "$SOURCE_DMG" --submit-only')
		const checkpoint = artifactStep.indexOf('name: Checkpoint DMG notarization identity and exact bytes')
		const resume = artifactStep.indexOf('node scripts/notarize-macos-artifact.mjs "$ARTIFACT" --resume-only')
		const staple = artifactStep.indexOf('xcrun stapler staple "$ARTIFACT"')

		expect(workflow).toContain('actions: read')
		expect(desktopCaller).toContain('actions: read')
		expect(recoverySteps).toContain('RUN_ID: ${{ github.run_id }}')
		expect(recoverySteps).toContain('ARTIFACT_NAME: desktop-macos-notary-recovery')
		expect(recoverySteps).toContain('actions/runs/$RUN_ID/artifacts')
		expect(recoverySteps).toContain('name: desktop-macos-notary-recovery')
		expect(recoverySteps).toContain('run-id: ${{ github.run_id }}')
		expect(recoverySteps).toContain('github-token: ${{ github.token }}')
		expect(recoverySteps).not.toContain('continue-on-error')
		expect(artifactStep).toContain('NOTARY_STATE_PATH: desktop-release/notary-recovery/macos-notary-state.json')
		expect(artifactStep).toContain('cp "$RECOVERY_DMG" "$SOURCE_DMG"')
		expect(artifactStep).toContain('if [ "$RECOVERED_DMG" = \'false\' ]; then')
		expect(artifactStep).toContain('cp "$SOURCE_DMG" "$RECOVERY_DMG"')
		expect(artifactStep).toContain('The DMG notarization recovery bundle must contain both the state and exact signed DMG')
		expect(artifactStep).toContain('name: Retain DMG notarization recovery bundle after failure')
		expect(artifactStep).toContain('id: notary_checkpoint')
		expect(artifactStep.match(/steps\.notary_checkpoint\.outcome != 'success'/g)).toHaveLength(2)
		expect(artifactStep).toContain('app/desktop-release/notary-recovery/macos-notary-state.json')
		expect(artifactStep).toContain('app/desktop-release/notary-recovery/Bahnsparer-${{ inputs.version }}-mac-universal.dmg')
		expect(artifactStep).toContain('if-no-files-found: error')
		expect(submit).toBeGreaterThan(-1)
		expect(checkpoint).toBeGreaterThan(submit)
		expect(resume).toBeGreaterThan(checkpoint)
		expect(staple).toBeGreaterThan(resume)
		expect(artifactStep).not.toContain('xcrun notarytool submit "$SOURCE_DMG"')
	})

	it.skipIf(!existsSync(resolve(repositoryRoot, '.github/workflows/release.yml')))(
		'keeps the notary recovery DMG out of the public download merge', async () => {
		const releaseWorkflow = await readFile(
			resolve(repositoryRoot, '.github/workflows/release.yml'),
			'utf8',
		)
		const publicDownloads = releaseWorkflow.slice(
			releaseWorkflow.indexOf('  desktop-release:\n'),
			releaseWorkflow.indexOf('  publish:\n'),
		)

		expect(publicDownloads).toContain('name: desktop-macos')
		expect(publicDownloads).toContain('name: desktop-windows')
		expect(publicDownloads).toContain('name: desktop-linux')
		expect(publicDownloads).toContain(
			'name: Re-verify downloaded desktop updater metadata',
		)
		expect(publicDownloads).toContain('verify-desktop-update-metadata.mjs')
		expect(publicDownloads).toContain('latest-mac.yml')
		expect(publicDownloads).toContain('latest.yml')
		expect(publicDownloads).toContain('latest-linux.yml')
		expect(publicDownloads).not.toContain('pattern: desktop-*')
		expect(publicDownloads).not.toContain('merge-multiple: true')
		expect(publicDownloads).not.toContain('name: desktop-macos-notary-recovery')
	})
})
