/** Patch (or with `checkOnly`, verify) the pinned @capacitor-community/in-app-review Gradle file. */
export declare const patchInAppReview: (options?: {
	appRoot?: string
	checkOnly?: boolean
	logger?: { log: (message: string) => void }
}) => Promise<void>
