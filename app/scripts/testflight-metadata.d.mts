/** An App Store Connect call relative to the v1 API; resolves with the parsed JSON body. */
export type TestFlightRequest = (path: string, init?: RequestInit) => Promise<unknown>

/** The build's What to Test text, opening with the App Store hint. */
export declare const withStoreHint: (note: string) => string

/** The authored release note without its version heading. */
export declare const releaseNoteText: (raw: string) => string

/** Brings the beta app description and the build's What to Test up to date, then reads both back. */
export declare const reconcileTestFlightMetadata: (options: {
	appId: string
	buildNumber: string
	description: string
	whatsNew: string
	request: TestFlightRequest
}) => Promise<void>
