/** A signed App Store Connect API token, valid for 15 minutes. */
export declare const ascToken: () => Promise<string>

/** One App Store Connect API call; resolves with the parsed JSON body, or null for an empty one. */
export declare const asc: (method: string, path: string, body?: unknown) => Promise<unknown>
