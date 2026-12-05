import { describe, expect, it, vi } from 'vitest'

import {
	reconcileTestFlightMetadata,
	releaseNoteText,
	withStoreHint,
} from '../../scripts/testflight-metadata.mjs'

const description = 'Aktuelle TestFlight-Beschreibung'
const whatsNew = 'Bitte teste die aktuelle Darstellung.'
const appAttributes = {
	description,
	feedbackEmail: 'mail@maxritter.net',
	marketingUrl: 'https://bahnsparer.de',
	privacyPolicyUrl: 'https://bahnsparer.de/datenschutz',
}

const appLocalization = (attributes: Partial<typeof appAttributes>) => ({
	type: 'betaAppLocalizations',
	id: 'app-localization',
	attributes: { locale: 'de-DE', ...attributes },
})
const buildLocalization = (text: string | null) => ({
	type: 'betaBuildLocalizations',
	id: 'build-localization',
	attributes: { locale: 'de-DE', whatsNew: text },
})

describe('TestFlight tester metadata', () => {
	it('opens every What to Test with the App Store hint and keeps the note intact', () => {
		const text = withStoreHint(whatsNew)

		expect(text.startsWith('Bahnsparer gibt es regulär im App Store.')).toBe(true)
		expect(text).toContain('https://apps.apple.com/de/app/bahnsparer-zeit-geld-sparen/id6798348029')
		expect(text.endsWith(`\n\n${whatsNew}`)).toBe(true)
	})

	it('turns the authored release note into TestFlight What to Test copy', () => {
		expect(releaseNoteText('# 1.3.1\n\nDie Darstellung ist klarer.\n')).toBe(
			'Die Darstellung ist klarer.',
		)
	})

	it('updates stale app and build copy, then reads both fields back', async () => {
		const request = vi.fn()
			.mockResolvedValueOnce({ data: [appLocalization({ description: 'Alt' })] })
			.mockResolvedValueOnce({ data: {} })
			.mockResolvedValueOnce({ data: [{ id: 'build-1031', attributes: { version: '1031' } }] })
			.mockResolvedValueOnce({ data: [buildLocalization(null)] })
			.mockResolvedValueOnce({ data: {} })
			.mockResolvedValueOnce({ data: appLocalization(appAttributes) })
			.mockResolvedValueOnce({ data: buildLocalization(whatsNew) })

		await reconcileTestFlightMetadata({
			appId: 'app-id',
			buildNumber: '1031',
			description,
			whatsNew,
			request,
		})

		expect(request).toHaveBeenNthCalledWith(
			2,
			'/betaAppLocalizations/app-localization',
			expect.objectContaining({ method: 'PATCH' }),
		)
		expect(JSON.parse((request.mock.calls[1][1] as { body: string }).body)).toMatchObject({
			data: { attributes: appAttributes },
		})
		expect(request).toHaveBeenNthCalledWith(
			5,
			'/betaBuildLocalizations/build-localization',
			expect.objectContaining({ method: 'PATCH' }),
		)
		expect(JSON.parse((request.mock.calls[4][1] as { body: string }).body)).toMatchObject({
			data: { attributes: { whatsNew } },
		})
	})

	it('is read-only when TestFlight already holds the canonical copy', async () => {
		const request = vi.fn()
			.mockResolvedValueOnce({ data: [appLocalization(appAttributes)] })
			.mockResolvedValueOnce({ data: [{ id: 'build-1031', attributes: { version: '1031' } }] })
			.mockResolvedValueOnce({ data: [buildLocalization(whatsNew)] })
			.mockResolvedValueOnce({ data: appLocalization(appAttributes) })
			.mockResolvedValueOnce({ data: buildLocalization(whatsNew) })

		await reconcileTestFlightMetadata({
			appId: 'app-id',
			buildNumber: '1031',
			description,
			whatsNew,
			request,
		})

		expect(request).toHaveBeenCalledTimes(5)
		expect(request.mock.calls.some(([, init]) => init?.method === 'PATCH')).toBe(false)
		expect(request.mock.calls.some(([, init]) => init?.method === 'POST')).toBe(false)
	})
})
