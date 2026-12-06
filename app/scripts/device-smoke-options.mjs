// Command-line options for device-smoke.mjs and the combinations it refuses.

const USAGE = 'Usage: npm run device:smoke -- --platform android|ios [--device <name-or-id>] [--target <bundle-id>] [--out <directory>] [--workflows] [--android-local|--ios-local] [--ios-runner|--ios-xctestrun-file <path>]'
const IOS = 'ios'
const ANDROID = 'android'
const DEV_ANDROID_PACKAGE = 'de.bahnsparer.app.dev'
const PRODUCTION_APP_ID = 'de.bahnsparer.app'

const valueAfter = (argv, name) => {
	const direct = argv.find(argument => argument.startsWith(`${name}=`))
	if (direct) {
		return direct.slice(name.length + 1)
	}
	const index = argv.indexOf(name)
	return index === -1 ? null : argv[index + 1]
}

/** The smoke options read from `argv`, before any validation. */
export const readSmokeOptions = argv => ({
	platform: valueAfter(argv, '--platform'),
	requestedDevice: valueAfter(argv, '--device'),
	requestedOut: valueAfter(argv, '--out'),
	requestedXctestrun: valueAfter(argv, '--ios-xctestrun-file'),
	target: valueAfter(argv, '--target') || PRODUCTION_APP_ID,
	workflows: argv.includes('--workflows'),
	buildIosRunner: argv.includes('--ios-runner'),
	installCurrentIos: argv.includes('--ios-local'),
	installCurrentAndroid: argv.includes('--android-local'),
})

/**
 * Each refused combination with its message, in the order they are checked.
 * Only the first matching rule is reported.
 */
const RULES = [
	[options => ![ANDROID, IOS].includes(options.platform), USAGE],
	[options => options.platform !== IOS && (options.buildIosRunner || options.requestedXctestrun),
		'--ios-runner and --ios-xctestrun-file only apply to iOS.'],
	[options => options.platform !== IOS && options.installCurrentIos, '--ios-local only applies to iOS.'],
	[options => options.platform !== ANDROID && options.installCurrentAndroid,
		'--android-local only applies to Android.'],
	[options => options.installCurrentAndroid && options.target !== DEV_ANDROID_PACKAGE,
		`--android-local builds ${DEV_ANDROID_PACKAGE}; pass that package as --target.`],
	[options => options.installCurrentIos && options.target !== PRODUCTION_APP_ID,
		`--ios-local builds ${PRODUCTION_APP_ID} and cannot be combined with another --target.`],
	[options => options.buildIosRunner && options.requestedXctestrun,
		'Use --ios-runner or --ios-xctestrun-file, not both.'],
]

/** The usage error for an invalid option combination, or null when the options hold. */
export const smokeOptionsError = options => RULES.find(([refused]) => refused(options))?.[1] ?? null

/** Workflow runs mutate app state, so they need the side-by-side .dev install. */
export const workflowsTargetError = options => options.workflows && !options.target.endsWith('.dev')
	? '--workflows is limited to a side-by-side .dev install so personal app state is never used as a test fixture.'
	: null
