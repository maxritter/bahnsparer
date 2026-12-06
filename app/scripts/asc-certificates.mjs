import { X509Certificate } from 'node:crypto'
import { readFile, writeFile } from 'node:fs/promises'

import { asc } from './asc.mjs'
import {
	CLOCK_SKEW_MS, READ_BACK_ATTEMPTS, READ_BACK_DELAY_MS, createdWithin, isProtectedProfileIntact,
	isValidSnapshot, normalizeSerial,
} from './asc-certificates-rules.mjs'

// Break-glass cleanup for historical API-created development certificates.
// The normal release archives unsigned and must never call or mutate through
// this script; certificate creation/revocation there is a workflow regression.

const CI_CERTIFICATE_NAME = 'Apple Development: Created via API'
const CI_CERTIFICATE_DISPLAY_NAME = 'Created via API'
const PROTECTED_CERTIFICATES = new Map([
	['3NSYZPF6XF', '39D2E94B7EA570556A59F29989F169ED'],
	['Z292VCS5R9', '72E603A9AEF5DB80781A3DEC6BFAF08B'],
])
const PROTECTED_PROFILES = new Map([
	['7X4P8GG35M', 'Bahnsparer Agent Device Development 2026-08-18'],
	['UG44PUN99B', 'Bahnsparer iPad Development 2026-08-18'],
])

const requireValue = (value, name) => {
	const result = value?.trim()
	if (!result) {
		throw new Error(`${name} is required`)
	}
	return result
}

const certificateValidFrom = certificate => {
	const content = requireValue(certificate.attributes?.certificateContent, 'certificateContent')
	return new Date(new X509Certificate(Buffer.from(content, 'base64')).validFrom)
}

const validateCiCertificateIdentity = (certificate, expectedId) => {
	const attributes = certificate?.attributes ?? {}
	if (certificate?.type !== 'certificates' || certificate.id !== expectedId) {
		throw new Error(`certificate identity mismatch for ${expectedId}`)
	}
	if (attributes.certificateType !== 'DEVELOPMENT') {
		throw new Error(`${expectedId} is not a DEVELOPMENT certificate`)
	}
	if (attributes.name !== CI_CERTIFICATE_NAME || attributes.displayName !== CI_CERTIFICATE_DISPLAY_NAME) {
		throw new Error(`${expectedId} is not an API-created development certificate`)
	}
	return attributes
}

export const validateOldCiCertificate = (
	certificate,
	expectedId,
	expectedSerial,
	cutoff,
	resolveValidFrom = certificateValidFrom,
) => {
	if (!Number.isFinite(cutoff.getTime())) {
		throw new TypeError('certificate cutoff is invalid')
	}
	const attributes = validateCiCertificateIdentity(certificate, expectedId)
	if (normalizeSerial(attributes.serialNumber) !== normalizeSerial(expectedSerial)) {
		throw new Error(`${expectedId} serial number does not match`)
	}
	const validFrom = resolveValidFrom(certificate)
	if (!Number.isFinite(validFrom.getTime()) || validFrom >= cutoff) {
		throw new Error(`${expectedId} was not created before ${cutoff.toISOString()}`)
	}
	return validFrom
}

export const validateNewCiCertificate = (
	certificate,
	expectedId,
	capturedAt,
	now,
	resolveValidFrom = certificateValidFrom,
) => {
	const attributes = validateCiCertificateIdentity(certificate, expectedId)
	const serial = normalizeSerial(attributes.serialNumber)
	if (!/^[0-9A-F]{32}$/.test(serial)) {
		throw new Error(`${expectedId} has an invalid serial number`)
	}
	const capturedTime = capturedAt.getTime()
	const currentTime = now.getTime()
	if (!Number.isFinite(capturedTime) || !Number.isFinite(currentTime)) {
		throw new TypeError('certificate snapshot time is invalid')
	}
	const validFrom = resolveValidFrom(certificate)
	if (!createdWithin(validFrom, capturedTime, currentTime)) {
		throw new Error(`${expectedId} was not created during this CI run`)
	}
	return validFrom
}

const certificateIdsForProfile = profile =>
	new Set(profile.relationships?.certificates?.data?.map(certificate => certificate.id) ?? [])

