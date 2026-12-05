const { contextBridge, ipcRenderer } = require('electron')

const IPC_CHILD_MESSAGE = 'bahnsparer:seller-checkout-child-message'

contextBridge.exposeInMainWorld('bahnsparerCheckoutMessage', Object.freeze({
	postMessage: (capability, message) => {
		ipcRenderer.send(IPC_CHILD_MESSAGE, { capability, message })
	},
}))
