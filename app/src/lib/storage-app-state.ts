import { migrateSettings } from './settings.js'
import type { AppState } from './storage.js'

/** The stored app state in its current shape, with missing parts defaulted. */
export const decodeAppState = (value: unknown): AppState => {
	const parsed = value as Partial<AppState>
	return {
		settings: migrateSettings(parsed.settings),
		routes: Array.isArray(parsed.routes) ? parsed.routes : [],
		cache: (parsed.cache && typeof parsed.cache === 'object') ? parsed.cache : {},
		// An install that predates the introduction has stored state but no
		// flag. Treating that as "already seen" is deliberate: an existing user
		// who has been searching for weeks does not need to be taught the app,
		// and a tour that appears after an update reads as a bug.
		onboardedAt: typeof parsed.onboardedAt === 'number' ? parsed.onboardedAt : 0,
	}
}
