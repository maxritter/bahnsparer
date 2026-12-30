export type AppStoreLocaleMetadata = {
	name: string
	subtitle: string
	promotionalText: string
	description: string
	keywords: string
}

export type AppStoreWantedMetadata = {
	'de-DE': AppStoreLocaleMetadata
	'en-US': AppStoreLocaleMetadata
}

export declare const wantedFromDoc: (doc: string) => AppStoreWantedMetadata
