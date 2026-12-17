import markLight from './assets/mark.png'
import markDark from './assets/mark-dark.png'
import { GuideSheet } from './components/GuideSheet.js'
import { Onboarding } from './components/Onboarding.js'
import { openBackgroundSettings } from './lib/background-settings.js'
import { inertWhen } from './App-platform.js'
import type { AppUi } from './App-ui.js'

export interface OverlaysProps {
	ui: AppUi
	onCompleteTour: () => void
}

/** The dialogs that can cover the app: the guide and the onboarding tour. */
export const AppOverlays = ({ ui, onCompleteTour }: OverlaysProps) => (
	<>
		{ui.guide !== null && (
			<GuideSheet
				{...(ui.guide ? { anchor: ui.guide } : {})}
				onClose={() => ui.setGuide(null)}
			/>
		)}

		{ui.tour && (
			<Onboarding
				background={ui.background}
				permission={ui.permission}
				onRequestPermission={ui.requestNotifications}
				onOpenSettings={openBackgroundSettings}
				onDone={onCompleteTour}
			/>
		)}
	</>
)

export interface MastheadProps {
	tour: boolean
}

/*
 * One row, and the slogan rather than the old two-sentence tagline.
 *
 * The masthead sits above the search on every visit and was spending
 * three lines to say what the screen underneath demonstrates in one
 * scroll. It is the same trade the site makes: the wordmark carries
 * the name, the slogan carries the positioning, and neither explains
 * the product.
 *
 * The theme toggle left with it. It lived here because the masthead
 * had a spare corner, not because changing themes belongs on the
 * search screen - and it was already in Einstellungen, so this row
 * held the second copy of a control nobody touches twice.
 */
export const AppMasthead = ({ tour }: MastheadProps) => (
	<header className="masthead" aria-hidden={tour || undefined} {...inertWhen(tour)}>
		{/*
		  * Two cuts of the mark: its train is near-black and vanishes on
		  * the dark theme, so the dark one repaints it in the theme's ink
		  * and leaves the green ring alone. Decorative - the h1 beside it
		  * is the name a screen reader should read.
		  */}
		<h1 className="wordmark">
			<img className="wordmark-mark" src={markLight} alt="" aria-hidden="true" />
			<img className="wordmark-mark is-dark" src={markDark} alt="" aria-hidden="true" />
			{'Bahnsparer'}
		</h1>
		<p className="tagline">{'Spart dir Zeit und Geld.'}</p>
	</header>
)
