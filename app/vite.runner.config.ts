import { defineConfig } from 'vite'
import { resolve } from 'node:path'

// Background Runner loads a single standalone script in its own JS engine - it
// is not part of the app bundle and cannot use ES module imports at runtime.
// Bundling it here keeps the pricing logic in src/lib as the single source of
// truth instead of duplicating it into a hand-written runner file.
export default defineConfig({
	build: {
		outDir: 'dist/runners',
		emptyOutDir: false,
		// The runner engine has no DOM and no module loader.
		target: 'es2020',
		lib: {
			entry: resolve(import.meta.dirname, 'src/runner/background.ts'),
			formats: ['iife'],
			name: 'BahnsparerRunner',
			fileName: () => 'background.js',
		},
		rollupOptions: {
			output: {
				// Background Runner calls addEventListener on the global scope, so
				// nothing may be wrapped in a way that hides those registrations.
				extend: true,
			},
		},
		minify: 'oxc',
		sourcemap: false,
	},
})
