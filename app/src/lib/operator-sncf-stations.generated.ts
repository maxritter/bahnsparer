// GENERATED from SNCF Connect BFF responses and exact DB station identities.
// Observed 2026-08-25. Every route below returned direct same-endpoint proposals.

export interface SncfOperatorStationAsset {
	extId: string
	names: readonly string[]
	id: string
	searchLabel: string
	resultLabel: string
}

export const SNCF_OPERATOR_STATIONS: readonly SncfOperatorStationAsset[] = [
	{
		extId: '8000105', names: ['Frankfurt(Main)Hbf', 'Frankfurt (Main) Hbf'],
		id: 'RESARAIL_STA_8011068', searchLabel: 'Frankfurt (Main) Hbf',
		resultLabel: 'Frankfurt Am Main Hbf',
	},
	{
		extId: '8000191', names: ['Karlsruhe Hbf'], id: 'RESARAIL_STA_8014229',
		searchLabel: 'Karlsruhe Hbf', resultLabel: 'Karlsruhe Hbf',
	},
	{
		extId: '8000096', names: ['Stuttgart Hbf'], id: 'RESARAIL_STA_8029034',
		searchLabel: 'Stuttgart Hbf', resultLabel: 'Stuttgart Hbf',
	},
	{
		extId: '8000244', names: ['Mannheim Hbf'], id: 'RESARAIL_STA_8014008',
		searchLabel: 'Mannheim Hbf', resultLabel: 'Mannheim Hbf',
	},
	{
		extId: '8000323', names: ['Saarbr\u00fccken Hbf', 'Saarbruecken Hbf'],
		id: 'RESARAIL_STA_8025391', searchLabel: 'Saarbrucken Hbf', resultLabel: 'Saarbrucken Hbf',
	},
	{
		extId: '8000261', names: ['M\u00fcnchen Hbf', 'Muenchen Hbf'], id: 'RESARAIL_STA_8020347',
		searchLabel: 'Munich Hbf', resultLabel: 'Munchen Hbf',
	},
	{
		extId: '8700011', names: ['Paris Est', 'Paris Gare de l\'Est'], id: 'RESARAIL_STA_8711300',
		searchLabel: 'Paris Gare de l\'Est', resultLabel: 'Paris Est',
	},
]

export const SNCF_OPERATOR_ROUTES: readonly (readonly [string, string])[] = [
	['RESARAIL_STA_8011068', 'RESARAIL_STA_8711300'],
	['RESARAIL_STA_8014229', 'RESARAIL_STA_8711300'],
	['RESARAIL_STA_8029034', 'RESARAIL_STA_8711300'],
	['RESARAIL_STA_8014008', 'RESARAIL_STA_8711300'],
	['RESARAIL_STA_8025391', 'RESARAIL_STA_8711300'],
	['RESARAIL_STA_8020347', 'RESARAIL_STA_8711300'],
]
