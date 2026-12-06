/** Registrable domain of every DB host whose bot-manager cookies the desktop app keeps. */
export declare const DB_COOKIE_DOMAIN: string

/** One remote request the renderer may forward, after validation. */
export type ValidatedDbRequest = {
	url: string
	method: 'GET' | 'POST' | 'PUT' | 'DELETE'
	headers: Record<string, string>
	body: string | null
}

/** Whether `value` is an `app://bahnsparer` URL without credentials or port. */
export declare const isTrustedAppUrl: (value: unknown) => boolean

/** Validates an untrusted renderer request; throws a TypeError when it is not allowed. */
export declare const validateDbRequest: (value: unknown) => ValidatedDbRequest

/** The URL when it may open in the default browser, otherwise null. */
export declare const safeExternalUrl: (value: unknown) => string | null

/** The absolute renderer file for an `app://bahnsparer` request; throws when it escapes the bundle. */
export declare const resolveAppAsset: (rendererRoot: unknown, requestUrl: unknown) => string
