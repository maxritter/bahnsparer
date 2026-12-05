import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

describe('mobile viewport', () => {
	it('keeps user pinch zoom available', async () => {
		const html = await readFile(resolve(process.cwd(), 'index.html'), 'utf8')
		const viewport = html.match(/<meta name="viewport" content="([^"]+)">/)?.[1]

		expect(viewport).toContain('width=device-width')
		expect(viewport).not.toMatch(/maximum-scale|user-scalable\s*=\s*no/i)
	})
})
