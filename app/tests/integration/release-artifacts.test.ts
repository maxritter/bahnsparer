import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { inspectReleaseTree } from '../../scripts/check-release-artifacts.mjs'

describe('release artifact protection', () => {
	let fixture: string | undefined

	afterEach(async () => {
		if (fixture) await rm(fixture, { force: true, recursive: true })
		fixture = undefined
	})

	/** The Error a promise rejects with; fails the test when it resolves or rejects with a non-Error. */
	const rejection = async (promise: Promise<unknown>): Promise<Error> => {
		const reason = await promise.then(() => undefined, (failure: unknown) => failure)
		expect(reason).toBeInstanceOf(Error)
		if (!(reason instanceof Error)) {
			throw new Error('expected a rejection with an Error')
		}
		return reason
	}

	const createFixture = async () => {
		fixture = await mkdtemp(join(tmpdir(), 'bahnsparer-release-'))
		return fixture
	}

	it('accepts compiled assets without source metadata', async () => {
		const root = await createFixture()
		await mkdir(join(root, 'assets'))
		await writeFile(join(root, 'index.html'), '<script src="/assets/app.js"></script>')
		await writeFile(join(root, 'assets', 'app.js'), '(()=>{const e=42;return e})()')

		await expect(inspectReleaseTree(root)).resolves.toEqual({ files: 2, scripts: 1 })
	})

	it('rejects source files, source maps and development-only markers', async () => {
		const root = await createFixture()
		await writeFile(join(root, 'app.ts'), 'export const fare = 42')
		await writeFile(join(root, 'app.js.map'), '{}')
		await writeFile(join(root, 'app.js'), 'fetch("/__db_relay")\n//# sourceMappingURL=app.js.map')

		const error = await rejection(inspectReleaseTree(root))
		expect(error).toBeInstanceOf(Error)
		expect(error.message).toContain('app.js.map')
		expect(error.message).toContain('app.ts')
		expect(error.message).toContain('__db_relay')
		expect(error.message).toContain('sourceMappingURL')
	})

	it('rejects browser-only globals from the Background Runner bundle', async () => {
		const root = await createFixture()
		await mkdir(join(root, 'runners'))
		await writeFile(
			join(root, 'runners', 'background.js'),
			'(()=>{navigator.userAgent;new URLSearchParams();Intl.DateTimeFormat()})()',
		)

		const error = await rejection(inspectReleaseTree(root))
		expect(error).toBeInstanceOf(Error)
		expect(error.message).toContain('runners/background.js: navigator.')
		expect(error.message).toContain('runners/background.js: Intl.')
		expect(error.message).toContain('runners/background.js: URLSearchParams')
	})
})
