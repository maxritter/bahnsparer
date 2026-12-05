import { createContext, useContext } from 'react'
import type { DbVoucher } from '../lib/voucher.js'

/**
 * The traveller's personal DB vouchers, from Profil, for every price the app
 * shows for a DB booking: the Zug list, the Buchen total and the shop
 * comparison. A context rather than a search option, because a voucher is not
 * part of the question DB is asked - it changes only what the traveller pays.
 */
export const VouchersContext = createContext<readonly DbVoucher[]>([])

export const useVouchers = (): readonly DbVoucher[] => useContext(VouchersContext)
