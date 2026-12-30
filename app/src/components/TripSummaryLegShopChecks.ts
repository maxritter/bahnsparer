import { useEffect, useMemo, useState } from 'react'
import {
	findBeyondBorderFare, reconcileBeyondBorderResult, type BeyondBorderResult,
} from '../lib/beyond-border.js'
import { runSellerAudit, type SellerAuditOutcome } from '../lib/seller-audit.js'
import { connectionShopLink } from '../lib/shop-link.js'
import { createSplitSellerResolver } from '../lib/split-seller.js'
import { findSplit, splitCandidates, type SplitResult } from '../lib/split-ticket.js'
import type { Connection } from '../lib/types.js'
import { useVouchers } from './VoucherContext.js'
import type { Async } from './TripPanels.js'
import { dbFareLoader, type SavingsProps } from './TripSummaryLegSavingsChecks.js'
import { settle, withinCheckDeadline } from './TripSummaryShared.js'

/** The seller row's own state, kept in step with the parent's copy. */
const useSellerState = (sellerAudit: Async<SellerAuditOutcome> | undefined) => {
	const [seller, setSeller] = useState<Async<SellerAuditOutcome>>({ kind: 'idle' })
	/*
	 * The row reports every result upward, so the two copies are the same
	 * object - until a tap on "Bei ... buchen" re-asks the shop. When that answer
	 * drops the offer, the footer stops offering it, and the row must not keep
	 * promising the saving (Pixel 7a, 2026-09-18: CD on Berlin -> Praha).
	 */
	useEffect(() => {
		if (sellerAudit && sellerAudit !== seller) {
			setSeller(sellerAudit)
		}
	}, [sellerAudit])
	return [seller, setSeller] as const
}

/** Ticket-Shops: the same journey at other shops, against DB's post-voucher fare. */
export const useSellerCheck = (props: SavingsProps) => {
	const { leg, api, pool, once, context, inputs, ownsDeutschlandTicket, sellerRegistry, onSellerAudit } = props
	const { connection, effectiveOptions } = context
	const [seller, setSeller] = useSellerState(props.sellerAudit)
	// Personal DB vouchers: the DB reference a shop must beat is the post-voucher price.
	const vouchers = useVouchers()

	const report = (next: Async<SellerAuditOutcome>): void => {
		setSeller(next)
		onSellerAudit(next)
	}
	const audit = (found: Connection): Promise<SellerAuditOutcome | null> => withinCheckDeadline(runSellerAudit({
		connection: found,
		origin: leg.origin,
		destination: leg.destination,
		options: effectiveOptions,
		registry: sellerRegistry,
		loadDbFares: dbFareLoader(api, pool, found, effectiveOptions),
		dbBookingHref: connectionShopLink(
			leg.origin, leg.destination, found.departure, effectiveOptions,
			{ direct: found.changes === 0, ownsDeutschlandTicket },
		),
		vouchers,
	}))

	const checkSellers = async (): Promise<void> => {
		if (!connection || !inputs.canSellers) {
			return
		}
		await once('seller', undefined, async () => {
			report({ kind: 'loading' })
			await settle(() => audit(connection), report)
		})
	}
	return { seller, checkSellers }
}

/** Split-Tickets: the same train bought in parts, with its own progress. */
export const useSplitCheck = (props: SavingsProps) => {
	const { leg, api, pool, once, context, sellerRegistry } = props
	const { connection, effectiveOptions } = context
	const [split, setSplit] = useState<Async<SplitResult>>({ kind: 'idle' })
	const vouchers = useVouchers()

	const splitProgress = (checked: number, total: number): void => {
		setSplit({ kind: 'loading', checked, total })
	}
	/** The row acknowledges the check at once, before its first request answers. */
	const acknowledgeSplit = (found: Connection): void => {
		splitProgress(0, splitCandidates(found).length)
	}
	const search = (found: Connection): Promise<SplitResult | null> => findSplit(
		api, found, { origin: leg.origin, destination: leg.destination }, effectiveOptions, {
			pool,
			sellerResolver: sellerRegistry.providers.length > 0 ? createSplitSellerResolver(sellerRegistry) : undefined,
			vouchers,
			onProgress: splitProgress,
		},
	)

	const checkSplit = async (): Promise<void> => {
		if (!connection) {
			return
		}
		await once('split', undefined, async () => {
			acknowledgeSplit(connection)
			await settle(() => search(connection), setSplit)
		})
	}
	return { split, checkSplit, acknowledgeSplit }
}

/** Ticket ueber Grenze: the same train booked to the first foreign stop. */
export const useBeyondBorderCheck = (props: SavingsProps) => {
	const { leg, roundTrip, api, vendoApi, pool, once, context, inputs, dticket } = props
	const { connection, effectiveOptions } = context
	const [rawBeyondBorder, setBeyondBorder] = useState<Async<BeyondBorderResult>>({ kind: 'idle' })
	const vouchers = useVouchers()

	const checkBeyondBorder = async (dbPrice: number | null = connection?.price ?? null): Promise<void> => {
		if (!connection || !inputs.canBeyondBorder) {
			return
		}
		await once('beyondBorder', undefined, async () => {
			setBeyondBorder({ kind: 'loading' })
			await settle(
				() => withinCheckDeadline(findBeyondBorderFare({
					api,
					vendoApi,
					connection,
					origin: leg.origin,
					destination: leg.destination,
					options: effectiveOptions,
					roundTrip,
					referencePrice: dbPrice,
					pool,
					vouchers,
				})),
				setBeyondBorder,
			)
		})
	}

	// Reconcile against the latest confirmed Deutschlandticket price so a later
	// D-Ticket retry (or an in-flight border response) never leaves a stale saving.
	const latestReference = dticket.kind === 'ready' ? dticket.value.price : undefined
	const beyondBorder = useMemo<Async<BeyondBorderResult>>(() => {
		if (rawBeyondBorder.kind !== 'ready' || latestReference === undefined) {
			return rawBeyondBorder
		}
		return {
			kind: 'ready',
			value: reconcileBeyondBorderResult(rawBeyondBorder.value, latestReference, vouchers),
		}
	}, [rawBeyondBorder, latestReference, vouchers])

	return { beyondBorder, checkBeyondBorder }
}