const validateProtectedProfileAssociations = (profiles, targetId) => {
	const profilesById = new Map(profiles.map(profile => [profile.id, profile]))
	for (const id of PROTECTED_PROFILES.keys()) {
		const profile = profilesById.get(id)
		if (profile && certificateIdsForProfile(profile).has(targetId)) {
			throw new Error(`${targetId} belongs to protected profile ${id}`)
		}
	}
}

export const validateProtectionState = (certificates, profiles, targetId, targetMustExist) => {
	const certificatesById = new Map(certificates.map(certificate => [certificate.id, certificate]))
	if (certificatesById.has(targetId) !== targetMustExist) {
		throw new Error(`${targetId} has an unexpected presence state`)
	}
	for (const [id, serial] of PROTECTED_CERTIFICATES) {
		const certificate = certificatesById.get(id)
		if (certificate?.attributes?.certificateType !== 'DEVELOPMENT') {
			throw new Error(`protected certificate ${id} is missing or changed`)
		}
		if (normalizeSerial(certificate.attributes.serialNumber) !== serial) {
			throw new Error(`protected certificate ${id} has an unexpected serial number`)
		}
	}

	const profilesById = new Map(profiles.map(profile => [profile.id, profile]))
	for (const [id, name] of PROTECTED_PROFILES) {
		if (!isProtectedProfileIntact(profilesById.get(id), name)) {
			throw new Error(`protected profile ${id} is missing or changed`)
		}
	}
	validateProtectedProfileAssociations(profiles, targetId)
}

const listDevelopmentCertificates = async request => {
	const response = await request('GET', '/certificates?filter[certificateType]=DEVELOPMENT&limit=200')
	return response.data ?? []
}

const listActiveDevelopmentProfiles = async request => {
	const response = await request(
		'GET',
		'/profiles?filter[profileState]=ACTIVE&filter[profileType]=IOS_APP_DEVELOPMENT&include=certificates&limit=200&limit[certificates]=50',
	)
	return response.data ?? []
}

export const snapshotCiCertificates = async ({ request = asc, now = () => new Date() } = {}) => ({
	version: 1,
	capturedAt: now().toISOString(),
	certificateIds: (await listDevelopmentCertificates(request))
		.map(certificate => certificate.id)
		.sort(),
})

const validateSnapshot = snapshot => {
	const capturedAt = new Date(snapshot?.capturedAt)
	if (!isValidSnapshot(snapshot, capturedAt)) {
		throw new Error('development certificate snapshot is invalid')
	}
	return capturedAt
}

/**
 * Reads certificates and profiles until `settled(certificates)` holds, at most
 * ten times two seconds apart, and returns the last read either way.
 */
const readUntil = async (request, settled) => {
	let certificates = []
	let profiles = []
	for (let attempt = 1; attempt <= READ_BACK_ATTEMPTS; attempt += 1) {
		[certificates, profiles] = await Promise.all([
			listDevelopmentCertificates(request),
			listActiveDevelopmentProfiles(request),
		])
		if (settled(certificates)) {
			break
		}
		if (attempt < READ_BACK_ATTEMPTS) {
			await new Promise(resolve => setTimeout(resolve, READ_BACK_DELAY_MS))
		}
	}
	return { certificates, profiles }
}

const confirmExactDeletion = async ({
	request,
	certificatesBefore,
	targetId,
	requireRecoveryProtections,
}) => {
	const hasTarget = certificates => certificates.some(certificate => certificate.id === targetId)
	const { certificates: certificatesAfter, profiles: profilesAfter } =
		await readUntil(request, certificates => !hasTarget(certificates))
	if (hasTarget(certificatesAfter)) {
		throw new Error(`${targetId} is still present after DELETE`)
	}
	if (requireRecoveryProtections) {
		validateProtectionState(certificatesAfter, profilesAfter, targetId, false)
	} else {
		validateProtectedProfileAssociations(profilesAfter, targetId)
	}
	const beforeIds = new Set(certificatesBefore.map(certificate => certificate.id))
	const afterIds = new Set(certificatesAfter.map(certificate => certificate.id))
	const removed = [...beforeIds].filter(id => !afterIds.has(id))
	const added = [...afterIds].filter(id => !beforeIds.has(id))
	if (removed.length !== 1 || removed[0] !== targetId || added.length !== 0) {
		throw new Error(`post-readback changed unexpected certificate IDs: removed=${removed} added=${added}`)
	}
}

