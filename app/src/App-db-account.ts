import { useMemo, useRef, useState, type Dispatch, type RefObject, type SetStateAction } from 'react'
import type { DbImportStatus } from './components/SyncSettings.js'
import { createDbAccountClient, type DbAccountClient } from './lib/db-account.js'
import {
	commitDbAccountJourneyImport, prepareDbAccountJourneyImport, type PreparedDbAccountJourneyImport,
} from './lib/db-account-import.js'
import { dbAccountNativeAuthBridge, dbLoginFailureMessage } from './lib/db-account-native.js'
import type { TrackedJourney } from './lib/journeys.js'
import { native, transport } from './App-platform.js'
import {
	dbImportFailure, dbImportOutcome, importedCountStatus, keptIdentity, restoreDbSession,
} from './App-db-account-status.js'

const ACCOUNT_UNAVAILABLE = 'DB-Konto nicht verf\u00fcgbar'
const SIGNED_OUT: DbImportStatus = { phase: 'signedOut', identity: null, summary: null, message: null }

interface DbAccountContext {
	dbAccount: DbAccountClient | null
	cloudResetting: RefObject<boolean>
	journeysRef: RefObject<TrackedJourney[]>
	persistJourneys: (next: TrackedJourney[]) => Promise<void>
	setDbStatus: Dispatch<SetStateAction<DbImportStatus>>
	setJourneyImportStatus: Dispatch<SetStateAction<string>>
	setJourneyImportError: Dispatch<SetStateAction<string | null>>
	epoch: RefObject<number>
	running: RefObject<number>
	waiters: RefObject<Array<() => void>>
}

/** The account client while it may be used; null on web and during a reset. */
const usableAccount = (context: DbAccountContext): DbAccountClient | null =>
	context.cloudResetting.current ? null : context.dbAccount

const finishDbOperation = (context: DbAccountContext): void => {
	context.running.current--
	if (context.running.current === 0) {
		for (const resolve of context.waiters.current.splice(0)) {
			resolve()
		}
	}
}

const waitForDbOperations = async (context: DbAccountContext): Promise<void> => {
	if (context.running.current === 0) {
		return
	}
	await new Promise<void>(resolve => context.waiters.current.push(resolve))
}

const loadBahnBonus = async (context: DbAccountContext) => {
	const account = usableAccount(context)
	if (!account) {
		throw new Error(ACCOUNT_UNAVAILABLE)
	}
	return await account.loadBahnBonus()
}

const importAccountJourneys = async (
	context: DbAccountContext, account: DbAccountClient, identity: string | null | undefined, operationEpoch: number,
): Promise<void> => {
	const prepared = await prepareDbAccountJourneyImport(account)
	if (operationEpoch !== context.epoch.current) {
		return
	}
	const result = commitDbAccountJourneyImport(context.journeysRef.current, prepared)
	await context.persistJourneys(result.journeys)
	if (operationEpoch !== context.epoch.current) {
		return
	}
	context.setDbStatus(current => ({
		phase: 'signedIn',
		identity: keptIdentity(identity, current),
		...dbImportOutcome(result),
	}))
}

const refreshDbJourneys = async (
	context: DbAccountContext,
	identity?: string | null,
	operationEpoch = ++context.epoch.current,
): Promise<void> => {
	const account = usableAccount(context)
	if (!account) {
		return
	}
	context.running.current++
	context.setDbStatus(current => ({
		...current,
		phase: 'importing',
		identity: keptIdentity(identity, current),
		message: null,
	}))
	try {
		await importAccountJourneys(context, account, identity, operationEpoch)
	} catch (error) {
		if (operationEpoch === context.epoch.current) {
			context.setDbStatus(current => dbImportFailure(current, error))
		}
	} finally {
		finishDbOperation(context)
	}
}

/**
 * The F9 sheet's two halves: fetch the account's bookings without touching
 * the list, then commit only the chosen ones. The Profil refresh above
 * keeps taking everything at once.
 */
const prepareDbImport = async (context: DbAccountContext): Promise<PreparedDbAccountJourneyImport> => {
	if (!context.dbAccount) {
		throw new Error(ACCOUNT_UNAVAILABLE)
	}
	try {
		return await prepareDbAccountJourneyImport(context.dbAccount)
	} catch (error) {
		context.setDbStatus(current => dbImportFailure(current, error))
		throw error
	}
}

