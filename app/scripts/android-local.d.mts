export type VerifyInstalledApkSha256Options = {
	expectedSha256: string
	readSha256: () => string
	attempts?: number
	waitBeforeRetry?: () => void
}

/** Returns the matching installed hash or throws with every observed read. */
export declare const verifyInstalledApkSha256: (options: VerifyInstalledApkSha256Options) => string

export declare const installAndroidLocal: (options?: { requestedDevice?: string | null }) => unknown