export const cleanupCreatedCiCertificate = async ({
	request = asc,
	snapshot,
	now = () => new Date(),
	resolveValidFrom = certificateValidFrom,
}) => {
	const capturedAt = validateSnapshot(snapshot)
	const snapshotIds = new Set(snapshot.certificateIds)
	const createdSince = certificates => certificates.filter(certificate => !snapshotIds.has(certificate.id))
	const { certificates: certificatesBefore, profiles: profilesBefore } =
		await readUntil(request, certificates => createdSince(certificates).length > 0)
	const created = createdSince(certificatesBefore)
	if (created.length === 0) {
		console.log('No development certificate was created by this CI run.')
		return null
	}
	if (created.length !== 1) {
		throw new Error(`refusing to revoke ${created.length} certificates created after the snapshot`)
	}
	const candidate = created[0]
	if (PROTECTED_CERTIFICATES.has(candidate.id)) {
		throw new Error(`refusing to revoke protected certificate ${candidate.id}`)
	}
	const candidateValidFrom = resolveValidFrom(candidate)
	if (candidateValidFrom.getTime() < capturedAt.getTime() - CLOCK_SKEW_MS) {
		console.log(
			`${candidate.id} predates the CI snapshot and was reused by Xcode; no certificate was created by this run.`,
		)
		return null
	}
	const validFrom = validateNewCiCertificate(
		candidate,
		candidate.id,
		capturedAt,
		now(),
		() => candidateValidFrom,
	)
	validateProtectedProfileAssociations(profilesBefore, candidate.id)

	await request('DELETE', `/certificates/${candidate.id}`)
	await confirmExactDeletion({
		request,
		certificatesBefore,
		targetId: candidate.id,
		requireRecoveryProtections: false,
	})
	console.log(`Revoked CI certificate ${candidate.id} created at ${validFrom.toISOString()}.`)
	return candidate.id
}

export const revokeOldCiCertificate = async ({
	request = asc,
	targetId,
	expectedSerial,
	cutoff,
	resolveValidFrom = certificateValidFrom,
}) => {
	const [candidateResponse, certificatesBefore, profilesBefore] = await Promise.all([
		request('GET', `/certificates/${targetId}`),
		listDevelopmentCertificates(request),
		listActiveDevelopmentProfiles(request),
	])
	const validFrom = validateOldCiCertificate(
		candidateResponse.data,
		targetId,
		expectedSerial,
		cutoff,
		resolveValidFrom,
	)
	validateProtectionState(certificatesBefore, profilesBefore, targetId, true)

	await request('DELETE', `/certificates/${targetId}`)
	await confirmExactDeletion({
		request,
		certificatesBefore,
		targetId,
		requireRecoveryProtections: true,
	})

	console.log(`Revoked old CI certificate ${targetId} (valid from ${validFrom.toISOString()}).`)
	console.log('Protected certificates and development profiles remain present and unchanged.')
}

if (process.argv[1]?.endsWith('asc-certificates.mjs')) {
	const command = process.argv[2]
	if (command === 'snapshot-ci') {
		const path = requireValue(process.env.ASC_CERTIFICATE_SNAPSHOT, 'ASC_CERTIFICATE_SNAPSHOT')
		await writeFile(path, `${JSON.stringify(await snapshotCiCertificates(), null, 2)}\n`, { mode: 0o600 })
	} else if (command === 'cleanup-created-ci') {
		const path = requireValue(process.env.ASC_CERTIFICATE_SNAPSHOT, 'ASC_CERTIFICATE_SNAPSHOT')
		await cleanupCreatedCiCertificate({ snapshot: JSON.parse(await readFile(path, 'utf8')) })
	} else if (command === 'revoke-old-ci') {
		await revokeOldCiCertificate({
			targetId: requireValue(process.env.ASC_CERTIFICATE_ID, 'ASC_CERTIFICATE_ID'),
			expectedSerial: requireValue(process.env.ASC_CERTIFICATE_SERIAL, 'ASC_CERTIFICATE_SERIAL'),
			cutoff: new Date(requireValue(process.env.ASC_CERTIFICATE_CREATED_BEFORE, 'ASC_CERTIFICATE_CREATED_BEFORE')),
		})
	} else {
		console.error('usage: node scripts/asc-certificates.mjs <snapshot-ci|cleanup-created-ci|revoke-old-ci>')
		process.exit(1)
	}
}
