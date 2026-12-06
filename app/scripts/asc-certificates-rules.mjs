// Pure checks behind asc-certificates.mjs: snapshot shape, creation windows
// and the identity of the protected development profiles.

export const normalizeSerial = serial => String(serial).replaceAll(':', '').toUpperCase()

export const CLOCK_SKEW_MS = 5 * 60 * 1000
const PROTECTED_PROFILES_CREATED_FROM = new Date('2026-08-18T00:00:00Z').getTime()
export const READ_BACK_ATTEMPTS = 10
export const READ_BACK_DELAY_MS = 2000

/** True when `validFrom` falls inside the snapshot window, allowing for clock skew. */
export const createdWithin = (validFrom, capturedTime, currentTime) => {
	const time = validFrom.getTime()
	return Number.isFinite(time) &&
		time >= capturedTime - CLOCK_SKEW_MS &&
		time <= currentTime + CLOCK_SKEW_MS
}

export const isProtectedProfileIntact = (profile, name) => {
	const attributes = profile?.attributes
	if (attributes?.name !== name || attributes.profileState !== 'ACTIVE') {
		return false
	}
	const createdAt = new Date(attributes.createdDate).getTime()
	return attributes.profileType === 'IOS_APP_DEVELOPMENT' &&
		Number.isFinite(createdAt) &&
		createdAt >= PROTECTED_PROFILES_CREATED_FROM
}

export const isValidSnapshot = (snapshot, capturedAt) => {
	if (snapshot?.version !== 1 || !Array.isArray(snapshot.certificateIds)) {
		return false
	}
	const ids = snapshot.certificateIds
	return ids.every(id => typeof id === 'string' && id.length > 0) &&
		new Set(ids).size === ids.length &&
		Number.isFinite(capturedAt.getTime())
}
