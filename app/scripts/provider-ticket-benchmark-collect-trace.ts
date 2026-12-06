const objectValue = (value: unknown): Record<string, unknown> | null =>
	typeof value === 'object' && value !== null && !Array.isArray(value)
		? value as Record<string, unknown> : null

const mapArray = <T>(value: unknown, map: (item: unknown) => T): T[] | null =>
	Array.isArray(value) ? value.map(map) : null

const summarizeTrain = (value: unknown) => {
	const train = objectValue(value)
	return {
		from: { key: train?.iStationKey1, name: train?.sStationName1, time: train?.dtDateTime1 },
		to: { key: train?.iStationKey2, name: train?.sStationName2, time: train?.dtDateTime2 },
		category: train?.sType,
		number: train?.sNum1,
		type: objectValue(train?.oTransportDetail),
	}
}

const summarizeConnection = (value: unknown) => {
	const connection = objectValue(value)
	return {
		id: connection?.iID,
		trains: mapArray(connection?.aoTrains, summarizeTrain),
	}
}

const summarizePrice = (value: unknown) => {
	const price = objectValue(value)
	return { price: price?.iPrice, flags: price?.iFlags }
}

const OPERATION_SUMMARIES: Record<string, (data: unknown) => unknown> = {
	SearchConnectionInfo1: data => {
		const connectionInfo = objectValue(objectValue(data)?.oConnInfo)
		return { connections: mapArray(connectionInfo?.aoConnections, summarizeConnection) }
	},
	GetConnectionsPrice: data => ({ prices: mapArray(data, summarizePrice) }),
}

const shapeSummary = (data: unknown) => ({ shape: Array.isArray(data) ? `array:${data.length}` : typeof data })

/** Print a compact outline of one CD API response for collector debugging. */
export const cdTrace = (url: string, status: number, body: string): void => {
	const operation = new URL(url).pathname.split('/').filter(Boolean).at(-1) ?? ''
	let decoded: unknown
	try {
		decoded = JSON.parse(body)
	} catch {
		process.stdout.write(`[cd-trace] ${operation} ${status} ${body.length} bytes non-json\n`)
		return
	}
	const data = objectValue(decoded)?.d
	const summarize = Object.hasOwn(OPERATION_SUMMARIES, operation) ? OPERATION_SUMMARIES[operation] : shapeSummary
	process.stdout.write(`[cd-trace] ${operation} ${status} ${JSON.stringify(summarize(data))}\n`)
}
