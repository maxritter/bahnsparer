// Guards against a de-asciification pass turning a JSX string attribute into a
// literal backslash-u sequence, which then ships to screen readers verbatim.
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { parse } from '@babel/parser'

const walk = (dir) => readdirSync(dir).flatMap(name => {
	const path = join(dir, name)
	return statSync(path).isDirectory() ? walk(path) : [path]
})

let bad = 0
for (const file of walk('src').filter(f => /\.tsx?$/.test(f))) {
	const source = readFileSync(file, 'utf8')
	for (const [index, line] of source.split('\n').entries()) {
		if (/(aria-label|label|placeholder|title|alt)="[^"]*\\u[0-9a-f]{4}/.test(line)) {
			console.log(`${file}:${index + 1}  ${line.trim()}`)
			bad++
		}
	}

	if (!file.endsWith('.tsx')) {
		continue
	}
	const parsed = parse(source, { sourceType: 'module', plugins: ['typescript', 'jsx'] })
	const visit = node => {
		if (Array.isArray(node)) {
			for (const child of node) {
				visit(child)
			}
			return
		}
		if (typeof node !== 'object' || node === null) {
			return
		}
		if (node.type === 'JSXText' && /\\u[0-9a-f]{4}/i.test(node.value)) {
			console.log(`${file}:${node.loc?.start.line ?? 1}  ${node.value.trim()}`)
			bad++
		}
		for (const [key, child] of Object.entries(node)) {
			if (!['loc', 'start', 'end', 'extra'].includes(key)) {
				visit(child)
			}
		}
	}
	visit(parsed)
}
console.log(bad === 0
	? 'no escaped sequences in plain JSX attributes or visible text'
	: `${bad} leaked escape(s)`)
process.exit(bad === 0 ? 0 : 1)
