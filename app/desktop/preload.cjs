const { contextBridge, ipcRenderer } = require('electron')

const IPC_CHECKOUT_EVENT = 'bahnsparer:seller-checkout-event'

contextBridge.exposeInMainWorld('bahnsparerDesktop', Object.freeze({
	request: request => ipcRenderer.invoke('bahnsparer:db-request', request),
	clearCookies: () => ipcRenderer.invoke('bahnsparer:db-clear-cookies'),
	sellerCheckout: Object.freeze({
		openWebView: options => ipcRenderer.invoke('bahnsparer:seller-checkout-open', options),
		executeScript: options => ipcRenderer.invoke('bahnsparer:seller-checkout-execute', options),
		show: options => ipcRenderer.invoke('bahnsparer:seller-checkout-show', options),
		close: options => ipcRenderer.invoke('bahnsparer:seller-checkout-close', options),
		onEvent: listener => {
			ipcRenderer.on(IPC_CHECKOUT_EVENT, (_event, value) => listener(value))
		},
	}),
}))