const commitDbImport = (context: DbAccountContext, prepared: PreparedDbAccountJourneyImport, selection: string[]): void => {
	const result = commitDbAccountJourneyImport(context.journeysRef.current, prepared, selection)
	void context.persistJourneys(result.journeys)
	context.setDbStatus(current => ({ ...current, phase: 'signedIn', ...dbImportOutcome(result) }))
	context.setJourneyImportError(null)
	context.setJourneyImportStatus(importedCountStatus(result.summary.added))
}

const signIn = async (context: DbAccountContext, account: DbAccountClient, operationEpoch: number): Promise<void> => {
	await account.login()
	if (operationEpoch !== context.epoch.current) {
		return
	}
	const identity = await account.loadIdentity().catch(() => null)
	if (operationEpoch !== context.epoch.current) {
		return
	}
	context.setDbStatus({ phase: 'signedIn', identity, summary: null, message: null })
	await refreshDbJourneys(context, identity, operationEpoch)
}

const loginDbAccount = async (context: DbAccountContext): Promise<void> => {
	const account = usableAccount(context)
	if (!account) {
		return
	}
	context.running.current++
	const operationEpoch = ++context.epoch.current
	context.setDbStatus({ phase: 'authenticating', identity: null, summary: null, message: null })
	try {
		await signIn(context, account, operationEpoch)
	} catch (error) {
		if (operationEpoch === context.epoch.current) {
			context.setDbStatus({
				phase: 'error',
				identity: null,
				summary: null,
				message: dbLoginFailureMessage(error),
			})
		}
	} finally {
		finishDbOperation(context)
	}
}

const logoutDbAccount = async (context: DbAccountContext): Promise<void> => {
	if (context.cloudResetting.current) {
		return
	}
	++context.epoch.current
	await waitForDbOperations(context)
	context.running.current++
	try {
		if (context.dbAccount) {
			await context.dbAccount.logout()
		}
		context.setDbStatus(SIGNED_OUT)
	} finally {
		finishDbOperation(context)
	}
}

interface DbAccountOptions {
	cloudResetting: RefObject<boolean>
	journeysRef: RefObject<TrackedJourney[]>
	persistJourneys: (next: TrackedJourney[]) => Promise<void>
	setJourneyImportStatus: Dispatch<SetStateAction<string>>
	setJourneyImportError: Dispatch<SetStateAction<string | null>>
}

/**
 * The DB account in the native apps: sign-in, the journey import and the
 * BahnBonus balance. Every action is stable for the app's lifetime.
 */
export const useDbAccountImport = ({
	cloudResetting, journeysRef, persistJourneys, setJourneyImportStatus, setJourneyImportError,
}: DbAccountOptions) => {
	const dbAccount = useMemo<DbAccountClient | null>(() => native
		? createDbAccountClient({ transport, auth: dbAccountNativeAuthBridge })
		: null, [])
	const [dbStatus, setDbStatus] = useState<DbImportStatus>(SIGNED_OUT)
	const epoch = useRef(0)
	const running = useRef(0)
	const waiters = useRef<Array<() => void>>([])
	const actions = useMemo(() => {
		const context: DbAccountContext = {
			dbAccount, cloudResetting, journeysRef, persistJourneys,
			setDbStatus, setJourneyImportStatus, setJourneyImportError,
			epoch, running, waiters,
		}
		return {
			loadBahnBonus: () => loadBahnBonus(context),
			waitForDbOperations: () => waitForDbOperations(context),
			refreshDbJourneys: () => refreshDbJourneys(context),
			prepareDbImport: () => prepareDbImport(context),
			commitDbImport: (prepared: PreparedDbAccountJourneyImport, selection: string[]) =>
				commitDbImport(context, prepared, selection),
			loginDbAccount: () => loginDbAccount(context),
			logoutDbAccount: () => logoutDbAccount(context),
			restoreDbSession: (account: DbAccountClient) => restoreDbSession(setDbStatus, account),
			/** Ends every running account operation's claim on the status line. */
			abandonDbOperations: () => {
				++epoch.current
			},
			signOut: () => setDbStatus(SIGNED_OUT),
		}
	}, [dbAccount, cloudResetting, journeysRef, persistJourneys, setJourneyImportStatus, setJourneyImportError])
	return { dbAccount, dbStatus, ...actions }
}

export type DbAccountImport = ReturnType<typeof useDbAccountImport>
