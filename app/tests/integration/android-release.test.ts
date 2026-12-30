import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

import {
	PLAY_REVIEW_PLUGIN_CLASSPATH,
	findForbiddenDirectApkClasses,
	findMissingRuntimeClasses,
	findNativeClassReferences,
	hasCompletedActivityStart,
	hasPlayReviewSupport,
	hasStartupFailure,
	parseDefinedClasses,
	parseDexdumpClasses,
	parseJarClasses,
	parseJavaNativeSymbols,
	parseKernelPageSize,
	parseNeededLibraries,
	parseProcessPid,
	readElfIdentity,
	readElfLoadAlignments,
	retryTransientCommand,
	supportsExitInfoClear,
} from '../../scripts/verify-android-release.mjs'

const rootAndroidBuildGradlePath = resolve(process.cwd(), 'android/build.gradle')
const buildGradlePath = resolve(process.cwd(), 'android/app/build.gradle')
const localAndroidBuildScriptPath = resolve(process.cwd(), 'scripts/build-android-release-local.zsh')
const releaseWorkflowPath = resolve(process.cwd(), '../.github/workflows/release-android.yml')
const centralReleaseWorkflowPath = resolve(process.cwd(), '../.github/workflows/release.yml')
const iosReleaseWorkflowPath = resolve(process.cwd(), '../.github/workflows/release-ios.yml')
const iosExportOptionsPath = resolve(process.cwd(), 'ios/App/ExportOptions.plist')
const desktopReleaseWorkflowPath = resolve(
	process.cwd(),
	'../.github/workflows/release-desktop.yml',
)
const electronBuilderPath = resolve(process.cwd(), 'electron-builder.yml')
const testflightHandoffWorkflowPath = resolve(
	process.cwd(),
	'../.github/workflows/testflight-handoff.yml',
)
const finalizeReleaseWorkflowPath = resolve(
	process.cwd(),
	'../.github/workflows/finalize-release.yml',
)
const appCiWorkflowPath = resolve(process.cwd(), '../.github/workflows/ci-app.yml')
const siteCiWorkflowPath = resolve(process.cwd(), '../.github/workflows/ci-site.yml')
const ciWorkflowPath = resolve(process.cwd(), '../.github/workflows/ci.yml')
const deviceMatrixWorkflowPath = resolve(process.cwd(), '../.github/workflows/device-matrix.yml')
const nativeE2eWorkflowPath = resolve(process.cwd(), '../.github/workflows/native-e2e.yml')
const visualQaWorkflowPath = resolve(process.cwd(), '../.github/workflows/visual-qa.yml')
const agentsPath = resolve(process.cwd(), '../AGENTS.md')
const cicdSetupPath = resolve(process.cwd(), '../docs/cicd-setup.md')
const releaseSkillPath = resolve(
	process.cwd(),
	'../.agents/skills/bahnsparer-release/SKILL.md',
)
const releaseRegressionPromptsPath = resolve(
	process.cwd(),
	'../.agents/skills/bahnsparer-release/references/regression-prompts.md',
)
const projectRulePath = resolve(
	process.cwd(),
	'../.claude/rules/bahnsparer-project.md',
)
const mobileToolingRulePath = resolve(
	process.cwd(),
	'../.claude/rules/bahnsparer-mobile-tooling.md',
)
const iosRulePath = resolve(process.cwd(), '../.claude/rules/bahnsparer-ios.md')
const releaseReadbackPath = resolve(
	process.cwd(),
	'../.agents/skills/bahnsparer-release/references/readback.md',
)
const localReleaseScriptPath = resolve(process.cwd(), 'scripts/release-local.mjs')
const appStorePreviewScriptPath = resolve(process.cwd(), 'scripts/appstore-preview.mjs')
const linuxRuntimeDockerfilePath = resolve(
	process.cwd(),
	'docker/linux-x64-runtime.Dockerfile',
)
const localDesktopBuildScriptPath = resolve(
	process.cwd(),
	'scripts/build-desktop-release-local.zsh',
)
const androidReleaseExercisePath = resolve(
	process.cwd(),
	'scripts/exercise-android-release.sh',
)
const androidReleaseVerifierPath = resolve(
	process.cwd(),
	'scripts/verify-android-release.mjs',
)
const playStoreAssetsPath = resolve(process.cwd(), 'scripts/play-store-assets.mjs')
const playApiPath = resolve(process.cwd(), 'scripts/play-api.mjs')
const playReleasePath = resolve(process.cwd(), 'scripts/play-release.mjs')
const testflightExternalPath = resolve(process.cwd(), 'scripts/testflight-external.mjs')
const testflightUploadPath = resolve(process.cwd(), 'scripts/testflight-upload.mjs')
const hasPrivateReleaseSurface = existsSync(centralReleaseWorkflowPath) && existsSync(agentsPath)
const privateIt = hasPrivateReleaseSurface ? it : it.skip

