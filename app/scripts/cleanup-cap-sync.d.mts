/** Removes the duplicate Background Runner repository that `cap sync` adds to android/app/build.gradle. */
export declare const cleanupCapSync: (options?: {
	appRoot?: string
	logger?: { log: (message: string) => void }
}) => Promise<void>
