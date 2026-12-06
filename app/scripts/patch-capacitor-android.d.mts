/** Patch (or with `checkOnly`, verify) the pinned @capacitor/android SystemBars source. */
export declare const patchCapacitorAndroid: (options?: {
	appRoot?: string
	checkOnly?: boolean
	logger?: { log: (message: string) => void }
}) => Promise<void>
