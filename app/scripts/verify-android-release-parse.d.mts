/** The release application id every package check targets by default. */
export declare const PACKAGE_NAME: string

/** Capacitor plugin class that bridges Google Play In-App Review in Play builds. */
export declare const PLAY_REVIEW_PLUGIN_CLASSPATH: string

/** Parse class names from `apkanalyzer dex packages --defined-only`. */
export declare function parseDefinedClasses(output: string): Set<string>

/** Parse class descriptors from `dexdump -l plain`. */
export declare function parseDexdumpClasses(output: string): Set<string>

/** Return the package PID from Android's toolbox/toybox `ps` output, or ''. */
export declare function parseProcessPid(output: string, packageName?: string): string

/** True when `am start` completed, including the Android 7 timeout-then-Complete case. */
export declare function hasCompletedActivityStart(output: string, packageName?: string): boolean

/** Convert JAR class entries to Java binary names. */
export declare function parseJarClasses(entries: string[]): Set<string>

/** Detect fatal startup evidence even if Android restarted the process. */
export declare function hasStartupFailure(
	evidence: { crashLog: string, exitInfo: string, startupLog: string },
	packageName?: string,
): boolean

/** ApplicationExitInfo exists from Android 11 and persists across package replacement. */
export declare function supportsExitInfoClear(apiLevel: string | number): boolean

/** Retry a transient evidence read, but preserve the final failure verbatim. */
export declare function retryTransientCommand<T>(options: {
	runCommand: () => T | Promise<T>
	attempts?: number
	delayMs?: number
	pause?: (delayMs: number) => Promise<unknown>
}): Promise<T>

/** Convert Linux smaps page-size metadata to bytes, or '' when absent. */
export declare function parseKernelPageSize(output: string): string

/** Parse Java JNI entry points from `objdump -T`. */
export declare function parseJavaNativeSymbols(output: string): Set<string>

/** Parse shared-library dependencies from `objdump -p`. */
export declare function parseNeededLibraries(output: string): Set<string>

/** Find Java class paths passed by the native bridge to JNI FindClass. */
export declare function findNativeClassReferences(binary: Buffer): Set<string>

/** Read the ELF class and e_machine architecture identifier. */
export declare function readElfIdentity(binary: Buffer): { elfClass: number, machine: number }

/** Return app and Capacitor runtime classes absent from a release artifact, sorted. */
export declare function findMissingRuntimeClasses(
	referenceClasses: Iterable<string>,
	releaseClasses: Set<string>,
): string[]

/** Return Google Play Services, Play Core or Play Review classes found in a direct APK, sorted. */
export declare function findForbiddenDirectApkClasses(classes: Iterable<string>): string[]

/** True when a Play Store artifact retains the native In-App Review plugin and Play Review SDK. */
export declare function hasPlayReviewSupport(classes: Set<string>): boolean

/** Read PT_LOAD alignment values from a little- or big-endian ELF binary. */
export declare function readElfLoadAlignments(binary: Buffer): number[]
