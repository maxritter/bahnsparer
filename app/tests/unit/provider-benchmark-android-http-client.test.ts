import { describe, expect, it } from 'vitest'

import { validAndroidSncfWarmBrowserOptions } from '../../scripts/provider-benchmark-android-http-client.js'

describe('Android SNCF same-origin benchmark bridge', () => {
	it('accepts the persistent DOM-storage contract used by the production session', () => {
		expect(validAndroidSncfWarmBrowserOptions({
			url: 'https://www.sncf-connect.com/en-en',
			hidden: true,
			persistWebViewData: true,
			openBlankTargetInWebView: true,
		})).toBe(true)
	})

	it('rejects a storage-disabled or visible warm browser', () => {
		expect(validAndroidSncfWarmBrowserOptions({
			url: 'https://www.sncf-connect.com/en-en',
			hidden: true,
			persistWebViewData: false,
			openBlankTargetInWebView: true,
		})).toBe(false)
		expect(validAndroidSncfWarmBrowserOptions({
			url: 'https://www.sncf-connect.com/en-en',
			hidden: false,
			persistWebViewData: true,
			openBlankTargetInWebView: true,
		})).toBe(false)
	})
})
