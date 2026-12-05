import { describe, expect, it } from 'vitest'

import {
	cleanupCreatedCiCertificate,
	revokeOldCiCertificate,
	snapshotCiCertificates,
	validateNewCiCertificate,
	validateOldCiCertificate,
	validateProtectionState,
} from '../../scripts/asc-certificates.mjs'

const target = {
	type: 'certificates',
	id: '82Z5B44M2R',
	attributes: {
		certificateType: 'DEVELOPMENT',
		name: 'Apple Development: Created via API',
		displayName: 'Created via API',
		serialNumber: '6E137FB349074BE9BA0BE587B616E019',
		certificateContent: 'unused in injected tests',
	},
}

const protectedCertificates = [
	{
		type: 'certificates',
		id: '3NSYZPF6XF',
		attributes: { certificateType: 'DEVELOPMENT', serialNumber: '39D2E94B7EA570556A59F29989F169ED' },
	},
	{
		type: 'certificates',
		id: 'Z292VCS5R9',
		attributes: { certificateType: 'DEVELOPMENT', serialNumber: '72E603A9AEF5DB80781A3DEC6BFAF08B' },
	},
]

const protectedProfiles = [
	{
		id: '7X4P8GG35M',
		attributes: {
			name: 'Bahnsparer Agent Device Development 2026-08-18',
			profileState: 'ACTIVE',
			profileType: 'IOS_APP_DEVELOPMENT',
			createdDate: '2026-08-18T07:30:49Z',
		},
		relationships: { certificates: { data: [{ id: 'Z292VCS5R9' }] } },
	},
	{
		id: 'UG44PUN99B',
		attributes: {
			name: 'Bahnsparer iPad Development 2026-08-18',
			profileState: 'ACTIVE',
			profileType: 'IOS_APP_DEVELOPMENT',
			createdDate: '2026-08-18T07:16:56Z',
		},
		relationships: { certificates: { data: [{ id: '3NSYZPF6XF' }] } },
	},
]

const createdTarget = {
	...target,
	id: 'NEWCI12345',
	attributes: {
		...target.attributes,
		serialNumber: '00112233445566778899AABBCCDDEEFF',
	},
}

