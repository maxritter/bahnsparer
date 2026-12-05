import { describe, expect, it } from 'vitest'
import { translateNotificationText } from '../../src/lib/notification-i18n.js'

describe('background notification localization', () => {
	it('keeps German unchanged', () => {
		expect(translateNotificationText('de', 'Neuer Tiefstpreis: 59,99 \u20ac'))
			.toBe('Neuer Tiefstpreis: 59,99 \u20ac')
	})

	it('translates dynamic fare alerts without moving route data', () => {
		expect(translateNotificationText('en', 'Neuer Tiefstpreis: 59,99 \u20ac'))
			.toBe('New lowest fare: \u20ac59.99')
		expect(translateNotificationText(
			'en',
			'Berlin Hbf \u2192 M\u00fcnchen Hbf, Mo, 24. Aug., 08:00 \u00b7 vorher 79,99 \u20ac \u00b7 Preis gefallen.',
		)).toBe('Berlin Hbf \u2192 M\u00fcnchen Hbf, Mon, 24 Aug, 08:00 \u00b7 previously \u20ac79.99 \u00b7 Fare dropped.')
	})

	it('translates claim and delay notifications', () => {
		expect(translateNotificationText('en', 'M\u00f6gliche Entsch\u00e4digung: 9,50 \u20ac'))
			.toBe('Possible compensation: \u20ac9.50')
		expect(translateNotificationText('en', 'Anschluss in Hannover Hbf gef\u00e4hrdet'))
			.toBe('Connection at Hannover Hbf at risk')
		expect(translateNotificationText(
			'en',
			'Zwischen Berlin Hbf und Hannover Hbf. \u00d6ffne die Fahrt f\u00fcr erreichbare Alternativen.',
		)).toBe('Between Berlin Hbf and Hannover Hbf. Open the journey to see reachable alternatives.')
		expect(translateNotificationText(
			'en',
			'Neue Ankunft M\u00fcnchen Hbf 13:17. Dein Umstieg in Hannover Hbf wird knapp (4 min).',
		)).toBe('New arrival at M\u00fcnchen Hbf: 13:17. Your transfer at Hannover Hbf will be tight (4 min).')
	})
})
