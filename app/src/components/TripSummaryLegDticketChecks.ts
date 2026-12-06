import { useState } from 'react'
import {
	deutschlandTicketOfferForConnection, deutschlandTicketPurchaseForConnection,
	type DTicketOffer, type DTicketPurchase,
} from '../lib/dticket.js'
import type { Connection } from '../lib/types.js'
import { errorOf, type Async } from './TripPanels.js'
import type { SavingsProps } from './TripSummaryLegSavingsChecks.js'
import { settle, withinCheckDeadline } from './TripSummaryShared.js'

const failure = (error: unknown): Async<never> => ({ kind: 'error', message: errorOf(error) })

/** The Deutschlandticket fare for a party with one, and which connection it covers end to end. */
export const useDticketOfferCheck = ({ leg, api, pool, once, context, onDticket }: SavingsProps) => {
	const { connection, effectiveOptions } = context
	const [covered, setCovered] = useState<Async<Connection>>({ kind: 'idle' })

	const askOffer = async (found: Connection, includePurchase: boolean): Promise<DTicketOffer | null> => {
		onDticket({ kind: 'loading' })
		setCovered({ kind: 'loading' })
		try {
			const offer = await withinCheckDeadline(deutschlandTicketOfferForConnection(
				{ api, from: leg.origin.id, to: leg.destination.id, selected: found, options: effectiveOptions, pool },
				{ includePurchase },
			))
			onDticket(offer ? { kind: 'ready', value: offer } : { kind: 'none' })
			setCovered(offer?.covered ? { kind: 'ready', value: found } : { kind: 'none' })
			return offer
		} catch (error) {
			onDticket(failure(error))
			setCovered(failure(error))
			return null
		}
	}

	const checkDeutschlandTicket = async (includePurchase = false): Promise<DTicketOffer | null> => {
		if (!connection) {
			return null
		}
		return once('dticket', null, () => askOffer(connection, includePurchase))
	}
	return { covered, checkDeutschlandTicket }
}

/** For a party without a Deutschlandticket: whether buying one would pay off. */
export const usePurchaseCheck = ({ leg, api, pool, once, context, inputs }: SavingsProps) => {
	const { connection, effectiveOptions } = context
	/** The D-Ticket purchase answer for a party without one, per connection, started with the automatic audit. */
	const [purchaseAnswer, setPurchaseAnswer] = useState<{ key: string, state: Async<DTicketPurchase> }>({
		key: '', state: { kind: 'idle' },
	})
	const purchase: Async<DTicketPurchase> = purchaseAnswer.key === inputs.purchaseKey
		? purchaseAnswer.state
		: { kind: 'idle' }

	const checkPurchase = async (): Promise<void> => {
		if (!connection) {
			return
		}
		await once('purchase', undefined, async () => {
			const key = inputs.purchaseKey
			setPurchaseAnswer({ key, state: { kind: 'loading' } })
			await settle(() => withinCheckDeadline(deutschlandTicketPurchaseForConnection({
				api, from: leg.origin.id, to: leg.destination.id, selected: connection, options: effectiveOptions, pool,
			})), state => setPurchaseAnswer({ key, state }))
		})
	}
	return { purchase, checkPurchase }
}
