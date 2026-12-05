import type { ChildProcess } from 'node:child_process'

export const packagedLaunchArgs = (platform: NodeJS.Platform, profile: string): string[] => [
	'--remote-debugging-port=0',
	`--user-data-dir=${profile}`,
	...(platform === 'linux' ? ['--no-sandbox'] : []),
]

export const stopPackagedProcess = async (child: ChildProcess): Promise<void> => {
	if (child.exitCode !== null || child.signalCode !== null) return
	await new Promise<void>((resolveStop, rejectStop) => {
		child.once('exit', () => resolveStop())
		if (!child.kill('SIGTERM')) rejectStop(new Error('Could not terminate the packaged Electron process'))
	})
}
