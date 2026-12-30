import { useEffect, useState } from 'react'
import { useDticketOfferCheck, usePurchaseCheck } from './TripSummaryLegDticketChecks.js'
import {
	startIf, useOperatorCheck, useReservationCheck, type SavingsProps,
} from './TripSummaryLegSavingsChecks.js'
import { useBeyondBorderCheck, useSellerCheck, useSplitCheck } from './TripSummaryLegShopChecks.js'

/**
 * Every savings check of one leg - split, Deutschlandticket, shops, seat and
 * operators - with its state, its retry and the one automatic audit that
 * starts them all.
 */
export const useSavingsChecks = (props: SavingsProps) => {
	const { once, context, inputs } = props
	const { connection } = context
	const [savingsStarted, setSavingsStarted] = useState(false)
	const reservationCheck = useReservationCheck(props)
	const operatorCheck = useOperatorCheck(props)
	const offerCheck = useDticketOfferCheck(props)
	const purchaseCheck = usePurchaseCheck(props)
	const sellerCheck = useSellerCheck(props)
	const splitCheck = useSplitCheck(props)
	const beyondBorderCheck = useBeyondBorderCheck(props)

	/**
	 * One automatic foreground audit, ordered by request cost.
	 *
	 * Cheap checks start first. Once the DB/D-Ticket reference is established,
	 * operator and split pricing share their wait through their existing pools.
	 * One slow operator must not delay an independent split result.
	 */
	const runSavingsAudit = (): Promise<void> => once('savings', undefined, async () => {
		setSavingsStarted(true)
		// The split row acknowledges the audit immediately, while the cheap DB
		// reference is established before the independent price checks overlap.
		if (inputs.canSplit && connection) {
			splitCheck.acknowledgeSplit(connection)
		}
		const reservationPromise = startIf(inputs.reservationRequest !== null, reservationCheck.checkReservation)
		const sellerPromise = startIf(inputs.canSellers, sellerCheck.checkSellers)
		const purchasePromise = startIf(inputs.canPurchaseCheck, purchaseCheck.checkPurchase)
		const dticketOffer = inputs.canDticket
			? await offerCheck.checkDeutschlandTicket(inputs.canDticketPurchase)
			: null
		const dbPrice = dticketOffer?.price ?? connection?.price ?? null
		const operatorPromise = startIf(inputs.canOperators, () => operatorCheck.checkOperators(dbPrice))
		const splitPromise = startIf(inputs.canSplit, splitCheck.checkSplit)
		const beyondBorderPromise = startIf(
			inputs.canBeyondBorder,
			() => beyondBorderCheck.checkBeyondBorder(dbPrice),
		)
		await Promise.all([
			reservationPromise, sellerPromise, purchasePromise, operatorPromise, splitPromise, beyondBorderPromise,
		])
	})

	useEffect(() => {
		if (!inputs.hasSavingsChecks || savingsStarted) {
			return
		}
		void runSavingsAudit()
	}, [inputs.hasSavingsChecks, savingsStarted])

	return {
		...reservationCheck, ...operatorCheck, ...offerCheck, ...purchaseCheck,
		...sellerCheck, ...splitCheck, ...beyondBorderCheck,
	}
}

export type SavingsChecks = ReturnType<typeof useSavingsChecks>
