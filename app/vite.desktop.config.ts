import { resolve } from 'node:path'
import { defineConfig } from 'vite'

// Electron's authored main and preload sources never enter a release package.
// They are bundled and minified into two CommonJS entry points; electron remains
// external because it is supplied by the runtime, not by node_modules at launch.
export default defineConfig({
	ssr: {
		// The package whitelist intentionally ships no node_modules. Bundle the
		// updater and its JavaScript dependencies into desktop-dist while Electron
		// itself remains supplied by the runtime.
		noExternal: true,
	},
	build: {
		ssr: true,
		outDir: 'desktop-dist',
		emptyOutDir: true,
		target: 'node22',
		minify: 'oxc',
		sourcemap: false,
		rollupOptions: {
			input: {
				'checkout-preload': resolve(import.meta.dirname, 'desktop/checkout-preload.cjs'),
				main: resolve(import.meta.dirname, 'desktop/main.mjs'),
				preload: resolve(import.meta.dirname, 'desktop/preload.cjs'),
			},
			external: ['electron'],
			output: {
				format: 'cjs',
				entryFileNames: '[name].cjs',
				chunkFileNames: 'chunks/[name]-[hash].cjs',
			},
		},
	},
})
