/** Patch (or with `checkOnly`, verify) the pinned @capacitor/background-runner sources. */
export declare const patchBackgroundRunner: (options?: {
	appRoot?: string
	checkOnly?: boolean
	logger?: { log: (message: string) => void }
}) => Promise<void>
