import { useEffect, useState } from 'react'
import {
	choosePreference, readPreference, subscribeTheme, type ThemePreference,
} from '../lib/theme.js'

/**
 * Three segments, one per preference (PR1, 2026-08 design). The control shows
 * the PREFERENCE, not the resolved theme: "System" says the device decides,
 * which a sun that only means "it is light right now" could not.
 *
 * The way back to the device is the point. The old two-state toggle turned a
 * device-following app into a pinned one for good on the first tap, which is
 * how the reported dark-mode bug became permanent for anyone who had set it
 * by hand.
 */
const CHOICES: Array<{ value: ThemePreference, label: string }> = [
	{ value: 'light', label: 'Hell' },
	{ value: 'dark', label: 'Dunkel' },
	{ value: 'system', label: 'System' },
]

export const useThemePreference = (): ThemePreference => {
	const [preference, setPreference] = useState<ThemePreference>(readPreference)

	// The app applies the theme and follows the device from start-up
	// (`startThemeSync` in main.tsx). Subscribing here only re-renders the
	// control when something else changed the theme under it.
	useEffect(() => subscribeTheme(() => setPreference(readPreference())), [])
	return preference
}

export const ThemeToggle = () => {
	const preference = useThemePreference()

	return (
		<div className="settings-panel">
			<p className="caption">
				{preference === 'system' ? 'Folgt der Einstellung deines Ger\u00e4ts.' : 'Gilt sofort f\u00fcr die ganze App.'}
			</p>
			<div className="segmented is-wrap preference-options" role="group" aria-label="Farbschema">
				{CHOICES.map(choice => (
					<button
						key={choice.value}
						type="button"
						aria-pressed={preference === choice.value}
						onClick={() => choosePreference(choice.value)}
					>
						{choice.label}
					</button>
				))}
			</div>
		</div>
	)
}
