// Maestro Flow discovery and the safety rules e2e.mjs applies before a run.

import { readdirSync, readFileSync } from 'node:fs'
import { basename, dirname, extname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const FLOW_DIR = join(resolve(dirname(fileURLToPath(import.meta.url)), '..'), '.maestro')

const MAESTRO_CONFIG_FILES = new Set(['config.yaml', 'config.yml'])

const isYamlName = name => name.endsWith('.yaml') || name.endsWith('.yml')

const isNestedPath = name => name.includes('/') || name.includes('\\')

/** Return true only for a runnable top-level Flow, never Maestro config files. */
export const isRunnableFlowFile = (name) => {
	const normalized = name.toLowerCase()
	return !isNestedPath(normalized) && isYamlName(normalized) && !MAESTRO_CONFIG_FILES.has(normalized)
}

/** Read tags and destructive commands from one Flow's text. */
export const parseFlow = (name, path, text) => {
	const [config = ''] = text.split(/^---$/m)
	const tags = [...config.matchAll(/^\s*-\s*(\w[\w-]*)\s*$/gm)].map(match => match[1])
	return {
		name,
		path,
		tags,
		destructive: hasDestructiveCommand(text),
	}
}

/** Detect state-wiping commands even when they appear in a reusable subflow. */
export const hasDestructiveCommand = text =>
	/^\s*-\s*clearState\b/m.test(text) || /^\s*-\s*clearKeychain\b/m.test(text)

/** Reusable subflows may never hide state deletion from the physical-device guard. */
export const destructiveReusableFlows = flows =>
	flows.filter(flow => hasDestructiveCommand(flow.text)).map(flow => flow.name)

export const readReusableFlows = (flowDir = FLOW_DIR) => {
	const reusable = []
	const visit = (directory, prefix = '') => {
		for (const entry of readdirSync(directory, { withFileTypes: true })) {
			const relative = prefix ? `${prefix}/${entry.name}` : entry.name
			const path = join(directory, entry.name)
			if (entry.isDirectory()) {
				visit(path, relative)
			} else if (isYamlName(entry.name) && relative.includes('/')) {
				reusable.push({ name: relative, text: readFileSync(path, 'utf8') })
			}
		}
	}
	visit(flowDir)
	return reusable
}

/** Read all runnable root Flows; nested YAML files are reusable subflows. */
export const readFlows = (flowDir = FLOW_DIR) => readdirSync(flowDir, { withFileTypes: true })
	.filter(entry => entry.isFile() && isRunnableFlowFile(entry.name))
	.map(entry => entry.name)
	.sort()
	.map(name => {
		const path = join(flowDir, name)
		return parseFlow(name, path, readFileSync(path, 'utf8'))
	})

/** Select the requested offline/network test layer without reordering Flows. */
export const selectFlows = (flows, set) => set === 'all'
	? flows
	: flows.filter(flow => flow.tags.includes(set))

/** The lanes where state-clearing Flows need --allow-clear-state, and why. */
const DESTRUCTIVE_LANE_MESSAGES = {
	'ios/simulator': {
		summary: 'clear app state on an iOS simulator.',
		advice: [
			'The runner cannot know whether that simulator contains developer data.',
			'Use a dedicated disposable simulator and confirm with --allow-clear-state.',
		],
	},
	'android/device': {
		summary: 'call clearState, and the target is a PHYSICAL device.',
		advice: [
			'That wipes the watches and journeys on it, and the app has no export.',
			'Run them on an emulator, or accept the loss with --allow-clear-state.',
		],
	},
}

/** Explain a destructive physical-device refusal, or return null when safe. */
export const destructiveRunViolation = ({ platform, target, allowClearState, flows }) => {
	const destructive = flows.filter(flow => flow.destructive)
	if (allowClearState || destructive.length === 0) {
		return null
	}
	const lane = `${platform}/${target}`
	const message = DESTRUCTIVE_LANE_MESSAGES[lane]
	if (!message) {
		return null
	}
	return [
		`${destructive.length} of the ${flows.length} selected flows ${message.summary}`,
		'',
		`  ${destructive.map(flow => flow.name).join('\n  ')}`,
		'',
		...message.advice,
	].join('\n')
}

/** Stable artifact paths for one independently reported Flow. */
export const flowArtifactPaths = (outputRoot, flowName) => {
	const slug = basename(flowName, extname(flowName)).replaceAll(/[^a-zA-Z0-9._-]/g, '-')
	const root = join(outputRoot, slug)
	return {
		root,
		junit: join(root, 'junit.xml'),
		artifacts: join(root, 'artifacts'),
		debug: join(root, 'debug'),
	}
}

/** Build one serial Maestro invocation with deterministic reports and artifacts. */
export const buildMaestroArgs = ({ platform, device, appId, flowPath, artifacts, analyze = false }) => [
	'test',
	'--platform', platform,
	'--device', device,
	'--format', 'JUNIT',
	'--output', artifacts.junit,
	'--test-output-dir', artifacts.artifacts,
	'--debug-output', artifacts.debug,
	'--flatten-debug-output',
	...(analyze ? ['--analyze'] : []),
	'-e', `APP_ID=${appId}`,
	flowPath,
]
