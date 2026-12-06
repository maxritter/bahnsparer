import { useMemo } from 'react'
import { dticketTradeoff, type DticketTradeoff } from '../lib/dticket-tradeoff.js'
import { legTransferProbabilities } from '../lib/score.js'
import type { Connection, FareOptions } from '../lib/types.js'
import { useScoreSource } from './TripPanels.js'

/**
 * The fact lines under a D-Ticket remainder (Option A, 2026-12-06), from the
 * connection and the transfer model already loaded on the summary.
 */
export const useDticketTradeoff = ({ connection, hasRest, border, travellers }: {
	connection: Connection | null
	/** A confirmed remainder was deducted for this connection. */
	hasRest: boolean
	border: boolean
	travellers: FareOptions['travellers']
}): DticketTradeoff | null => {
	const { table, model } = useScoreSource()
	return useMemo(() => {
		if (!connection || !hasRest) {
			return null
		}
		return dticketTradeoff({
			connection,
			travellers,
			remainder: true,
			border,
			// DB names the remainder's fare only through recon, and recon is
			// never asked with the D-Ticket flag; one more request per summary is
			// not worth it. The cheapest long-distance remainder is a Sparpreis in
			// practice, so the Zugbindung line stays unless a fare says otherwise.
			trainBinding: 'unknown',
			transferHolds: table && model ? legTransferProbabilities(connection.legs, table, model) : null,
		})
	}, [connection, hasRest, border, travellers, table, model])
}
