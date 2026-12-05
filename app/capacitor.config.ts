import type { CapacitorConfig } from '@capacitor/cli'

const config: CapacitorConfig = {
	appId: 'de.bahnsparer.app',
	appName: 'Bahnsparer',
	webDir: 'dist',
	plugins: {
		// Routes fetch()/XMLHttpRequest through the native HTTP stack. This is what
		// makes the backend-free design possible: it bypasses the WebView's CORS
		// restrictions (DB sends no Access-Control-Allow-Origin on any endpoint)
		// and presents the OS TLS fingerprint, which DB does not answer with
		// 403 OPS_BLOCKED the way it does for scripting runtimes.
		CapacitorHttp: {
			enabled: true,
		},
		BackgroundRunner: {
			label: 'de.bahnsparer.app.pricecheck',
			src: 'runners/background.js',
			event: 'checkPrices',
			repeat: true,
			// Minutes. Android's WorkManager floor is 15; on iOS this is a hint -
			// BGTaskScheduler decides when tasks actually run.
			interval: 15,
			autoStart: true,
		},
	},
}

export default config
