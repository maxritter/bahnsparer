/** True only for the HTTPS web DB offer endpoints routed through the Node TLS agent. */
export declare const isDbOfferUrl: (rawUrl: string) => boolean

/** True for HTTPS DB Navigator Vendo endpoints that must omit cookies. */
export declare const isVendoUrl: (rawUrl: string) => boolean

/** Fetch one DB web offer request through the desktop TLS agent. */
export declare const requestDbOffer: (
	request: { url: string, method: string, headers?: Record<string, string>, body: string | null },
	timeoutMs: number,
) => Promise<{ status: number, body: string }>
