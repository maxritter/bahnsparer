export declare const PACKAGE: string
export declare const LANGUAGE: string
export declare const API: string
export declare const UPLOAD: string

/** The fields of a Google service-account key that the token exchange signs with. */
export type ServiceAccount = {
	client_email: string
	private_key: string | Buffer
}

export declare const credentials: () => Promise<ServiceAccount>

/** Exchanges a signed service-account assertion for an access token. */
export declare const accessToken: (serviceAccount: ServiceAccount, scope?: string) => Promise<string>

/** One authorized Play API call; resolves with the parsed JSON body. */
export declare const call: (
	token: string,
	url: string,
	options?: { method?: string, body?: BodyInit, contentType?: string },
) => Promise<unknown>
