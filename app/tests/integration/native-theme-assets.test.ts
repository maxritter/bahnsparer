import { access, readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import sharp from 'sharp'
import { describe, expect, it } from 'vitest'

interface AssetAppearance {
	appearance: string
	value: string
}

interface AssetImage {
	appearances?: AssetAppearance[]
	filename?: string
	scale?: string
}

interface AssetCatalog {
	images: AssetImage[]
}

const appRoot = process.cwd()
const androidResources = resolve(appRoot, 'android/app/src/main/res')
const iosAssets = resolve(appRoot, 'ios/App/App/Assets.xcassets')

const readCatalog = async (path: string): Promise<AssetCatalog> =>
	JSON.parse(await readFile(path, 'utf8')) as AssetCatalog

const appearanceFile = (catalog: AssetCatalog, value: string): string | undefined =>
	catalog.images.find(image => image.appearances?.some(item => item.value === value))?.filename

describe('native dark appearance assets', () => {
	it('keeps Android chrome, splash and themed launcher resources adaptive', async () => {
		const [styles, icon, roundIcon] = await Promise.all([
			readFile(resolve(androidResources, 'values/styles.xml'), 'utf8'),
			readFile(resolve(androidResources, 'mipmap-anydpi-v26/ic_launcher.xml'), 'utf8'),
			readFile(resolve(androidResources, 'mipmap-anydpi-v26/ic_launcher_round.xml'), 'utf8'),
		])

		expect(styles).toContain('Theme.AppCompat.DayNight.NoActionBar')
		expect(styles).toContain('<item name="android:background">@drawable/splash</item>')
		expect(icon).toContain('@mipmap/ic_launcher_monochrome')
		expect(roundIcon).toContain('@mipmap/ic_launcher_monochrome')
		await Promise.all([
			access(resolve(androidResources, 'drawable/splash.png')),
			access(resolve(androidResources, 'drawable-night/splash.png')),
		])
	})

	it('keeps iOS dark and tinted icons plus a three-scale dark splash', async () => {
		const iconDirectory = resolve(iosAssets, 'AppIcon.appiconset')
		const splashDirectory = resolve(iosAssets, 'Splash.imageset')
		const [icons, splash] = await Promise.all([
			readCatalog(resolve(iconDirectory, 'Contents.json')),
			readCatalog(resolve(splashDirectory, 'Contents.json')),
		])

		const darkIcon = appearanceFile(icons, 'dark')
		const tintedIcon = appearanceFile(icons, 'tinted')
		expect(darkIcon).toBeTruthy()
		expect(tintedIcon).toBeTruthy()
		const darkSplash = splash.images.filter(image =>
			image.appearances?.some(item => item.value === 'dark'),
		)
		expect(darkSplash.map(image => image.scale).sort()).toEqual(['1x', '2x', '3x'])

		const files = [darkIcon, tintedIcon, ...darkSplash.map(image => image.filename)]
		await Promise.all(files.map(file => access(resolve(
			file === darkIcon || file === tintedIcon ? iconDirectory : splashDirectory,
			file ?? '',
		))))

		const metadata = await sharp(resolve(iconDirectory, darkIcon ?? '')).metadata()
		expect([metadata.width, metadata.height]).toEqual([1024, 1024])
	})

	it('keeps the in-app dark mark on the exact light-mark silhouette', async () => {
		const [light, dark] = await Promise.all([
			sharp(resolve(appRoot, 'src/assets/mark.png')).ensureAlpha().raw().toBuffer({ resolveWithObject: true }),
			sharp(resolve(appRoot, 'src/assets/mark-dark.png')).ensureAlpha().raw().toBuffer({ resolveWithObject: true }),
		])

		expect(dark.info).toEqual(light.info)
		let alphaDrift = 0
		let greenDrift = 0
		let recolouredTrainPixels = 0
		for (let offset = 0; offset < light.data.length; offset += 4) {
			alphaDrift = Math.max(
				alphaDrift,
				Math.abs(dark.data[offset + 3] - light.data[offset + 3]),
			)
			if (light.data[offset + 3] < 128) continue
			const [red, green, blue] = light.data.subarray(offset, offset + 3)
			if (green > red + 8 && green > blue + 8) {
				greenDrift = Math.max(
					greenDrift,
					Math.abs(dark.data[offset] - red),
					Math.abs(dark.data[offset + 1] - green),
					Math.abs(dark.data[offset + 2] - blue),
				)
			} else if (dark.data[offset] > red + 100) {
				recolouredTrainPixels += 1
			}
		}

		expect(alphaDrift).toBe(0)
		// Adjacent train pixels can shift a green antialias sample by at most eight
		// channel levels during the shared Lanczos resize; the fill stays put.
		expect(greenDrift).toBeLessThanOrEqual(8)
		expect(recolouredTrainPixels).toBeGreaterThan(1_000)
	})
})
