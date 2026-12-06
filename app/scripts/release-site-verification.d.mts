export type SiteVerificationCommand = [command: string, args: string[]]

export declare const siteVerificationCommands: (input: {
	verifiedSource: boolean
	changedPaths: string[]
}) => SiteVerificationCommand[]
