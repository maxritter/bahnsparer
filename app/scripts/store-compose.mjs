/*
 * Compose the store screenshot sets in the Bahnsparer look (Entwurf 2026-08-31,
 * Max chose 1a for phones and 1d for tablets): light paper ground, small
 * uppercase kicker, sentence-case Manrope headline, sage rule, navy device
 * frame around the real app rendering, fitted without cropping. Colors come from the
 * design-system tokens file, the font from the app's self-hosted Manrope -
 * no literal palette here beyond what the tokens declare.
 *
 * Replaces the storeshots-mcp caption style (baked uppercase-on-dark), which
 * cannot express this design. storeshots stays for `validate` and `showcase`.
 *
 *   node scripts/store-compose.mjs            # all 32 images into docs/store
 *   node scripts/store-compose.mjs --only 03  # one slot, all presets
 */
import { chromium } from '@playwright/test'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { STORE_LOCALES, RESULT_FIRST_ORDER, storeImageDirectory } from './store-image-sets.mjs'
import { assertCurrentCapture } from './marketing-provenance.mjs'

const appDir = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const repoDir = resolve(appDir, '..')
/*
 * Deterministic current-tree captures (store.capture.spec.ts). The older
 * device renderings under app/tmp/store-raw/renderings/ predate the 1.12
 * sort menu and carry a status-bar battery chip; deterministic captures
 * always match the shipped UI.
 */
const digest = bytes => createHash('sha256').update(bytes).digest('hex')
const scenario = JSON.parse(readFileSync(join(repoDir, 'docs/web-media/marketing-scenario.json'), 'utf8')).id
const tokensCss = readFileSync(join(repoDir, 'design/system/tokens/colors.css'), 'utf8')
const manrope = readFileSync(join(appDir, 'src/fonts/manrope-latin.woff2')).toString('base64')

/** Slot -> kicker/headline, the listing copy in sentence case (voice rule). */
const SLOTS = [
	{ id: '01', raw: '01-suche.png', kicker: 'Suchen', headline: 'Fester Tag oder Zeitraum' },
	{ id: '02', raw: '02-reisetag.png', kicker: 'Günstigster Tag', headline: 'Preise im Kalender vergleichen' },
	{ id: '03', raw: '03-verbindung.png', kicker: 'Zug wählen', headline: 'Preis, Fahrzeit, Zuverlässigkeit' },
	{ id: '04', raw: '04-buchung.png', kicker: 'Sparen · Beispielpreise', headline: 'Vor jeder Buchung geprüft' },
	{ id: '05', raw: '05-preisalarme.png', kicker: 'Preisalarm', headline: 'Neue Tiefstpreise melden' },
	{ id: '06', raw: '06-fahrten.png', kicker: 'Fahrten', headline: 'Bilanz nach jeder Fahrt' },
	{ id: '07', raw: '07-live.png', kicker: 'Live begleiten', headline: 'Ankunft und Gleis im Blick' },
	{ id: '08', raw: '08-profil.png', kicker: 'Profil', headline: 'Kein Konto, keine Werbung' },
]


const ENGLISH_CAPTIONS = [
	['Search', 'Fixed date or flexible trip'],
	['Cheapest day', 'Compare fares in the calendar'],
	['Choose a train', 'Fare, journey time, reliability'],
	['Save · Example fares', 'Checks before every booking'],
	['Fare alert', 'Get notified of new low fares'],
	['Journeys', 'Your record after every trip'],
	['Live journey', 'Arrival and platform in view'],
	['Profile', 'No account, no advertising'],
]

/*
 * Geometry is the approved mock scaled up: unit = canvas width / mock width
 * (330 for the 1a phone card, 413 for the 1d tablet card). The device is
 * wider than the remaining height so every canvas bottom-crops it.
 */
const PRESETS = [
	{ id: 'ios-6.9', storeshots: 'ios-phone', w: 1320, h: 2868, mock: 330, dev: 262, capTop: 44, kick: 8.5, head: 26, gap: 30 },
	{ id: 'android-phone', storeshots: 'android-phone', w: 1080, h: 1920, mock: 330, dev: 262, capTop: 34, kick: 8.5, head: 26, gap: 24 },
	{ id: 'ipad-13', storeshots: 'ipad-13', w: 2064, h: 2752, mock: 413, dev: 212, capTop: 40, kick: 8.5, head: 23, gap: 26 },
	{ id: 'android-tablet', storeshots: 'android-tablet', w: 1600, h: 2560, mock: 413, dev: 212, capTop: 40, kick: 8.5, head: 23, gap: 26 },
]

