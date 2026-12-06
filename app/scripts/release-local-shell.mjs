// Paths and process helpers shared by release-local.mjs and its phases.

import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readFile, stat } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

export const APP = resolve(dirname(fileURLToPath(import.meta.url)), '..')
export const REPO = resolve(APP, '..')
export const SITE = join(REPO, 'site')
export const VIDEO = join(REPO, 'video')
export const REPOSITORY = 'maxritter/bahnsparer'

const quote = value => /[\s"']/.test(value) ? JSON.stringify(value) : value

const failureDetail = (result, capture) => {
	const detail = capture ? (result.stderr || result.stdout || '').trim() : ''
	return detail ? `: ${detail}` : ''
}

export const run = (command, args = [], { cwd = REPO, env = {}, capture = false, allowFailure = false } = {}) => {
	console.log(`$ ${[command, ...args].map(quote).join(' ')}`)
	const result = spawnSync(command, args, {
		cwd,
		env: { ...process.env, ...env },
		encoding: capture ? 'utf8' : undefined,
		stdio: capture ? ['ignore', 'pipe', 'pipe'] : 'inherit',
	})
	if (result.error) {
		throw result.error
	}
	if ((result.status ?? 1) !== 0 && !allowFailure) {
		throw new Error(`${command} exited ${result.status}${failureDetail(result, capture)}`)
	}
	return {
		status: result.status ?? 1,
		stdout: capture ? result.stdout.trim() : '',
		stderr: capture ? result.stderr.trim() : '',
	}
}

export const option = (args, name) => {
	const index = args.indexOf(name)
	if (index < 0) {
		return undefined
	}
	const value = args[index + 1]
	if (!value || value.startsWith('--')) {
		throw new Error(`${name} needs a value`)
	}
	return value
}

export const has = (args, name) => args.includes(name)

export const sha256File = async path => {
	const bytes = await readFile(path)
	return createHash('sha256').update(bytes).digest('hex')
}

export const existingFile = async path => {
	try {
		const fileStat = await stat(path)
		return fileStat.isFile() && fileStat.size > 0
	} catch {
		return false
	}
}

export const sleep = milliseconds => new Promise(resolve => setTimeout(resolve, milliseconds))

export const readJson = async path => JSON.parse(await readFile(path, 'utf8'))
