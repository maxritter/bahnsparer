import { describe, expect, it } from 'vitest'

import { installedAppEvidence, iosAppBuildArgs, selectPhysicalIosDevice } from '../../scripts/ios-local.mjs'

describe('local iOS install', () => {
	it('builds the existing app scheme for the selected physical device without provisioning mutations', () => {
		const args = iosAppBuildArgs({
			deviceId: 'device-123',
			derivedDataPath: '/tmp/bahnsparer-ios',
		})

		expect(args).toContain('id=device-123')
		expect(args).toContain('App.xcworkspace')
		expect(args).toContain('/tmp/bahnsparer-ios')
		expect(args).not.toContain('-allowProvisioningUpdates')
	})

	it('selects a named attached physical iOS device', () => {
		const devices = [
			{ platform: 'ios', kind: 'simulator', booted: true, id: 'sim', name: 'iPad Simulator' },
			{ platform: 'ios', kind: 'device', booted: true, id: 'ipad', name: 'iPad von Max' },
		]

		expect(selectPhysicalIosDevice(devices, 'iPad von Max')).toMatchObject({ id: 'ipad' })
	})

	it('rejects installed metadata that differs from the built app', () => {
		const payload = {
			result: {
				apps: [{
					bundleIdentifier: 'de.bahnsparer.app',
					version: '1.5.0',
					bundleVersion: '4',
				}],
			},
		}

		expect(() => installedAppEvidence(payload, {
			bundleId: 'de.bahnsparer.app',
			version: '1.5.1',
			build: '4',
		})).toThrow('does not match')
	})
})