describe('App Store Connect certificate maintenance', () => {
	it('accepts only the expected old API-created development certificate', () => {
		const validFrom = validateOldCiCertificate(
			target,
			'82Z5B44M2R',
			'6E137FB349074BE9BA0BE587B616E019',
			new Date('2026-08-18T00:00:00Z'),
			() => new Date('2026-08-09T17:17:51Z'),
		)
		expect(validFrom.toISOString()).toBe('2026-08-09T17:17:51.000Z')
	})

	it('rejects a certificate associated with a protected profile', () => {
		const profiles = structuredClone(protectedProfiles)
		profiles[0].relationships.certificates.data.push({ id: target.id })
		expect(() => validateProtectionState([...protectedCertificates, target], profiles, target.id, true))
			.toThrow('belongs to protected profile')
	})

	it('accepts a single API certificate created after the CI snapshot', () => {
		const validFrom = validateNewCiCertificate(
			createdTarget,
			createdTarget.id,
			new Date('2026-08-18T13:30:00Z'),
			new Date('2026-08-18T13:35:00Z'),
			() => new Date('2026-08-18T13:31:00Z'),
		)
		expect(validFrom.toISOString()).toBe('2026-08-18T13:31:00.000Z')
	})

	it('refuses an API certificate that predates the CI snapshot', () => {
		expect(() => validateNewCiCertificate(
			createdTarget,
			createdTarget.id,
			new Date('2026-08-18T13:30:00Z'),
			new Date('2026-08-18T13:35:00Z'),
			() => new Date('2026-08-18T13:20:00Z'),
		)).toThrow('was not created during this CI run')
	})

	it('snapshots the exact certificate IDs before Xcode runs', async () => {
		const snapshot = await snapshotCiCertificates({
			request: async () => ({ data: [...protectedCertificates, target] }),
			now: () => new Date('2026-08-18T13:30:00Z'),
		})
		expect(snapshot).toEqual({
			version: 1,
			capturedAt: '2026-08-18T13:30:00.000Z',
			certificateIds: ['3NSYZPF6XF', '82Z5B44M2R', 'Z292VCS5R9'],
		})
	})

	it('removes exactly the API certificate created after the snapshot', async () => {
		let deleted = false
		const request = async (method: string, path: string) => {
			if (method === 'DELETE') {
				expect(path).toBe('/certificates/NEWCI12345')
				expect(deleted).toBe(false)
				deleted = true
				return null
			}
			if (path.startsWith('/certificates?')) {
				return { data: [...protectedCertificates, ...(deleted ? [] : [createdTarget])] }
			}
			if (path.startsWith('/profiles?')) return { data: protectedProfiles }
			throw new Error(`unexpected request ${method} ${path}`)
		}

		const removed = await cleanupCreatedCiCertificate({
			request,
			snapshot: {
				version: 1,
				capturedAt: '2026-08-18T13:30:00.000Z',
				certificateIds: protectedCertificates.map(certificate => certificate.id),
			},
			now: () => new Date('2026-08-18T13:35:00Z'),
			resolveValidFrom: () => new Date('2026-08-18T13:31:00Z'),
		})
		expect(removed).toBe('NEWCI12345')
		expect(deleted).toBe(true)
	})

	it('keeps a reused certificate that predates an eventually consistent snapshot', async () => {
		let deleted = false
		const request = async (method: string, path: string) => {
			if (method === 'DELETE') deleted = true
			if (path.startsWith('/certificates?')) {
				return { data: [...protectedCertificates, createdTarget] }
			}
			if (path.startsWith('/profiles?')) return { data: protectedProfiles }
			throw new Error(`unexpected request ${method} ${path}`)
		}

		const removed = await cleanupCreatedCiCertificate({
			request,
			snapshot: {
				version: 1,
				capturedAt: '2026-08-18T13:30:00.000Z',
				certificateIds: protectedCertificates.map(certificate => certificate.id),
			},
			now: () => new Date('2026-08-18T13:35:00Z'),
			resolveValidFrom: () => new Date('2026-08-18T13:20:00Z'),
		})
		expect(removed).toBeNull()
		expect(deleted).toBe(false)
	})

	it('refuses to choose when more than one certificate appears after the snapshot', async () => {
		let deleted = false
		const second = { ...createdTarget, id: 'SECOND12345' }
		const request = async (method: string, path: string) => {
			if (method === 'DELETE') deleted = true
			if (path.startsWith('/certificates?')) {
				return { data: [...protectedCertificates, createdTarget, second] }
			}
			if (path.startsWith('/profiles?')) return { data: protectedProfiles }
			throw new Error(`unexpected request ${method} ${path}`)
		}

		await expect(cleanupCreatedCiCertificate({
			request,
			snapshot: {
				version: 1,
				capturedAt: '2026-08-18T13:30:00.000Z',
				certificateIds: protectedCertificates.map(certificate => certificate.id),
			},
		})).rejects.toThrow('refusing to revoke 2 certificates')
		expect(deleted).toBe(false)
	})

	it('deletes once and proves the exact post-readback state', async () => {
		let deleted = false
		const request = async (method: string, path: string) => {
			if (method === 'DELETE') {
				expect(path).toBe('/certificates/82Z5B44M2R')
				expect(deleted).toBe(false)
				deleted = true
				return null
			}
			if (path === '/certificates/82Z5B44M2R') return { data: target }
			if (path.startsWith('/certificates?')) {
				return { data: [...protectedCertificates, ...(deleted ? [] : [target])] }
			}
			if (path.startsWith('/profiles?')) return { data: protectedProfiles }
			throw new Error(`unexpected request ${method} ${path}`)
		}

		await revokeOldCiCertificate({
			request,
			targetId: target.id,
			expectedSerial: target.attributes.serialNumber,
			cutoff: new Date('2026-08-18T00:00:00Z'),
			resolveValidFrom: () => new Date('2026-08-09T17:17:51Z'),
		})
		expect(deleted).toBe(true)
	})
})
