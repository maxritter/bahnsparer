import { useEffect, useRef, useState } from 'react'
import { useAppLocale } from '../lib/i18n.js'
import { CloseIcon } from './Icons.js'

/**
 * The written guide, shown inside the app.
 *
 * An iframe rather than a plugin: `@capacitor/browser` would open a real
 * in-app browser, but it is a native dependency, and adding one days before an
 * App Store submission means another `pod install`, another privacy-manifest
 * review and another thing that can differ between the two platforms. An
 * iframe against our own page costs none of that.
 *
 * An iframe rather than a copy of the text: the guide has to stay true to the
 * app, and two copies of the same feature explanations drift within one release.
 * `?embed=true` renders it without the marketing chrome.
 *
 * The sandbox is deliberately narrow. `allow-scripts` and `allow-same-origin`
 * together would let the framed document reach out of the frame, so neither is
 * granted - the guide is prose and jump links, and needs no script at all.
 * So the page cannot work out the app's theme or language either, and both
 * travel in the address.
 * `allow-popups` plus `allow-popups-to-escape-sandbox` is what lets an outbound
 * link open in the system browser rather than dying silently inside the frame.
 */

export const GUIDE_URL = 'https://bahnsparer.de/handbuch?embed=true'

/** Long enough that a slow train connection is not called a failure. */
const LOAD_TIMEOUT_MS = 12000

export const GuideSheet = ({ anchor, onClose }: {
	/** Section id to open at, e.g. `preisalarme`. */
	anchor?: string
	onClose: () => void
}) => {
	const [failed, setFailed] = useState(false)
	const [loaded, setLoaded] = useState(false)
	const panelRef = useRef<HTMLDivElement>(null)
	const locale = useAppLocale()
	const [theme] = useState(() => document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light')
	const page = `${GUIDE_URL}&theme=${theme}${locale === 'en' ? '&lang=en' : ''}`
	const url = anchor ? `${page}#${anchor}` : page

	useEffect(() => {
		const onKey = (event: KeyboardEvent): void => {
			if (event.key === 'Escape') {
				onClose()
			}
		}
		globalThis.addEventListener('keydown', onKey)
		return () => globalThis.removeEventListener('keydown', onKey)
	}, [onClose])

	useEffect(() => {
		panelRef.current?.focus()
	}, [])

	// An iframe fires no error event for a DNS failure or an offline device - it
	// just renders nothing forever. Without this timeout the sheet would be a
	// blank white rectangle with no way to understand it.
	useEffect(() => {
		if (loaded) {
			return
		}
		const timer = setTimeout(() => setFailed(true), LOAD_TIMEOUT_MS)
		return () => clearTimeout(timer)
	}, [loaded])

	return (
		<div className="guide-sheet">
			<div
				className="guide-panel"
				role="dialog"
				aria-modal="true"
				aria-label="Anleitung"
				tabIndex={-1}
				ref={panelRef}
			>
				<div className="guide-head">
					<h2>Anleitung</h2>
					<button
						type="button"
						className="icon-button"
						aria-label={'Anleitung schlie\u00dfen'}
						onClick={onClose}
					>
						<CloseIcon />
					</button>
				</div>

				{failed
					? (
						<div className="guide-fallback">
							<p>Die Anleitung braucht eine Internetverbindung.</p>
							<a className="book" href={GUIDE_URL} target="_blank" rel="noreferrer">
								Im Browser &ouml;ffnen
							</a>
						</div>
					)
					: (
						<iframe
							className="guide-frame"
							src={url}
							title="Anleitung"
							sandbox="allow-popups allow-popups-to-escape-sandbox"
							referrerPolicy="no-referrer"
							onLoad={() => setLoaded(true)}
							onError={() => setFailed(true)}
						/>
					)}
			</div>
		</div>
	)
}
