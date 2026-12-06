import type { ChildProcessWithoutNullStreams } from 'node:child_process'

/** Parse one JSON-lines message; anything but a plain object is invalid. */
export const parseJsonObjectLine = (line: string): Record<string, unknown> | null => {
	let value: unknown
	try {
		value = JSON.parse(line)
	} catch {
		return null
	}
	if (typeof value !== 'object' || value === null || Array.isArray(value)) {
		return null
	}
	return value as Record<string, unknown>
}

/** Accumulate stdout chunks and hand every complete line to `onLine`, in order. */
export class JsonLineReader {
	private buffer = ''

	constructor (private readonly onLine: (line: string) => void) {}

	push (chunk: string): void {
		this.buffer += chunk
		let newline = this.buffer.indexOf('\n')
		while (newline >= 0) {
			const line = this.buffer.slice(0, newline)
			this.buffer = this.buffer.slice(newline + 1)
			this.onLine(line)
			newline = this.buffer.indexOf('\n')
		}
	}
}

/** End stdin and wait for exit, killing the child when it does not exit within `timeoutMs`. */
export const endChildProcess = (child: ChildProcessWithoutNullStreams, timeoutMs: number): Promise<void> =>
	new Promise(resolveClose => {
		const timer = setTimeout(() => {
			child.kill('SIGTERM')
			resolveClose()
		}, timeoutMs)
		child.once('exit', () => {
			clearTimeout(timer)
			resolveClose()
		})
		child.stdin.end()
	})

/** Write one JSON request line and register it until the matching response arrives. */
export const writeJsonRequest = <T extends { reject: (error: Error) => void }>(
	child: ChildProcessWithoutNullStreams,
	pending: Map<string, T>,
	id: string,
	entry: T,
	payload: Record<string, unknown>,
): void => {
	pending.set(id, entry)
	child.stdin.write(`${JSON.stringify(payload)}\n`, error => {
		if (!error) {
			return
		}
		pending.delete(id)
		entry.reject(error)
	})
}
