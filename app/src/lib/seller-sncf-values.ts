// SNCF Connect identifiers and formats shared by the seller modules.
// Re-exported from seller-sncf.ts where they are public.

export const SNCF_SELLER_ID = 'sncf'
export const SNCF_CONNECT_ITINERARIES_ENDPOINT =
	'https://www.sncf-connect.com/bff/api/v1/itineraries'
export const SNCF_CONNECT_PUBLIC_BFF_KEY = 'ah1MPO-izehIHD-QZZ9y88n-kku876'

export const SNCF_STATION_ID = /^RESARAIL_STA_\d{7,9}$/
export const ISO_INSTANT =
	/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,9})?)?(?:Z|[+-]\d{2}:\d{2})$/
