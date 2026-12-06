/** One App Store Connect API call; resolves with the parsed JSON body, or null for an empty one. */
export type AscRequest = (method: string, path: string, body?: unknown) => Promise<unknown>

/** An App Store Connect `certificates` resource, as far as this script reads it. */
export type AscCertificate = {
	type: string
	id: string
	attributes?: {
		certificateType?: string
		name?: string
		displayName?: string
		serialNumber?: string
		certificateContent?: string
	}
}

/** An App Store Connect `profiles` resource with its included certificate ids. */
export type AscProfile = {
	id: string
	attributes?: {
		name?: string
		profileState?: string
		profileType?: string
		createdDate?: string
	}
	relationships?: {
		certificates?: { data?: Array<{ id: string }> }
	}
}

/** Development certificate ids captured before Xcode runs in CI. */
export type CiCertificateSnapshot = {
	version: number
	capturedAt: string
	certificateIds: string[]
}

/** Reads a certificate's validity start; injectable so tests need no real certificate. */
export type ResolveValidFrom = (certificate: AscCertificate) => Date

/** Check the expected old API-created development certificate and return its validity start. */
export declare const validateOldCiCertificate: (
	certificate: AscCertificate,
	expectedId: string,
	expectedSerial: string,
	cutoff: Date,
	resolveValidFrom?: ResolveValidFrom,
) => Date

/** Check an API-created development certificate made during this CI run and return its validity start. */
export declare const validateNewCiCertificate: (
	certificate: AscCertificate,
	expectedId: string,
	capturedAt: Date,
	now: Date,
	resolveValidFrom?: ResolveValidFrom,
) => Date

/** Throw unless the protected certificates and profiles are intact and `targetId` is present as expected. */
export declare const validateProtectionState: (
	certificates: AscCertificate[],
	profiles: AscProfile[],
	targetId: string,
	targetMustExist: boolean,
) => void

/** Capture the current development certificate ids. */
export declare const snapshotCiCertificates: (options?: {
	request?: AscRequest
	now?: () => Date
}) => Promise<CiCertificateSnapshot>

/** Revoke the one certificate created after `snapshot`; resolves with its id, or null when none was created. */
export declare const cleanupCreatedCiCertificate: (options: {
	request?: AscRequest
	snapshot: CiCertificateSnapshot
	now?: () => Date
	resolveValidFrom?: ResolveValidFrom
}) => Promise<string | null>

/** Revoke one named old API-created development certificate after proving the protections. */
export declare const revokeOldCiCertificate: (options: {
	request?: AscRequest
	targetId: string
	expectedSerial: string
	cutoff: Date
	resolveValidFrom?: ResolveValidFrom
}) => Promise<void>
