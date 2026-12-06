import { useState, type AnchorHTMLAttributes, type MouseEvent, type ReactNode } from 'react'
import { AppLauncher, type AppLauncherPlugin } from '@capacitor/app-launcher'
import { Browser, type BrowserPlugin } from '@capacitor/browser'
import { Capacitor } from '@capacitor/core'

type Launcher = Pick<AppLauncherPlugin, 'openUrl'>
type BrowserClient = Pick<BrowserPlugin, 'open'>

/** The native half of an external booking hand-off, injectable for tests. */
export const openNativeBookingUrl = async (
	href: string,
	platform: string,
	launcher: Launcher = AppLauncher,
	browser: BrowserClient = Browser,
): Promise<boolean> => {
	let url: URL
	try {
		url = new URL(href)
	} catch {
		return false
	}
	if (url.protocol !== 'https:' || url.username || url.password) {
		return false
	}
	if (platform === 'android') {
		try {
			if ((await launcher.openUrl({ url: href })).completed) {
				return true
			}
		} catch {
			// The system resolver is optional; the browser below remains usable.
		}
	}
	try {
		await browser.open({ url: href })
		return true
	} catch {
		return false
	}
}

type ExternalBookingActionProps = Omit<
	AnchorHTMLAttributes<HTMLAnchorElement>,
	'href' | 'target' | 'rel' | 'children' | 'onClick'
> & {
	href: string
	children: ReactNode
}

const hasModifierKey = (event: MouseEvent<HTMLAnchorElement>): boolean =>
	event.metaKey || event.ctrlKey || event.shiftKey || event.altKey

/** A left click without modifiers; other clicks keep the browser's own link handling. */
const isPlainPrimaryClick = (event: MouseEvent<HTMLAnchorElement>): boolean =>
	event.button === 0 && !hasModifierKey(event)

/** Preserve an ordinary link on web/desktop; use the native resolver in apps. */
export const ExternalBookingAction = ({ href, children, ...props }: ExternalBookingActionProps) => {
	const [opening, setOpening] = useState(false)
	const [failed, setFailed] = useState(false)
	const open = (event: MouseEvent<HTMLAnchorElement>): void => {
		if (!Capacitor.isNativePlatform() || !isPlainPrimaryClick(event)) {
			return
		}
		event.preventDefault()
		if (opening) {
			return
		}
		setOpening(true)
		setFailed(false)
		void openNativeBookingUrl(href, Capacitor.getPlatform())
			.then(opened => {
				setFailed(!opened)
			})
			.finally(() => setOpening(false))
	}
	return (
		<>
			<a
				{...props}
				href={href}
				target="_blank"
				rel="noopener noreferrer"
				aria-busy={opening || undefined}
				onClick={open}
			>
				{children}
			</a>
			{failed && (
				<span className="caption external-booking-error" role="alert">
					{'Der Buchungslink konnte nicht ge\u00f6ffnet werden. Versuche es erneut.'}
				</span>
			)}
		</>
	)
}
