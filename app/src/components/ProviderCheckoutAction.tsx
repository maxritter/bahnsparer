import { useState } from 'react'
import type { SellerCheckoutRuntime } from '../lib/seller-checkout-runtime.js'
import { ExternalBookingAction } from './ExternalBookingAction.js'

const SELLER_SCHEME = 'bahnsparer-seller:'

/** The session-bound handoff to open, refreshed first when the caller can. */
const resolveSellerHref = async (href: string, prepareHref?: () => Promise<string | null>): Promise<string> => {
	const prepared = prepareHref ? await prepareHref() : href
	if (!prepared?.startsWith(SELLER_SCHEME)) {
		throw new Error('Provider checkout could not be refreshed')
	}
	return prepared
}

const useSellerCheckout = (
	href: string,
	checkout: SellerCheckoutRuntime | null | undefined,
	prepareHref?: () => Promise<string | null>,
) => {
	const [opening, setOpening] = useState(false)
	const [error, setError] = useState<string | null>(null)

	const open = async (): Promise<void> => {
		if (!checkout || opening) {
			return
		}
		setOpening(true)
		setError(null)
		try {
			await checkout.open(await resolveSellerHref(href, prepareHref))
		} catch {
			setError('Der vorbereitete Anbieter-Checkout konnte nicht ge\u00f6ffnet werden. Pr\u00fcfe die Verbindung erneut.')
		} finally {
			setOpening(false)
		}
	}

	return { opening, error, open }
}

/** Open an exact session-bound provider handoff or an ordinary official URL. */
export const ProviderCheckoutAction = ({
	href, label, ariaLabel, checkout, prepareHref, className = 'book is-quiet',
}: {
	href: string
	label: string
	ariaLabel?: string
	checkout: SellerCheckoutRuntime | null | undefined
	/** Refresh short-lived provider state immediately before the native checkout opens. */
	prepareHref?: () => Promise<string | null>
	className?: string
}) => {
	const { opening, error, open } = useSellerCheckout(href, checkout, prepareHref)
	const internal = href.startsWith(SELLER_SCHEME)

	const internalAction = checkout && (
		<button type="button" className={className} aria-label={ariaLabel} disabled={opening} onClick={() => void open()}>
			{opening ? 'Checkout wird vorbereitet ...' : label}
		</button>
	)

	return (
		<>
			{internal
				? internalAction
				: (
					<ExternalBookingAction className={className} href={href} aria-label={ariaLabel}>
						{label}
					</ExternalBookingAction>
				)}
			{error && <p className="caption" role="alert">{error}</p>}
		</>
	)
}
