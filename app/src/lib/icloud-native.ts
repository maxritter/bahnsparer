import { Capacitor, registerPlugin } from '@capacitor/core'

import type { CloudRecord } from './cloud-sync.js'

export type ICloudAccountStatus = 'available' | 'noAccount' | 'restricted' | 'temporarilyUnavailable'

export interface ICloudStatusResult {
	status: ICloudAccountStatus
	accountId?: string
}

export interface ICloudRecordsResult {
	records: CloudRecord[]
}

export interface ICloudSyncPlugin {
	status(): Promise<ICloudStatusResult>
	pull(): Promise<ICloudRecordsResult>
	push(options: { records: CloudRecord[] }): Promise<ICloudRecordsResult>
}

export const iCloudSyncPlugin = registerPlugin<ICloudSyncPlugin>('ICloudSync')

/** Whether this binary can reach the private CloudKit bridge. */
export const supportsICloudSync = (): boolean =>
	Capacitor.isNativePlatform() && Capacitor.getPlatform() === 'ios'

const requireIOS = (): void => {
	if (!supportsICloudSync()) {
		throw new Error('iCloud sync is only available in the iOS app')
	}
}

const recordsResult = (result: ICloudRecordsResult): ICloudRecordsResult => ({
	records: Array.isArray(result.records) ? result.records : [],
})

/** Read the current private CloudKit account status. */
export const getICloudStatus = async (): Promise<ICloudStatusResult> => {
	requireIOS()
	return iCloudSyncPlugin.status()
}

/** Fetch every Bahnsparer record from the private CloudKit zone. */
export const pullICloudRecords = async (): Promise<ICloudRecordsResult> => {
	requireIOS()
	return recordsResult(await iCloudSyncPlugin.pull())
}

/** Upsert record-granular changes and return the winners stored in CloudKit. */
export const pushICloudRecords = async (records: CloudRecord[]): Promise<ICloudRecordsResult> => {
	requireIOS()
	return recordsResult(await iCloudSyncPlugin.push({ records }))
}
