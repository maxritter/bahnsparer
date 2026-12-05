const { contextBridge, ipcRenderer } = require('electron')

const MESSAGE_CHANNEL = 'bahnsparer:cd-benchmark-message'
const MAX_MESSAGE_BYTES = 64 * 1024

contextBridge.exposeInMainWorld('mobileApp', {
	postMessage: value => {
		let encoded
		try {
			encoded = JSON.stringify(value)
		} catch {
			return
		}
		if (Buffer.byteLength(encoded, 'utf8') > MAX_MESSAGE_BYTES) return
		ipcRenderer.send(MESSAGE_CHANNEL, JSON.parse(encoded))
	},
})