const page1 = (preset, slot, shotB64) => {
	const u = preset.w / preset.mock
	const devW = Math.round(preset.dev * u)
	const bezel = Math.round(7 * u)
	return `<!DOCTYPE html><html><head><meta charset="utf-8"><style>
${tokensCss}
@font-face{font-family:'Manrope';font-style:normal;font-weight:400 800;src:url(data:font/woff2;base64,${manrope}) format('woff2')}
*{margin:0;box-sizing:border-box}
body{width:${preset.w}px;height:${preset.h}px;overflow:hidden;background:var(--bg);
	font-family:'Manrope',sans-serif;display:flex;flex-direction:column;align-items:center}
.kicker{margin-top:${Math.round(preset.capTop * u)}px;font-size:${Math.round(preset.kick * u)}px;
	font-weight:800;text-transform:uppercase;letter-spacing:0.08em;color:var(--ink-muted)}
h1{margin:${Math.round(3 * u)}px 0 0;padding:0 ${Math.round(20 * u)}px;max-width:100%;
	font-size:${Math.round(preset.head * u)}px;font-weight:800;letter-spacing:-0.02em;
	line-height:1.12;text-align:center;text-wrap:balance;color:var(--ink)}
.rule{width:${Math.round(40 * u)}px;height:${Math.round(3 * u)}px;border-radius:${Math.round(2 * u)}px;
	background:var(--accent);margin-top:${Math.round(9 * u)}px}
.device{flex:none;margin-top:${Math.round(preset.gap * u)}px;width:${devW}px;padding:${bezel}px;
	background:var(--brand);border-radius:${Math.round(26 * u)}px;
	box-shadow:0 ${Math.round(18 * u)}px ${Math.round(40 * u)}px -${Math.round(24 * u)}px var(--board-shadow)}
.screen{border-radius:${Math.round(20 * u)}px;overflow:hidden;background:var(--bg);font-size:0}
.screen img{width:100%}
</style></head><body>
<p class="kicker">${slot.kicker}</p>
<h1>${slot.headline}</h1>
<div class="rule"></div>
<div class="device"><div class="screen"><img src="data:image/png;base64,${shotB64}" alt=""></div></div>
</body></html>`
}

const only = process.argv.includes('--only') ? process.argv[process.argv.indexOf('--only') + 1] : null
const manifestPath = join(repoDir, 'docs/store/composition-receipt.json')
const previous = only && existsSync(manifestPath) ? JSON.parse(readFileSync(manifestPath, 'utf8')) : { outputs: {} }
const outputs = previous.outputs
const compositorSha256 = digest(readFileSync(fileURLToPath(import.meta.url)))
const scenarioSha256 = digest(readFileSync(join(repoDir, 'docs/web-media/marketing-scenario.json')))

/** The verified capture receipt and the captioned slots of one store locale. */
const localeCaptures = locale => {
	const rawDir = join(repoDir, 'tmp/store-raw', locale === 'en-US' ? 'phone-en' : 'phone')
	const receipt = JSON.parse(readFileSync(join(rawDir, 'capture-receipt.json'), 'utf8'))
	assertCurrentCapture(repoDir, receipt)
	if (receipt.locale !== (locale === 'en-US' ? 'en' : 'de')) {
		throw new Error(`${locale}: wrong capture language`)
	}
	if (receipt.scenarioSha256 !== scenarioSha256) {
		throw new Error('Recapture after scenario changes')
	}
	const slots = SLOTS.map((slot, index) => locale === 'en-US'
		? { ...slot, kicker: ENGLISH_CAPTIONS[index][0], headline: ENGLISH_CAPTIONS[index][1] }
		: slot)
	return { rawDir, receipt, slots }
}

