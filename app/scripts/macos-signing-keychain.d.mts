/** Runs `/usr/bin/security` with these arguments and resolves with its stdout. */
export type RunSecurity = (args: string[]) => Promise<string>

/** Replaceable side effects, so tests can record the `security` calls. */
export type SigningKeychainDependencies = {
	runSecurity?: RunSecurity
}

/** Every value is required; a missing one throws "<name> is required". */
export type PrepareSigningKeychainConfig = {
	keychain: string
	keychainPassword: string
	p12Path: string
	p12Password: string
	expectedIdentity: string
	statePath: string
}

export type CleanupSigningKeychainConfig = {
	keychain: string
	statePath: string
}

/**
 * Creates and unlocks a temporary keychain, imports the P12, makes the keychain
 * the user default and first search entry, and checks for exactly one valid
 * `expectedIdentity`. The previous default and search list go to `statePath`.
 */
export declare const prepareSigningKeychain: (
	config: PrepareSigningKeychainConfig,
	dependencies?: SigningKeychainDependencies,
) => Promise<void>

/** Restores the saved default and search list, then deletes the temporary keychain and state. */
export declare const cleanupSigningKeychain: (
	config: CleanupSigningKeychainConfig,
	dependencies?: SigningKeychainDependencies,
) => Promise<void>
