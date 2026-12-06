import { join } from 'node:path'

export const STORE_LOCALES = ['de-DE', 'en-US']
export const STORE_PRESETS = {
	'ios-6.9': [1320, 2868],
	'ipad-13': [2064, 2752],
	'android-phone': [1080, 1920],
	'android-tablet': [1600, 2560],
}
export const RESULT_FIRST_ORDER = ['02', '04', '03', '01', '05', '06', '07', '08']

export const storeImageDirectory = (root, preset, locale, variant = 'control') => {
	if (!STORE_LOCALES.includes(locale)) {
		throw new Error(`Unsupported store locale: ${locale}`)
	}
	if (!(preset in STORE_PRESETS)) {
		throw new Error(`Unsupported screenshot preset: ${preset}`)
	}
	if (!['control', 'results-first'].includes(variant)) {
		throw new Error(`Unsupported screenshot variant: ${variant}`)
	}
	if (variant === 'results-first') {
		return join(root, 'docs/store/experiments/results-first', locale, preset)
	}
	return locale === 'de-DE' ? join(root, 'docs/store', preset) : join(root, 'docs/store/en', preset)
}

export const storeImagePaths = (root, preset, locale, variant = 'control') =>
	Array.from({ length: 8 }, (_, index) =>
		join(storeImageDirectory(root, preset, locale, variant), `${String(index + 1).padStart(2, '0')}.png`))