// A smaller store canvas must not chop a fare, condition or action.
// Fit the complete phone proportionally; captions retain their size.
const fitDevice = (page, height) => page.locator('.device').evaluate((device, canvasHeight) => {
	const rect = device.getBoundingClientRect()
	const bezel = Number.parseFloat(getComputedStyle(device).paddingTop)
	const available = canvasHeight - rect.top - 28
	if (rect.height > available) {
		device.style.width = `${(available - 2 * bezel) * 1080 / 2400 + 2 * bezel}px`
	}
}, height)

/** The rendered screen's bounds, after proving no evidence line falls off the canvas. */
const checkedScreenBounds = async (page, preset, slot, proof, receipt) => {
	const image = await page.locator('.screen img').boundingBox()
	if (!image || Math.abs(image.width / image.height - 1080 / 2400) > 0.001) {
		throw new Error(`${preset.id}/${slot.id}: stretched source`)
	}
	for (const evidence of proof.evidence) {
		const bottom = image.y + (evidence.y + evidence.height) * image.width / receipt.viewport.width
		if (bottom > preset.h) {
			throw new Error(`${preset.id}/${slot.id}: crop hides ${evidence.text.slice(0, 60)}`)
		}
	}
	return image
}

/** Render one slot on one preset, write the control and results-first images, and record both. */
const composeSlot = async ({ page, preset, slot, locale, outDir, rawDir, receipt }) => {
	const shotB64 = readFileSync(join(rawDir, slot.raw)).toString('base64')
	const proof = receipt.images[slot.raw]
	if (!proof || digest(Buffer.from(shotB64, 'base64')) !== proof.sha256) {
		throw new Error(`${slot.raw}: stale or missing receipt`)
	}
	await page.setContent(page1(preset, slot, shotB64), { waitUntil: 'networkidle' })
	await page.evaluate(() => document.fonts.ready)
	await fitDevice(page, preset.h)
	const image = await checkedScreenBounds(page, preset, slot, proof, receipt)
	const out = join(outDir, `${slot.id}.png`)
	const bytes = await page.screenshot({ clip: { x: 0, y: 0, width: preset.w, height: preset.h } })
	writeFileSync(out, bytes)
	outputs[out.slice(repoDir.length + 1)] = {
		sha256: digest(bytes), width: preset.w, height: preset.h,
		raw: slot.raw, rawSha256: proof.sha256, compositorSha256,
		locale, variant: 'control', sourceSha256: receipt.sourceSha256,
		screenBounds: image, evidence: proof.evidence,
	}
	console.log(`${locale}/${preset.id}/${slot.id}.png`)
	// The treatment changes order only. Copy the exact control bytes so
	// neither captions nor capture geometry confound the experiment.
	const position = String(RESULT_FIRST_ORDER.indexOf(slot.id) + 1).padStart(2, '0')
	const variantDir = storeImageDirectory(repoDir, preset.id, locale, 'results-first')
	mkdirSync(variantDir, { recursive: true })
	const variantPath = join(variantDir, `${position}.png`)
	writeFileSync(variantPath, bytes)
	outputs[variantPath.slice(repoDir.length + 1)] = {
		...outputs[out.slice(repoDir.length + 1)], variant: 'results-first', controlSlot: slot.id,
	}
}

/** Every requested slot of one locale on one preset, in one page. */
const composePreset = async (browser, preset, locale, captures) => {
	const outDir = storeImageDirectory(repoDir, preset.id, locale)
	mkdirSync(outDir, { recursive: true })
	const page = await browser.newPage({ viewport: { width: preset.w, height: preset.h }, deviceScaleFactor: 1 })
	const slots = captures.slots.filter(slot => !only || slot.id === only)
	for (const slot of slots) {
		await composeSlot({ page, preset, slot, locale, outDir, rawDir: captures.rawDir, receipt: captures.receipt })
	}
	await page.close()
}

const browser = await chromium.launch()
try {
	for (const locale of STORE_LOCALES) {
		const captures = localeCaptures(locale)
		for (const preset of PRESETS) {
			await composePreset(browser, preset, locale, captures)
		}
	}
} finally {
	await browser.close()
}
writeFileSync(manifestPath, JSON.stringify({ scenario, sourceSha256: Object.values(outputs)[0].sourceSha256, outputs }, null, 2) + '\n')
