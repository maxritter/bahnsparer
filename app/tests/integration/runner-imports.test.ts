// What the Background Runner is allowed to pull in.
//
// Two rules in `bahnsparer-db-api.md` and `bahnsparer-project.md` are marked
// forbidden, and both were verified once by hand at the moment they were
// written. A hand verification does not survive the next refactor, and neither
// failure is visible in a normal test run:
//
//   - The runner's JS engine ships NO Capacitor plugins, so an import of
//     `@capacitor/core` anywhere in its graph kills the runner for EVERY event,
//     not just the one that uses it. That is why `onBlocked` is injected into
//     `db-api.ts` rather than imported.
//   - `score.ts` and `delay-table.ts` carry a ~537 KB delay table that the
//     runner must never ship, and `wagenreihung.ts` talks to a third DB host at
//     the moment a traveller is standing on a platform. The runner reaches
//     `journeys.ts` and `journey-capture.ts`, and neither may grow an import
//     into any of them.
//
// So this walks the runner's real import graph from its entry point and states
// what may be in it. It is a structural property of what `vite.runner.config.ts`
// will bundle, checked without paying for a build.

import { existsSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, relative, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

const APP = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..')
const ENTRY = resolve(APP, 'src/runner/background.ts')

/**
 * Import and re-export sources, minus the `import type` / `export type` forms,
 * which TypeScript erases and which therefore reach no bundle.
 */
const specifiersOf = (source: string): string[] => {
	const found: string[] = []
	const statements = /(?:^|\n)\s*(import|export)(\s+type)?\b[\s\S]{0,600}?from\s*['"]([^'"]+)['"]/g
	let match
	while ((match = statements.exec(source))) {
		if (match[2]) continue
		found.push(match[3])
	}
	const dynamic = /\bimport\(\s*['"]([^'"]+)['"]\s*\)/g
	while ((match = dynamic.exec(source))) found.push(match[1])
	return found
}

/** `./x.js` as written in source is `./x.ts` on disk. */
const onDisk = (specifier: string, from: string): string | null => {
	const base = resolve(dirname(from), specifier)
	for (const candidate of [base.replace(/\.js$/, '.ts'), base.replace(/\.js$/, '.tsx'), base]) {
		if (existsSync(candidate)) return candidate
	}
	return null
}

const graph = (): { modules: Set<string>, packages: Set<string> } => {
	const modules = new Set<string>()
	const packages = new Set<string>()
	const visit = (file: string): void => {
		if (modules.has(file)) return
		modules.add(file)
		for (const specifier of specifiersOf(readFileSync(file, 'utf8'))) {
			if (!specifier.startsWith('.')) { packages.add(specifier); continue }
			const next = onDisk(specifier, file)
			// A `.json` data import resolves to itself and has nothing to walk.
			if (next && /\.tsx?$/.test(next)) visit(next)
			else if (next) modules.add(next)
		}
	}
	visit(ENTRY)
	return { modules, packages }
}

const shortNames = (files: Set<string>): string[] =>
	[...files].map(file => relative(APP, file)).sort()

describe('what the Background Runner bundles', () => {
	it('reaches its own entry and the shared lib', () => {
		const names = shortNames(graph().modules)
		// A guard on the guard: a resolver that silently found nothing would make
		// every assertion below pass while proving nothing.
		expect(names).toContain('src/runner/background.ts')
		expect(names).toContain('src/lib/watch-check.ts')
		expect(names).toContain('src/lib/db-api.ts')
		expect(names.length).toBeGreaterThan(10)
	})

	/*
	 * The runner's engine has no plugins at all. An import of `@capacitor/core`
	 * is not a degraded feature there, it is a dead runner - which is why
	 * `db-api.ts` and `db-vendo.ts` take `onBlocked` as a parameter.
	 */
	it('imports no package at all, Capacitor least of all', () => {
		const { packages } = graph()
		expect([...packages].sort()).toEqual([])
	})

	/*
	 * The 537 KB delay table and the platform-time Wagenreihung host. Both are
	 * UI-only by constraint rather than by habit, and the import that would drag
	 * them in is a one-line change in a module the runner already reaches.
	 */
	it('reaches none of the UI-only modules', () => {
		const names = shortNames(graph().modules)
		for (const forbidden of [
			'src/lib/score.ts',
			'src/lib/delay-table.ts',
			'src/lib/wagenreihung.ts',
			'src/lib/journey-track.ts',
		]) {
			expect(names, `${forbidden} must stay out of the runner bundle`).not.toContain(forbidden)
		}
	})

	/*
	 * Nothing in the runner's graph may reach a component, a stylesheet or the
	 * DOM: the shared `lib` is pure on purpose, and the runner is what that
	 * purity is for.
	 */
	it('reaches no UI code', () => {
		const names = shortNames(graph().modules)
		for (const name of names) {
			expect(name.startsWith('src/lib/') || name.startsWith('src/runner/'),
				`${name} is outside src/lib and src/runner`).toBe(true)
		}
	})
})
