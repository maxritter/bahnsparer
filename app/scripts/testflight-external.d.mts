/** An authorized App Store Connect call; resolves with the parsed JSON body. */
export type AscCall = (jwt: string, path: string, init?: RequestInit) => Promise<unknown>

/** Whether Apple still needs an explicit Beta App Review submission. */
export declare const shouldSubmitForBetaReview: (state: string) => boolean

/** Whether the build reached a state in which Apple owns the next step. */
export declare const isHandedOff: (state: string) => boolean

/** Turns on Apple's automatic tester notification for this build. */
export declare const enableAutomaticNotifications: (jwt: string, buildId: string, request?: AscCall) => Promise<void>
