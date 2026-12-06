import type { Dispatch, SetStateAction } from 'react'
import type { DbImportStatus } from './components/SyncSettings.js'
import { DbAccountError, type DbAccountClient } from './lib/db-account.js'
import type { DbAccountImportResult } from './lib/db-account-import.js'
import { dbImportMessage } from './App-status.js'

/** The status facts one account import leaves behind, shared by both import paths. */
export const dbImportOutcome = (result: DbAccountImportResult): Pick<DbImportStatus, 'summary' | 'message'> => {
	const total = result.summary.orders + result.summary.saved
	const failed = result.summary.failed + result.summary.skipped
	return {
		summary: { imported: Math.max(0, total - failed), total, failed, completedAt: Date.now() },
		message: dbImportMessage(result.summary.added, total, failed),
	}
}

export const dbImportFailure = (current: DbImportStatus, error: unknown): DbImportStatus => {
	const expired = error instanceof DbAccountError && error.status === 401
	return {
		...current,
		phase: 'error',
		identity: expired ? null : current.identity,
		message: expired
			? 'Die Anmeldung ist abgelaufen. Melde dich erneut an, um neue Reisen zu \u00fcbernehmen.'
			: 'Reisen konnten nicht aktualisiert werden. Bereits \u00fcbernommene Fahrten bleiben verf\u00fcgbar.',
	}
}

export const importedCountStatus = (added: number): string => (added === 1
	? '1 Fahrt aus dem DB-Konto \u00fcbernommen.'
	: `${added} Fahrten aus dem DB-Konto \u00fcbernommen.`)

/** The identity a refresh reports: the one handed in, or the one already shown. */
export const keptIdentity = (identity: string | null | undefined, current: DbImportStatus): DbImportStatus['identity'] => {
	// null is a reported "no identity"; only an absent value keeps the shown one.
	if (identity === undefined) {
		return current.identity
	}
	return identity
}

/** Shows a session the account kept from the last launch, identity once it loads. */
export const restoreDbSession = async (
	setDbStatus: Dispatch<SetStateAction<DbImportStatus>>, account: DbAccountClient,
): Promise<void> => {
	const setIdentity = (identity: DbImportStatus['identity']): void => {
		setDbStatus(current => ({ ...current, identity }))
	}
	try {
		if (await account.hasSession()) {
			setDbStatus({ phase: 'signedIn', identity: null, summary: null, message: null })
			void account.loadIdentity()
				.then(setIdentity)
				.catch(() => undefined)
		}
	} catch {
		// A platform build without the optional native bridge remains usable;
		// the account row starts signed out and login reports the error itself.
	}
}