describe('Mobile release packaging', () => {
	it('obfuscates third-party bytecode while every bridge package stays readable', async () => {
		const [buildGradle, proguardRules] = await Promise.all([
			readFile(buildGradlePath, 'utf8'),
			readFile(resolve(process.cwd(), 'android/app/proguard-rules.pro'), 'utf8'),
		])

		expect(buildGradle).toMatch(/minifyEnabled\s*=\s*true/)
		expect(buildGradle).toMatch(/shrinkResources\s*=\s*false/)
		// Capacitor instantiates plugins by class name, the runner resolves JNI
		// names and verify-android-release.mjs compares these packages against
		// the debug build, so each one needs a complete keep rule.
		for (const packagePrefix of [
			'com.getcapacitor',
			'com.capacitorjs.plugins',
			'de.bahnsparer.app',
			'io.ionic',
			'ee.forgr.capacitor_inappbrowser',
			'com.getcapacitor.community',
		]) {
			expect(proguardRules).toContain(`-keep class ${packagePrefix}.** { *; }`)
		}
	})

	it('keeps direct Android APKs free of Google Play Services while preserving Play In-App Review for Play AABs', async () => {
		const [rootGradle, appGradle, localAndroidBuild] = await Promise.all([
			readFile(rootAndroidBuildGradlePath, 'utf8'),
			readFile(buildGradlePath, 'utf8'),
			readFile(localAndroidBuildScriptPath, 'utf8'),
		])

		expect(rootGradle).not.toContain('com.google.gms:google-services')
		expect(appGradle).not.toContain('com.google.gms.google-services')
		expect(appGradle).toContain("project.findProperty('playStore') ?: 'false'")
		expect(appGradle).toContain("':capacitor-community-in-app-review'")
		expect(appGradle).toContain("exclude group: 'com.google.android.gms'")
		expect(appGradle).toContain("exclude group: 'com.google.android.play'")
		expect(appGradle).toContain("task.inputs.property('playStoreBuild', playStoreBuild)")
		expect(appGradle).toContain("it.pkg != '@capacitor-community/in-app-review'")

		const assembleInvocation = localAndroidBuild.slice(
			localAndroidBuild.indexOf('./gradlew :app:assembleRelease'),
			localAndroidBuild.indexOf('./gradlew :app:bundleRelease'),
		)
		const bundleInvocation = localAndroidBuild.slice(
			localAndroidBuild.indexOf('./gradlew :app:bundleRelease'),
			localAndroidBuild.indexOf('AAB='),
		)
		expect(assembleInvocation).not.toContain('-PplayStore=true')
		expect(bundleInvocation).toContain('-PplayStore=true')
		expect(localAndroidBuild).toContain('--expect-play-review true')

		expect(
			findForbiddenDirectApkClasses([
				'de.bahnsparer.app.MainActivity',
				'com.getcapacitor.Bridge',
				'org.chromium.net.CronetEngine',
			]),
		).toEqual([])
		expect(
			findForbiddenDirectApkClasses([
				'de.bahnsparer.app.MainActivity',
				'com.google.android.gms.tasks.Task',
				'com.google.android.play.core.review.ReviewManager',
				PLAY_REVIEW_PLUGIN_CLASSPATH,
			]),
		).toEqual([
			PLAY_REVIEW_PLUGIN_CLASSPATH,
			'com.google.android.gms.tasks.Task',
			'com.google.android.play.core.review.ReviewManager',
		])
		expect(
			hasPlayReviewSupport(
				new Set([
					PLAY_REVIEW_PLUGIN_CLASSPATH,
					'com.google.android.play.core.review.ReviewManager',
				]),
			),
		).toBe(true)
		expect(
			hasPlayReviewSupport(
				new Set([
					PLAY_REVIEW_PLUGIN_CLASSPATH,
					'com.google.android.play.core.common.PlayCoreDialogWrapperActivity',
				]),
			),
		).toBe(true)
		expect(
			hasPlayReviewSupport(
				new Set([
					PLAY_REVIEW_PLUGIN_CLASSPATH,
					'com.google.android.play.core.splitinstall.SplitInstallManager',
				]),
			),
		).toBe(false)
		expect(hasPlayReviewSupport(new Set(['de.bahnsparer.app.MainActivity']))).toBe(false)
		expect(hasPlayReviewSupport(new Set([PLAY_REVIEW_PLUGIN_CLASSPATH]))).toBe(false)
	})

	privateIt('keeps the Android fallback workflow split between FOSS APK and Play-Review AAB', async () => {
		const releaseWorkflow = await readFile(releaseWorkflowPath, 'utf8')
		const buildBlock = releaseWorkflow.slice(
			releaseWorkflow.indexOf('name: Build the release APK and AAB'),
			releaseWorkflow.indexOf('name: Refuse to publish a debug-signed or unsigned APK'),
		)
		const assembleIndex = buildBlock.indexOf('./gradlew :app:assembleRelease')
		const bundleIndex = buildBlock.indexOf('./gradlew :app:bundleRelease')
		expect(assembleIndex).toBeGreaterThan(-1)
		expect(bundleIndex).toBeGreaterThan(assembleIndex)
		expect(buildBlock.slice(assembleIndex, bundleIndex)).not.toContain('-PplayStore=true')
		expect(buildBlock.slice(bundleIndex)).toContain('-PplayStore=true')
		expect(releaseWorkflow).toContain('--expect-play-review true')
	})

	privateIt('does not upload R8 mapping output from the release workflow', async () => {
		const releaseWorkflow = await readFile(releaseWorkflowPath, 'utf8')

		expect(releaseWorkflow).not.toContain('outputs/mapping/release/mapping.txt')
	})

	privateIt('keeps every Android emulator in the opt-in exhaustive audit', async () => {
		const [releaseWorkflow, releaseExercise, releaseVerifier, centralReleaseWorkflow] = await Promise.all([
			readFile(releaseWorkflowPath, 'utf8'),
			readFile(androidReleaseExercisePath, 'utf8'),
			readFile(androidReleaseVerifierPath, 'utf8'),
			readFile(centralReleaseWorkflowPath, 'utf8'),
		])

		expect(releaseWorkflow).not.toContain('Advisory Android 16 clean-install smoke')
		expect(releaseWorkflow).toContain('Audit the signed release on Android 16 with 16 KB pages')
		expect(releaseWorkflow).toContain('target: google_apis_ps16k')
		const android16Audit = releaseWorkflow.slice(
			releaseWorkflow.indexOf('name: Audit the signed release on Android 16 with 16 KB pages'),
			releaseWorkflow.indexOf('name: Scan the packaged APK for secrets'),
		)
		expect(android16Audit).toContain('ram-size: 4096M')
		expect(releaseExercise).toContain('--expected-api 36')
		expect(releaseExercise).toContain('--expected-abi x86_64')
		expect(releaseExercise).toContain('--expected-page-size 16384')
		expect(releaseExercise).toContain('bundletool-all-1.18.3.jar')
		expect(releaseWorkflow).toContain(
			'a099cfa1543f55593bc2ed16a70a7c67fe54b1747bb7301f37fdfd6d91028e29',
		)
		expect(releaseExercise).toContain('build-apks')
		expect(releaseExercise).toContain('install-apks')
		expect(releaseExercise).toContain("grep -qx 'splits/base-x86_64.apk'")
		expect(releaseExercise).toContain('--install existing')
		expect(releaseWorkflow).toContain("jq -er '.apk.url'")
		expect(releaseWorkflow).toContain('sha256sum --check --strict')
		expect(releaseWorkflow).toContain('manifest version-code "$PREVIOUS_APK"')
		expect(releaseExercise).toContain('previous-public.apk')
		expect(releaseWorkflow).not.toContain('PREVIOUS_APK="$GITHUB_WORKSPACE/site/public/bahnsparer.apk"')
		expect(releaseExercise).toContain('install -r "$RELEASE_APK"')
		expect(releaseVerifier).toContain("'clear-exit-info', PACKAGE_NAME")
		expect(releaseVerifier.indexOf("'clear-exit-info', PACKAGE_NAME")).toBeLessThan(
			releaseVerifier.indexOf("'logcat', '-b', 'main'"),
		)
		expect(releaseWorkflow).toContain('RELEASE_VERSION_CODE: ${{ steps.version.outputs.code }}')
		expect(releaseExercise).toContain('[ "$RELEASE_VERSION_CODE" -le "$PREVIOUS_VERSION_CODE" ]')
		expect(releaseWorkflow).toContain("STARTUP_ATTEMPTS: '10'")
		expect(releaseWorkflow).toContain('emulator-boot-timeout: 600')
		expect(releaseWorkflow).toContain('name: Fetch verified bundletool\n        if: inputs.runtime_audit == true')
		expect(releaseWorkflow).toContain('name: Fetch the verified currently public APK\n        if: inputs.runtime_audit == true')
		expect(centralReleaseWorkflow).toContain(
			'name: Require exact native evidence for exhaustive Android releases',
		)
		expect(centralReleaseWorkflow).toContain(
			'gh run list --workflow native-e2e.yml',
		)
		expect(centralReleaseWorkflow).toContain(
			'Android - UIAutomator and Maestro offline',
		)
		expect(centralReleaseWorkflow).toContain("ANDROID_RESULT\" = 'success'")
		expect(centralReleaseWorkflow).toContain(
			"steps.decide.outputs.android_runtime_audit == 'true'",
		)
		expect(centralReleaseWorkflow).toContain('name: Record the dispatch-to-release duration')
		expect(centralReleaseWorkflow).toContain("BUDGET=1800")
		expect(centralReleaseWorkflow).toContain("BUDGET=900")
		expect(centralReleaseWorkflow).toContain('approved_epoch: ${{ steps.record.outputs.epoch }}')
		expect(centralReleaseWorkflow).toContain('APPROVED_EPOCH: ${{ needs.approve.outputs.approved_epoch }}')
		expect(centralReleaseWorkflow).toContain('Release exceeded the $LABEL execution budget')
	})

	privateIt('cold-starts the signed release APK on the oldest supported 32-bit Android runtime', async () => {
		const [releaseWorkflow, releaseExercise] = await Promise.all([
			readFile(releaseWorkflowPath, 'utf8'),
			readFile(androidReleaseExercisePath, 'utf8'),
		])

		expect(releaseWorkflow).toContain('Exercise the signed release APK on Android 7')
		const legacyBlock = releaseWorkflow.slice(
			releaseWorkflow.indexOf('name: Exercise the signed release APK on Android 7'),
			releaseWorkflow.indexOf('name: Fetch verified bundletool'),
		)
		expect(legacyBlock).toContain('if: inputs.runtime_audit == true')
		expect(releaseWorkflow).toContain('api-level: 24')
		expect(releaseWorkflow).toContain('arch: x86')
		expect(releaseExercise).toContain('--expected-api 24')
		expect(releaseExercise).toContain('--expected-abi x86')
		expect(releaseExercise).toContain('--expected-page-size 4096')
		expect(releaseWorkflow.indexOf('Exercise the signed release APK on Android 7')).toBeLessThan(
			releaseWorkflow.indexOf('Publish to Play'),
		)
	})

	privateIt('passes one self-contained POSIX command to each Android emulator action', async () => {
		const [nativeE2eWorkflow, releaseWorkflow, releaseExercise] = await Promise.all([
			readFile(nativeE2eWorkflowPath, 'utf8'),
			readFile(releaseWorkflowPath, 'utf8'),
			readFile(androidReleaseExercisePath, 'utf8'),
		])
		const action =
			'uses: ReactiveCircus/android-emulator-runner@a421e43855164a8197daf9d8d40fe71c6996bb0d'
		const actionBlocks = [nativeE2eWorkflow, releaseWorkflow].flatMap((workflow) =>
			workflow
				.split(action)
				.slice(1)
				.map((remainder) => remainder.split('\n      - ')[0]),
		)
		const commands = actionBlocks.map((block) => block.match(/\n {10}script: ([^\n]+)\n/)?.[1])

		expect(commands).toHaveLength(3)
		expect(commands.every(Boolean)).toBe(true)
		expect(commands).toContain(
			'sh "$GITHUB_WORKSPACE/app/scripts/exercise-android-release.sh" legacy',
		)
		expect(commands).toContain(
			'sh "$GITHUB_WORKSPACE/app/scripts/exercise-android-release.sh" current',
		)
		expect(releaseExercise).toContain('set -eu')
		expect(releaseExercise).toContain('build-apks')
		expect(releaseExercise).toContain('install-apks')
		expect(releaseExercise).not.toContain('pipefail')
	})

	privateIt('syncs Capacitor before clean-checkout Android test builds', async () => {
		const [nativeE2eWorkflow, deviceMatrixWorkflow] = await Promise.all([
			readFile(nativeE2eWorkflowPath, 'utf8'),
			readFile(deviceMatrixWorkflowPath, 'utf8'),
		])

		const nativeE2eBuild = nativeE2eWorkflow.slice(
			nativeE2eWorkflow.indexOf('name: Build web assets and sync the native project'),
			nativeE2eWorkflow.indexOf('name: Assemble the debug APK'),
		)
		const deviceMatrixBuild = deviceMatrixWorkflow.slice(
			deviceMatrixWorkflow.indexOf('name: Build app and instrumentation APKs'),
			deviceMatrixWorkflow.indexOf('name: Run one current virtual phone'),
		)

		expect(nativeE2eBuild).toContain('run: npm ci && npm run sync')
		expect(nativeE2eBuild).not.toContain('cap copy android')
		expect(deviceMatrixBuild).toContain('npm run sync')
		expect(deviceMatrixBuild).not.toContain('cap copy android')
		expect(deviceMatrixBuild.indexOf('npm run sync')).toBeLessThan(
			deviceMatrixBuild.indexOf(':app:assembleDebug'),
		)
	})

	privateIt('selects the stable Ubuntu mirror before installing browser dependencies', async () => {
		const appCiWorkflow = await readFile(appCiWorkflowPath, 'utf8')
		const stableMirror = 'https://archive.ubuntu.com/ubuntu/'
		const azureMirror = 'azure.archive.ubuntu.com/ubuntu/'
		const playwrightInstall = 'npx playwright install --with-deps chromium'

		expect(appCiWorkflow).toContain(`grep -Fq '${stableMirror}'`)
		expect(appCiWorkflow).toContain(`\\|${azureMirror}|d`)
		expect(appCiWorkflow).toContain('if-no-files-found: warn')
		expect(appCiWorkflow.indexOf(stableMirror)).toBeLessThan(
			appCiWorkflow.indexOf(playwrightInstall),
		)
		expect(appCiWorkflow.indexOf(azureMirror)).toBeLessThan(
			appCiWorkflow.indexOf(playwrightInstall),
		)
	})

	privateIt('reclaims hosted-runner disk after installing every emulator image', async () => {
		const [nativeE2eWorkflow, releaseWorkflow] = await Promise.all([
			readFile(nativeE2eWorkflowPath, 'utf8'),
			readFile(releaseWorkflowPath, 'utf8'),
		])
		const emulatorAction =
			'uses: ReactiveCircus/android-emulator-runner@a421e43855164a8197daf9d8d40fe71c6996bb0d'

		expect(nativeE2eWorkflow.match(new RegExp(emulatorAction, 'g'))).toHaveLength(1)
		expect(nativeE2eWorkflow.match(/pre-emulator-launch-script: \|/g)).toHaveLength(1)
		expect(nativeE2eWorkflow.match(/sudo rm -rf \/usr\/share\/dotnet/g)).toHaveLength(1)
		expect(nativeE2eWorkflow.match(/AVAILABLE_KIB.*8388608/g)).toHaveLength(1)
		expect(releaseWorkflow.match(new RegExp(emulatorAction, 'g'))).toHaveLength(2)
		expect(releaseWorkflow.match(/pre-emulator-launch-script: \|/g)).toHaveLength(2)
		expect(releaseWorkflow.match(/sudo rm -rf \/usr\/share\/dotnet/g)).toHaveLength(2)
		expect(releaseWorkflow.match(/AVAILABLE_KIB.*8388608/g)).toHaveLength(2)
	})

	privateIt('enables KVM only for the opt-in blocking release emulators', async () => {
		const releaseWorkflow = await readFile(releaseWorkflowPath, 'utf8')
		const enableKvm = 'name: Enable KVM for release emulators'
		const firstEmulator = 'name: Exercise the signed release APK on Android 7'
		const currentEmulator = 'name: Audit the signed release on Android 16 with 16 KB pages'
		const kvmBlock = releaseWorkflow.slice(
			releaseWorkflow.indexOf(enableKvm),
			releaseWorkflow.indexOf(firstEmulator),
		)

		expect(releaseWorkflow.match(/KERNEL=="kvm"/g)).toHaveLength(1)
		expect(kvmBlock).toContain('if: inputs.runtime_audit == true')
		expect(releaseWorkflow).toContain('sudo udevadm trigger --name-match=kvm')
		expect(releaseWorkflow.indexOf(enableKvm)).toBeLessThan(
			releaseWorkflow.indexOf(firstEmulator),
		)
		expect(releaseWorkflow.indexOf(enableKvm)).toBeLessThan(
			releaseWorkflow.indexOf(currentEmulator),
		)
	})

	privateIt('keeps slow native UI proof outside ordinary CI and requires it only for exhaustive releases', async () => {
		const [appCiWorkflow, nativeE2eWorkflow, releaseWorkflow, centralReleaseWorkflow] = await Promise.all([
			readFile(appCiWorkflowPath, 'utf8'),
			readFile(nativeE2eWorkflowPath, 'utf8'),
			readFile(releaseWorkflowPath, 'utf8'),
			readFile(centralReleaseWorkflowPath, 'utf8'),
		])

		expect(appCiWorkflow).not.toContain('native_e2e:')
		expect(appCiWorkflow).not.toContain('android-e2e:')
		expect(nativeE2eWorkflow).toContain('workflow_dispatch:')
		expect(nativeE2eWorkflow).toContain('schedule:')
		expect(nativeE2eWorkflow).toContain("inputs.platform || 'automatic'")
		expect(nativeE2eWorkflow).toContain("cancel-in-progress: ${{ github.event_name != 'workflow_dispatch' }}")
		expect(nativeE2eWorkflow).toContain("- 'app/android/**'")
		expect(nativeE2eWorkflow).not.toContain("- 'app/ios/**'")
		expect(nativeE2eWorkflow).not.toContain('continue-on-error: true')
		expect(nativeE2eWorkflow).not.toContain('--analyze')
		expect(nativeE2eWorkflow).not.toContain('CODE_SIGNING_ALLOWED=NO')
		expect(nativeE2eWorkflow).toContain('--allow-clear-state --out "$GITHUB_WORKSPACE/tmp/maestro/ios"')
		expect(releaseWorkflow).not.toContain('native-e2e.yml')
		expect(centralReleaseWorkflow).toContain('gh run list --workflow native-e2e.yml')
		expect(centralReleaseWorkflow).toContain("android_runtime_audit == 'true'")
		expect(releaseWorkflow).toContain('runtime_audit:')
		expect(releaseWorkflow).toContain('Exercise the signed release APK on Android 7')
		expect(releaseWorkflow).not.toContain('Advisory Android 16 clean-install smoke')
		expect(releaseWorkflow).toContain('Audit the signed release on Android 16 with 16 KB pages')
	})

	privateIt('uses virtual native gates and never blocks a release on physical hardware availability', async () => {
		const [agents, releaseSkill, mobileToolingRule, iosRule] = await Promise.all([
			readFile(agentsPath, 'utf8'),
			readFile(releaseSkillPath, 'utf8'),
			readFile(mobileToolingRulePath, 'utf8'),
			readFile(iosRulePath, 'utf8'),
		])

		for (const source of [agents, releaseSkill, mobileToolingRule, iosRule]) {
			expect(source).toMatch(/physical devices?.*never block/i)
		}
		for (const source of [agents, releaseSkill, mobileToolingRule]) {
			expect(source).toContain('Android emulator')
			expect(source).toContain('iOS simulator')
		}
		expect(iosRule).toContain('iOS simulator')
		expect(agents).not.toContain('A missing device, signing failure or\n  runner timeout remains an open gate.')
		expect(releaseSkill).not.toContain('Matching local exact-current-tree native/device proof')
	})

	privateIt('keeps functional CI automatic and pixel baselines manual', async () => {
		const [appCiWorkflow, siteCiWorkflow, visualQaWorkflow, ciWorkflow, centralReleaseWorkflow] = await Promise.all([
			readFile(appCiWorkflowPath, 'utf8'),
			readFile(siteCiWorkflowPath, 'utf8'),
			readFile(visualQaWorkflowPath, 'utf8'),
			readFile(ciWorkflowPath, 'utf8'),
			readFile(centralReleaseWorkflowPath, 'utf8'),
		])
		const appJob = appCiWorkflow.slice(
			appCiWorkflow.indexOf('\n  app:'),
			appCiWorkflow.indexOf('\n  browser:'),
		)
		const browserJob = appCiWorkflow.slice(
			appCiWorkflow.indexOf('\n  browser:'),
		)
		const siteJob = siteCiWorkflow.slice(siteCiWorkflow.indexOf('\n  site:'))

		expect(appJob).toContain('npm run check:source && npm run images:check && npm run build')
		expect(appJob).not.toContain('playwright install')
		expect(appJob).not.toContain('npm run test:visual')
		expect(browserJob).toContain('npx playwright install --with-deps chromium')
		expect(browserJob).toContain('npm run test:layout')
		expect(browserJob).not.toContain('npm run test:visual')
		expect(browserJob).toContain('npm run test:e2e:browser')
		expect(browserJob).not.toContain('needs: app')
		expect(appCiWorkflow).not.toContain('visual_qa:')
		expect(appCiWorkflow).not.toContain('npm run test:visual')
		expect(siteJob).not.toContain('playwright install')
		expect(siteJob).not.toContain('bun run test:visual')
		expect(siteCiWorkflow).not.toContain('visual_qa:')
		expect(siteCiWorkflow).not.toContain('bun run test:visual')
		expect(visualQaWorkflow).toContain('workflow_dispatch:')
		expect(visualQaWorkflow).not.toContain('\n  push:')
		expect(visualQaWorkflow).not.toContain('\n  schedule:')
		expect(visualQaWorkflow).toContain("group: visual-qa-${{ github.ref }}")
		expect(visualQaWorkflow).toContain('npm run test:visual')
		expect(visualQaWorkflow).toContain('bun run test:visual')
		expect(visualQaWorkflow).not.toContain('npm run test:e2e:browser')
		expect(centralReleaseWorkflow).not.toContain('visual-qa.yml')
		expect(centralReleaseWorkflow).not.toContain('test:visual')
		expect(appCiWorkflow).not.toContain('\n  android-debug:')
		for (const workflow of [
			'release.yml',
			'release-android.yml',
			'release-desktop.yml',
			'release-ios.yml',
			'finalize-release.yml',
			'testflight-handoff.yml',
		]) {
			expect(appCiWorkflow).not.toContain(`'.github/workflows/${workflow}'`)
		}
		expect(ciWorkflow).toContain('name: Release workflow contracts')
		expect(ciWorkflow).toContain('tests/integration/android-release.test.ts')
		expect(ciWorkflow).toContain('tests/unit/testflight-metadata.test.ts')
		expect(ciWorkflow).toContain('tests/unit/testflight-upload.test.ts')
	})

	it('keeps the Capacitor security scan inside an already billed app job', async () => {
		const appCiWorkflow = await readFile(appCiWorkflowPath, 'utf8')
		const appJob = appCiWorkflow.slice(
			appCiWorkflow.indexOf('\n  app:'),
			appCiWorkflow.indexOf('\n  browser:'),
		)

		expect(appCiWorkflow).not.toContain('\n  capgo-sec:')
		expect(appJob).toContain('npx -y @capgo/capgo-sec@1.1.3 scan')
	})

	privateIt('keeps fast runtime contracts and optional exhaustive debug parity', async () => {
		const releaseWorkflow = await readFile(releaseWorkflowPath, 'utf8')

		expect(releaseWorkflow).toContain('assembleDebug')
		expect(releaseWorkflow).toContain('if: inputs.runtime_audit == true')
		expect(releaseWorkflow).toContain('scripts/verify-android-release.mjs" classes')
		expect(releaseWorkflow).toContain('REFERENCE_ARGS=(--reference-apk "$DEBUG_APK")')
		expect(releaseWorkflow).toContain('"${REFERENCE_ARGS[@]}"')
		expect(releaseWorkflow).toContain('--dexdump')
		expect(releaseWorkflow).toContain('--objdump')
		expect(releaseWorkflow).toContain('--runtime-aar')
		expect(releaseWorkflow).toContain('--release-apk')
		expect(releaseWorkflow).toContain('--release-aab')
	})

	privateIt('reconciles Play publication and unchanged artwork without duplicate uploads', async () => {
		const [androidWorkflow, playRelease, playAssets] = await Promise.all([
			readFile(releaseWorkflowPath, 'utf8'),
			readFile(playReleasePath, 'utf8'),
			readFile(playStoreAssetsPath, 'utf8'),
		])

		expect(playRelease).toContain('already exists - reusing the accepted bundle')
		expect(playRelease).toContain("production: ['production', 'alpha', 'internal']")
		expect(playRelease).toContain("alpha: ['alpha', 'internal']")
		expect(playRelease).toContain("internal: ['internal']")
		expect(playRelease).toContain('for (const targetTrack of targetTracks)')
		expect(playRelease).toContain('read-back passed')
		expect(playAssets).toContain('Play Store images already match the repository - no upload needed')
		expect(playAssets).toContain("icon: [join(REPO, 'site', 'public', 'icon-512.png')]")
		expect(androidWorkflow).toContain('Reconcile Play screenshots and feature graphic')
		expect(androidWorkflow).toContain('node scripts/play-store-assets.mjs')
	})

	it('detects stripped runtime classes and unsafe 64-bit ELF alignment', () => {
		const reference = parseDefinedClasses([
			'C d 1 1 1 com.getcapacitor.Bridge',
			'C d 1 1 1 io.ionic.android_js_engine.NativeWebAPI',
			'C d 1 1 1 androidx.core.app.ActivityCompat',
		].join('\n'))
		const release = parseDefinedClasses('C d 1 1 1 com.getcapacitor.Bridge')

		expect(findMissingRuntimeClasses(reference, release)).toEqual([
			'io.ionic.android_js_engine.NativeWebAPI',
		])
		expect(
			parseDexdumpClasses("  Class descriptor  : 'Lio/ionic/android_js_engine/NativeWebAPI;'")
		).toEqual(new Set(['io.ionic.android_js_engine.NativeWebAPI']))
		expect(
			parseProcessPid('USER PID PPID NAME\nu0_a100 4242 1 de.bahnsparer.app'),
		).toBe('4242')
		expect(
			parseJarClasses([
				'io/ionic/android_js_engine/NativeWebAPI.class',
				'META-INF/MANIFEST.MF',
			]),
		).toEqual(new Set(['io.ionic.android_js_engine.NativeWebAPI']))
		expect(
			hasStartupFailure({
				crashLog: '',
				exitInfo: 'process=de.bahnsparer.app reason=5 (APP CRASH(NATIVE))',
				startupLog: '',
			}),
		).toBe(true)
		expect(parseKernelPageSize('KernelPageSize:        4 kB')).toBe('4096')
		expect(supportsExitInfoClear('29')).toBe(false)
		expect(supportsExitInfoClear('30')).toBe(true)
		expect(supportsExitInfoClear('36')).toBe(true)
		expect(supportsExitInfoClear('invalid')).toBe(false)
		expect(
			parseJavaNativeSymbols('00000000 g DF .text 00000010 Java_io_ionic_Runner_init'),
		).toEqual(new Set(['Java_io_ionic_Runner_init']))
		expect(
			parseNeededLibraries('  NEEDED       libandroid.so\n  NEEDED       libJSEngine.so'),
		).toEqual(new Set(['libandroid.so', 'libJSEngine.so']))
		expect(
			findNativeClassReferences(
				Buffer.from('prefix\0io/ionic/android_js_engine/NativeWebAPI\0suffix'),
			),
		).toEqual(new Set(['io/ionic/android_js_engine/NativeWebAPI']))
		expect(
			hasStartupFailure({
				crashLog: '',
				exitInfo: 'process=de.bahnsparer.app reason=6 (ANR)',
				startupLog: '',
			}),
		).toBe(true)

		const elf64 = Buffer.alloc(64 + 56)
		elf64.set([0x7f, 0x45, 0x4c, 0x46, 2, 1])
		elf64.writeBigUInt64LE(64n, 32)
		elf64.writeUInt16LE(56, 54)
		elf64.writeUInt16LE(1, 56)
		elf64.writeUInt16LE(183, 18)
		elf64.writeUInt32LE(1, 64)
		elf64.writeBigUInt64LE(4096n, 64 + 48)

		expect(readElfLoadAlignments(elf64)).toEqual([4096])
		expect(readElfIdentity(elf64)).toEqual({ elfClass: 2, machine: 183 })
	})

	it('continues after an Android 7 activity-idle timeout only when the exact launch completed', () => {
		expect(hasCompletedActivityStart('Status: ok\nActivity: de.bahnsparer.app/.MainActivity')).toBe(
			true,
		)
		expect(
			hasCompletedActivityStart(
				'Status: timeout\nActivity: de.bahnsparer.app/.MainActivity\nWaitTime: 13028\nComplete',
			),
		).toBe(true)
		expect(
			hasCompletedActivityStart(
				'Status: timeout\nActivity: de.bahnsparer.app/.OtherActivity\nComplete',
			),
		).toBe(false)
		expect(
			hasCompletedActivityStart('Status: timeout\nActivity: de.bahnsparer.app/.MainActivity'),
		).toBe(false)
	})

	it('retries transient adb evidence reads without weakening crash detection', async () => {
		let attempts = 0
		const pauses: number[] = []
		const output = await retryTransientCommand({
			attempts: 3,
			delayMs: 250,
			pause: async (delay) => {
				pauses.push(delay)
			},
			runCommand: () => {
				attempts += 1
				if (attempts < 3) throw new Error('adb logcat exited 1')
				return 'clean logcat evidence'
			},
		})

		expect(output).toBe('clean logcat evidence')
		expect(attempts).toBe(3)
		expect(pauses).toEqual([250, 250])
	})

	it('fails closed when every adb evidence read fails', async () => {
		await expect(
			retryTransientCommand({
				attempts: 3,
				delayMs: 0,
				pause: async () => {},
				runCommand: () => {
					throw new Error('adb logcat exited 1')
				},
			}),
		).rejects.toThrow('adb logcat exited 1')
	})

	it('uses the OAuth JWT bearer grant for the atomic Play asset publisher', async () => {
		const publisher = await readFile(playApiPath, 'utf8')

		expect(publisher).toContain('urn:ietf:params:oauth:grant-type:jwt-bearer')
		expect(publisher).not.toContain('urn:ietf:params:oauth2:grant-type:jwt-bearer')
	})

	it('unwraps the Play ImagesUploadResponse before verifying its hash', async () => {
		const publisher = await readFile(playStoreAssetsPath, 'utf8')

		expect(publisher).toContain('const image = result.image ?? result')
		expect(publisher).toContain('image.sha256?.toLowerCase()')
	})

	privateIt('requires a new visible version name for a replacement public build', async () => {
		const releaseWorkflow = await readFile(releaseWorkflowPath, 'utf8')

		expect(releaseWorkflow).toContain('NAME: ${{ steps.version.outputs.name }}')
		expect(releaseWorkflow).toContain('[ "$NAME" = "$PUBLISHED_NAME" ]')
		expect(releaseWorkflow).toContain('A replacement build needs a new version name')
	})

	privateIt('fails closed without Play credentials and preserves artifacts before publishing', async () => {
		const releaseWorkflow = await readFile(releaseWorkflowPath, 'utf8')
		const apkArtifact = releaseWorkflow.indexOf('name: release-apk')
		const aabArtifact = releaseWorkflow.indexOf('name: release-aab')
		const playPublish = releaseWorkflow.indexOf('name: Publish to Play')

		expect(releaseWorkflow).toContain('certificate SHA-256 digest: $EXPECTED_CERT')
		expect(releaseWorkflow).toContain('SHA256: $EXPECTED_CERT')
		expect(releaseWorkflow).not.toContain('PLAY_SERVICE_ACCOUNT_JSON_BASE64 is empty - skipping')
		expect(apkArtifact).toBeGreaterThanOrEqual(0)
		expect(aabArtifact).toBeGreaterThanOrEqual(0)
		expect(playPublish).toBeGreaterThanOrEqual(0)
		expect(apkArtifact).toBeLessThan(playPublish)
		expect(aabArtifact).toBeLessThan(playPublish)
	})

	privateIt('validates a new authored version before any platform release starts', async () => {
		const centralWorkflow = await readFile(centralReleaseWorkflowPath, 'utf8')
		const authoredGuard = centralWorkflow.indexOf('[ "$VERSION" != "$AUTHORED" ]')
		const androidRelease = centralWorkflow.indexOf('uses: ./.github/workflows/release-android.yml')

		expect(centralWorkflow).toContain('Version must be strict SemVer')
		expect(authoredGuard).toBeGreaterThanOrEqual(0)
		expect(androidRelease).toBeGreaterThanOrEqual(0)
		expect(authoredGuard).toBeLessThan(androidRelease)
	})

	privateIt('requires the release note and green CI for the exact source commit before approval', async () => {
		const centralWorkflow = await readFile(centralReleaseWorkflowPath, 'utf8')
		const releaseNote = centralWorkflow.indexOf('Require the release note')
		const ciGate = centralWorkflow.indexOf('Require green CI for this exact commit')
		const approval = centralWorkflow.indexOf('\n  approve:')

		expect(releaseNote).toBeGreaterThanOrEqual(0)
		expect(ciGate).toBeGreaterThan(releaseNote)
		expect(approval).toBeGreaterThan(ciGate)
		expect(centralWorkflow).toContain('for workflow in ci.yml ci-app.yml ci-site.yml')
		expect(centralWorkflow).toContain('--commit "$SOURCE_COMMIT"')
		expect(centralWorkflow).toContain("const changelog = noteLines.slice(1).join('\\n').trim()")
		expect(centralWorkflow).not.toContain("const changelog = noteLines.slice(2)")
		expect(centralWorkflow).not.toContain('\n  verify:')
	})

	privateIt('calls the Node release scripts directly without a Ruby bootstrap', async () => {
		const [appCiWorkflow, androidWorkflow, iosWorkflow, testflightWorkflow] = await Promise.all([
			readFile(appCiWorkflowPath, 'utf8'),
			readFile(releaseWorkflowPath, 'utf8'),
			readFile(iosReleaseWorkflowPath, 'utf8'),
			readFile(testflightHandoffWorkflowPath, 'utf8'),
		])

		for (const workflow of [appCiWorkflow, androidWorkflow, iosWorkflow, testflightWorkflow]) {
			expect(workflow).not.toContain('ruby/setup-ruby')
			expect(workflow).not.toContain('bundle exec fastlane')
		}
		expect(appCiWorkflow).toContain('npm run check:source && npm run images:check && npm run build')
		expect(androidWorkflow).toContain('node scripts/play-release.mjs')
		expect(testflightWorkflow).toContain('node scripts/testflight-external.mjs')
		expect(testflightWorkflow).toContain(
			'node scripts/testflight-metadata.mjs "$VERSION" "$BUILD_NUMBER"',
		)
		expect(testflightWorkflow).toContain('node scripts/appstore-whatsnew.mjs "$VERSION"')
	})

	privateIt('runs the TestFlight handoff parallel to public package publication', async () => {
		const [centralWorkflow, iosWorkflow] = await Promise.all([
			readFile(centralReleaseWorkflowPath, 'utf8'),
			readFile(iosReleaseWorkflowPath, 'utf8'),
		])
		const rootHandoff = centralWorkflow.slice(
			centralWorkflow.indexOf('\n  testflight:'),
			centralWorkflow.indexOf('\n  desktop:'),
		)
		const publicRelease = centralWorkflow.slice(
			centralWorkflow.indexOf('\n  desktop-release:'),
			centralWorkflow.indexOf('\n  publish:'),
		)
		const tag = centralWorkflow.slice(centralWorkflow.indexOf('\n  tag:'))

		expect(iosWorkflow).toContain('handoff:')
		expect(rootHandoff).toContain('uses: ./.github/workflows/testflight-handoff.yml')
		expect(rootHandoff).toContain('needs: [check-trigger, ios]')
		expect(publicRelease.slice(0, 300)).toContain('needs: [check-trigger, android, ios, desktop]')
		expect(tag).toContain('needs: [check-trigger, approve, publish]')
	})

	privateIt('verifies and publishes both download manifests through one site deployment', async () => {
		const centralWorkflow = await readFile(centralReleaseWorkflowPath, 'utf8')
		const siteVerify = centralWorkflow.slice(
			centralWorkflow.indexOf('\n  site-verify:'),
			centralWorkflow.indexOf('\n  publish:'),
		)
		const publish = centralWorkflow.slice(
			centralWorkflow.indexOf('\n  publish:'),
			centralWorkflow.indexOf('\n  tag:'),
		)

		expect(siteVerify).toContain('contents: read')
		expect(siteVerify).toContain('cp public-release/android-release.json')
		expect(siteVerify).toContain('cp public-release/release.json')
		expect(siteVerify).toContain('bun run test src/lib/desktop-release.test.ts')
		expect(siteVerify).not.toContain('bun run typecheck')
		expect(siteVerify).toContain('bun run build:dev')
		expect(publish).toContain('contents: write')
		expect(publish).toContain('site/src/data/android-release.json')
		expect(publish).toContain('site/src/data/desktop-release.json')
		expect(publish).toContain('site/src/data/release-history.json')
		expect(centralWorkflow).toContain('site/scripts/generate-release-history.mjs')
		expect(publish).not.toContain('bun install')
		expect(publish).toContain('DEADLINE=$((SECONDS + 240))')
		expect(publish).toContain('HTML_PID=$!')
		expect(publish).toContain('CHANGELOG_PID=$!')
		expect(publish).toContain('.replace(/<[^>]*>/g," ")')
		expect(publish).not.toContain('grep -Fq "Version $VERSION" <<< "$CHANGELOG"')
		expect(publish).toContain('sleep 10')
		expect(centralWorkflow).not.toContain('\n  desktop-site-verify:')
		expect(centralWorkflow).not.toContain('\n  desktop-site-manifest:')
		expect(centralWorkflow).not.toContain('\n  desktop-site-smoke:')
	})

	privateIt('can resume finalization after the metadata commit already landed', async () => {
		const [centralWorkflow, finalizeWorkflow] = await Promise.all([
			readFile(centralReleaseWorkflowPath, 'utf8'),
			readFile(finalizeReleaseWorkflowPath, 'utf8'),
		])
		const publish = finalizeWorkflow.slice(
			finalizeWorkflow.indexOf('name: Publish the verified download metadata'),
			finalizeWorkflow.indexOf('name: Wait for bahnsparer.de'),
		)

		expect(centralWorkflow).toContain('git rev-list --parents -n 1')
		expect(centralWorkflow).toContain('git diff-tree --no-commit-id --name-only -r')
		expect(finalizeWorkflow).toContain('git merge-base --is-ancestor')
		expect(finalizeWorkflow).toContain('git rev-list --first-parent --reverse')
		expect(finalizeWorkflow).toContain('test "$(git rev-parse "$RELEASE_COMMIT^")" = "$SOURCE_COMMIT"')
		expect(finalizeWorkflow).toContain('git diff-tree --no-commit-id --name-only -r "$RELEASE_COMMIT"')
		expect(finalizeWorkflow).toContain('candidate-android-release.json')
		expect(finalizeWorkflow).toContain('candidate-desktop-release.json')
		expect(finalizeWorkflow).toContain('candidate-release-history.json')
		expect(finalizeWorkflow).toContain('tag -a "v$VERSION" "$RELEASE_COMMIT"')
		for (const workflow of [centralWorkflow, finalizeWorkflow]) {
			expect(workflow).toContain(
				'site/src/data/android-release.json|site/src/data/desktop-release.json|site/src/data/release-history.json',
			)
		}
		expect(publish).toContain('git diff --cached --quiet')
		expect(publish).toContain('commit=$RELEASE_COMMIT')
		expect(finalizeWorkflow).toContain('already points to the verified release commit')
		expect(finalizeWorkflow).not.toContain('already exists; this recovery is not needed')
	})

	privateIt('uses the local orchestrator with scoped and complete Actions fallbacks', async () => {
		const [
			centralWorkflow,
			desktopWorkflow,
			finalizeWorkflow,
			localReleaseScript,
			linuxRuntimeDockerfile,
			releaseSkill,
			releaseRegressionPrompts,
			projectRule,
			agents,
			cicdSetup,
		] =
			await Promise.all([
				readFile(centralReleaseWorkflowPath, 'utf8'),
				readFile(desktopReleaseWorkflowPath, 'utf8'),
				readFile(finalizeReleaseWorkflowPath, 'utf8'),
				readFile(localReleaseScriptPath, 'utf8'),
				readFile(linuxRuntimeDockerfilePath, 'utf8'),
				readFile(releaseSkillPath, 'utf8'),
				readFile(releaseRegressionPromptsPath, 'utf8'),
				readFile(projectRulePath, 'utf8'),
				readFile(agentsPath, 'utf8'),
				readFile(cicdSetupPath, 'utf8'),
			])

		expect(centralWorkflow).toContain('name: Release fallback (GitHub Actions)')
		expect(centralWorkflow).toContain('workflow_dispatch:')
		expect(centralWorkflow).not.toMatch(/\n\s+push:\s*\n/)
		expect(desktopWorkflow).toContain("platform_scope:")
		expect(desktopWorkflow).toContain("inputs.platform_scope == 'windows'")
		expect(desktopWorkflow).toContain('name: desktop-windows')
		expect(localReleaseScript).toContain("'-f', 'platform_scope=windows'")
		expect(localReleaseScript).toContain("'run', 'download'")
		const appManifest = JSON.parse(await readFile(resolve(process.cwd(), 'package.json'), 'utf8'))
		expect(linuxRuntimeDockerfile).toContain(`mcr.microsoft.com/playwright:v${appManifest.devDependencies['@playwright/test']}-noble@sha256:`)
		expect(linuxRuntimeDockerfile).toContain('libc6:amd64')
		expect(releaseSkill).toContain('npm run release:check')
		expect(releaseSkill).toContain('npm run release:local -- <version>')
		expect(releaseSkill).toContain('npm run release:fallback -- <version>')
		expect(releaseSkill).toContain('Package execution belongs to `release:local`')
		expect(releaseRegressionPrompts).toContain('one `release:local` execution')
		expect(releaseRegressionPrompts).toContain('resumes the recorded local release state')
		expect(releaseRegressionPrompts).not.toContain('one central dispatch')
		expect(releaseRegressionPrompts).not.toContain('uses finalizer or trusted tag recovery')
		expect(projectRule).toContain('  - "app/scripts/*release*.mjs"')
		expect(projectRule).toContain('  - "app/docker/**"')
		expect(projectRule).toContain('  - ".agents/skills/bahnsparer-release/**"')
		expect(agents).toContain(
			'Releases run through `cd app && npm run release:local -- <version>` by',
		)
		expect(cicdSetup).toContain('npm run release:local -- <version>')
		expect(cicdSetup).toContain('metadata commit with [skip ci]')
		expect(cicdSetup).toContain('Do not start local and hosted builds')
		expect(finalizeWorkflow).not.toContain('WORKFLOWS_WRITE_TOKEN')
		expect(finalizeWorkflow).not.toContain('SOURCE_TAG_TOKEN')
	})

	privateIt('removes App Previews by default and requires an explicit upload opt-in', async () => {
		const [localReleaseScript, appStorePreviewScript, releaseSkill, releaseReadback] = await Promise.all([
			readFile(localReleaseScriptPath, 'utf8'),
			readFile(appStorePreviewScriptPath, 'utf8'),
			readFile(releaseSkillPath, 'utf8'),
			readFile(releaseReadbackPath, 'utf8'),
		])
		const storeUpload = localReleaseScript.slice(
			localReleaseScript.indexOf('const uploadStores ='),
			localReleaseScript.indexOf('const submitMacAppStore'),
		)

		expect(storeUpload).toContain("...(withAppPreview ? [] : ['--remove'])")
		expect(storeUpload).toContain("if (withAppPreview) {\n\t\trun('npm', ['run', 'render:appstore']")
		expect(storeUpload).toContain("run('node', previewArguments")
		expect(appStorePreviewScript).toContain("const WITH_APP_PREVIEW = process.argv.includes('--with-app-preview')")
		expect(appStorePreviewScript).toContain('const REMOVE = !WITH_APP_PREVIEW')
		expect(appStorePreviewScript).not.toContain("const REMOVE = process.argv.includes('--remove')")
		expect(releaseSkill).toContain('Apple App Preview absent by default')
		expect(releaseSkill).not.toContain('an accepted Apple App Preview')
		expect(releaseReadback).toContain('confirm that App Preview sets are empty')
		expect(releaseReadback).not.toContain('require the App Preview\n  checksum')
	})

	it('runs the Linux release-test image unprivileged except for dependency setup', async () => {
		const [dockerfile, buildScript] = await Promise.all([
			readFile(linuxRuntimeDockerfilePath, 'utf8'),
			readFile(localDesktopBuildScriptPath, 'utf8'),
		])
		const rootSetup = buildScript.indexOf('docker run --rm --platform linux/arm64 --user root')
		const appTest = buildScript.indexOf('docker run --rm --platform linux/arm64 --user pwuser')
		const packageBuild = buildScript.indexOf('docker run --rm --platform linux/amd64')

		expect(dockerfile).toContain('RUN test "$(id -u pwuser):$(id -g pwuser)" = \'1001:1001\'')
		expect(dockerfile).toMatch(/\nUSER 1001\n$/)
		expect(packageBuild).toBeGreaterThanOrEqual(0)
		expect(buildScript).toContain(
			'-v bahnsparer-linux-x64-build-node-modules:/project/app/node_modules',
		)
		expect(buildScript).toContain('npx electron-builder --linux --x64 --publish never')
		expect(rootSetup).toBeGreaterThanOrEqual(0)
		expect(appTest).toBeGreaterThan(rootSetup)
	})

	privateIt('isolates finalizer verification from the repository write token', async () => {
		const finalizeWorkflow = await readFile(finalizeReleaseWorkflowPath, 'utf8')
		const verify = finalizeWorkflow.slice(
			finalizeWorkflow.indexOf('\n  verify:'),
			finalizeWorkflow.indexOf('\n  publish:'),
		)
		const publish = finalizeWorkflow.slice(finalizeWorkflow.indexOf('\n  publish:'))

		expect(verify).toContain('contents: read')
		expect(verify).not.toContain('contents: write')
		expect(verify).not.toContain('git fetch origin main')
		expect(verify).toContain('git checkout --detach "$SOURCE_COMMIT"')
		expect(verify).toContain('bun install --frozen-lockfile')
		expect(verify).toContain('name: finalize-release-manifest')
		expect(publish).toContain('contents: write')
		expect(publish).toContain('name: finalize-release-manifest')
		expect(publish).not.toContain('bun install')
		expect(publish).not.toContain('bun run')
	})

	privateIt('keeps Android signing on a non-persisted read-only repository token', async () => {
		const [centralWorkflow, androidWorkflow] = await Promise.all([
			readFile(centralReleaseWorkflowPath, 'utf8'),
			readFile(releaseWorkflowPath, 'utf8'),
		])
		const rootAndroid = centralWorkflow.slice(
			centralWorkflow.indexOf('\n  android:'),
			centralWorkflow.indexOf('\n  ios:'),
		)
		const androidCheckout = androidWorkflow.slice(
			androidWorkflow.indexOf('uses: actions/checkout'),
			androidWorkflow.indexOf('uses: actions/setup-java'),
		)

		expect(rootAndroid).toContain('contents: read')
		expect(rootAndroid).not.toContain('contents: write')
		expect(androidWorkflow).toContain('permissions:\n      contents: read')
		expect(androidCheckout).toContain('persist-credentials: false')
	})

	privateIt('retains every signed release input long enough to recover publication', async () => {
		const [androidWorkflow, iosWorkflow, desktopWorkflow] = await Promise.all([
			readFile(releaseWorkflowPath, 'utf8'),
			readFile(iosReleaseWorkflowPath, 'utf8'),
			readFile(desktopReleaseWorkflowPath, 'utf8'),
		])

		for (const workflow of [androidWorkflow, iosWorkflow, desktopWorkflow]) {
			expect(workflow).not.toContain('retention-days: 7')
		}
		const ipaUpload = iosWorkflow.slice(
			iosWorkflow.indexOf('name: Retain the iOS package for release recovery'),
			iosWorkflow.indexOf('name: Upload to TestFlight'),
		)
		expect(ipaUpload).toContain('retention-days: 30')
		expect(ipaUpload).toContain('overwrite: true')
	})

	privateIt('publishes the differential updater payloads in the immutable release', async () => {
		const [builder, desktopWorkflow, centralWorkflow, finalizer] = await Promise.all([
			readFile(electronBuilderPath, 'utf8'),
			readFile(desktopReleaseWorkflowPath, 'utf8'),
			readFile(centralReleaseWorkflowPath, 'utf8'),
			readFile(finalizeReleaseWorkflowPath, 'utf8'),
		])

		expect(builder).toContain('provider: github')
		expect(builder).toContain('repo: bahnsparer')
		expect(builder).toContain('target: zip')
		expect(builder).toContain('differentialPackage: true')
		expect(builder).toContain('syncDesktopName: true')
		expect(builder).toContain('description: Bahnpreise, Fahrten und Zuverl\u00e4ssigkeit vergleichen')
		expect(JSON.parse(await readFile(resolve(process.cwd(), 'package.json'), 'utf8')).desktopName)
			.toBe('de.bahnsparer.app.desktop')
		expect(builder).toContain('Keywords: Bahn;Zug;Reise;Fahrplan;Preis;')
		expect(desktopWorkflow).toContain('latest-mac.yml')
		expect(desktopWorkflow).toContain('latest.yml')
		expect(desktopWorkflow).toContain('latest-linux.yml')
		expect(desktopWorkflow).toContain('node scripts/write-update-metadata.mjs "$VERSION" "$APPIMAGE" "$CHANNEL"')
		expect(await readFile(resolve(process.cwd(), 'scripts/write-update-metadata.mjs'), 'utf8'))
			.toContain('blockMapSize')
		expect(desktopWorkflow).toContain("SOURCE_APPIMAGE=$(find desktop-release -maxdepth 1 -type f -name '*.AppImage' -print)")
		expect(desktopWorkflow).toContain('mv "$SOURCE_APPIMAGE" "$ARTIFACT"')
		expect(desktopWorkflow).toContain('UPDATE_BLOCKMAP="$UPDATE_ZIP.blockmap"')
		expect(desktopWorkflow).toContain('$blockmap = "$artifact.blockmap"')
		expect(centralWorkflow).toContain('schemaVersion: 4')
		expect(centralWorkflow).toContain('latest-mac.yml')
		expect(centralWorkflow).toContain('SHA256SUMS.txt')
		expect(finalizer).toContain('.schemaVersion == 4')
	})

	privateIt('does not re-run mobile releases when the central workflow creates a tag', async () => {
		const [androidWorkflow, iosWorkflow] = await Promise.all([
			readFile(releaseWorkflowPath, 'utf8'),
			readFile(iosReleaseWorkflowPath, 'utf8'),
		])

		for (const workflow of [androidWorkflow, iosWorkflow]) {
			expect(workflow).toContain('workflow_call:')
			expect(workflow).toContain('workflow_dispatch:')
			expect(workflow).not.toMatch(/\n\s+push:\s*\n\s+tags:/)
			expect(workflow).not.toContain("startsWith(github.ref, 'refs/tags/')")
		}
	})

	privateIt('archives iOS unsigned and signs only during cloud-managed export', async () => {
		const [iosWorkflow, exportOptions] = await Promise.all([
			readFile(iosReleaseWorkflowPath, 'utf8'),
			readFile(iosExportOptionsPath, 'utf8'),
		])
		const archive = iosWorkflow.indexOf('name: Archive')
		const unsignedGuard = iosWorkflow.indexOf('name: Refuse a signed archive')
		const entitlementSeal = iosWorkflow.indexOf(
			'name: Seal the archive entitlements without an Apple identity',
		)
		const exportStep = iosWorkflow.indexOf('name: Export the App Store IPA')
		const signatureGuard = iosWorkflow.indexOf('name: Verify the distribution signature')
		const retain = iosWorkflow.indexOf('Retain the iOS package for release recovery')
		const upload = iosWorkflow.indexOf('Upload to TestFlight')
		const removeKey = iosWorkflow.indexOf('Remove signing material from the runner')
		const archiveBlock = iosWorkflow.slice(archive, unsignedGuard)
		const sealBlock = iosWorkflow.slice(entitlementSeal, exportStep)
		const exportBlock = iosWorkflow.slice(exportStep, signatureGuard)

		expect(archiveBlock).toContain('CODE_SIGNING_ALLOWED=NO')
		expect(archiveBlock).not.toContain('-allowProvisioningUpdates')
		expect(archiveBlock).not.toContain('-authenticationKeyPath')
		expect(unsignedGuard).toBeGreaterThan(archive)
		expect(entitlementSeal).toBeGreaterThan(unsignedGuard)
		expect(entitlementSeal).toBeLessThan(exportStep)
		expect(sealBlock).toContain('codesign --force --deep --sign - --entitlements')
		expect(sealBlock).toContain("grep -qx 'Signature=adhoc'")
		expect(sealBlock).toContain("grep -qx 'TeamIdentifier=not set'")
		expect(sealBlock).toContain('App/App.entitlements')
		expect(sealBlock).not.toContain('-allowProvisioningUpdates')
		expect(exportBlock).toContain('-allowProvisioningUpdates')
		expect(exportBlock).toContain('-authenticationKeyPath')
		expect(retain).toBeGreaterThan(archive)
		expect(retain).toBeLessThan(upload)
		expect(iosWorkflow).toContain('codesign --verify --deep --strict')
		expect(iosWorkflow).toContain('embedded.mobileprovision')
		expect(iosWorkflow).toContain('get-task-allow')
		expect(exportOptions).toContain('<key>iCloudContainerEnvironment</key>')
		expect(exportOptions).toContain('<key>manageAppVersionAndBuildNumber</key>')
		expect(iosWorkflow).toContain('package_only:')
		expect(iosWorkflow).not.toContain('altool --validate-app')
		expect(iosWorkflow).not.toContain('Snapshot development certificates')
		expect(iosWorkflow).not.toContain('Revoke the development certificate')
		expect(iosWorkflow).not.toContain('asc-certificates.mjs')
		expect(iosWorkflow).toContain('node scripts/testflight-upload.mjs')
		expect(iosWorkflow).not.toContain('xcrun altool --upload-app')
		expect(iosWorkflow.slice(removeKey)).toContain('continue-on-error: true')
	})

	privateIt('bounds asynchronous TestFlight and Vercel polling outside the fast path', async () => {
		const [testflight, upload, central, finalize] = await Promise.all([
			readFile(testflightExternalPath, 'utf8'),
			readFile(testflightUploadPath, 'utf8'),
			readFile(centralReleaseWorkflowPath, 'utf8'),
			readFile(finalizeReleaseWorkflowPath, 'utf8'),
		])

		expect(testflight).toContain('const POLL_ATTEMPTS = 24')
		expect(testflight).toContain('const POLL_INTERVAL_MS = 10_000')
		expect(testflight).toContain('if (attempt < POLL_ATTEMPTS) {\n\t\t\tawait sleep(POLL_INTERVAL_MS)\n\t\t}')
		expect(testflight).toContain('process.exitCode = 1')
		expect(upload).toContain('TestFlight already contains')
		expect(upload).toContain('if (attempt < VISIBILITY_ATTEMPTS) {\n\t\t\tawait sleep(VISIBILITY_INTERVAL_MS)\n\t\t}')
		expect(central).toContain('DEADLINE=$((SECONDS + 240))')
		expect(finalize).toContain('DEADLINE=$((SECONDS + 240))')
		expect(central).toContain('wait "$HTML_PID" || true')
		expect(finalize).toContain('wait "$POLICY_PID" || true')
		expect(central).not.toContain('for attempt in $(seq 1 20)')
		expect(finalize).not.toContain('for attempt in $(seq 1 20)')
		expect(central).toContain('android_runtime_audit:')
	})
})
