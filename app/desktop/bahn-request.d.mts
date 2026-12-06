/** True only for the HTTPS DB offer endpoints the desktop transport may fetch. */
export declare const isDbOfferUrl: (rawUrl: string) => boolean

/** Fetch one DB offer request through the desktop TLS agent. */
export declare const requestDbOffer: (
	request: { url: string, method: string, headers?: Record<string, string>, body: string | null },
	timeoutMs: number,
) => Promise<{ status: number, body: string }>
