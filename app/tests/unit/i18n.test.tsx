import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import {
	AppLanguageProvider, needsIntrinsicLocalization, translateAppText,
} from '../../src/lib/i18n.js'
import { appTranslationCandidates } from '../../scripts/app-translation-sources.js'

describe('app localization', () => {
	it('translates the new personal fields and transfer summary completely', () => {
		expect(translateAppText('en', 'Alter / Reisender f\u00fcr Person 2')).toBe('Age / traveller for person 2')
		expect(translateAppText('en', 'BahnCard f\u00fcr Person 2')).toBe('BahnCard for person 2')
		expect(translateAppText('en', 'Alter f\u00fcr Person 2')).toBe('Age for person 2')
		expect(translateAppText('en', 'mind. 15 min Umsteigezeit')).toBe('at least 15 min transfer time')
	})

	it('reorders the composed arrival guidance into natural English', () => {
		const en = (text: string) => translateAppText('en', text)
		expect(en('In Fulda schon +38 min')).toBe('Already +38 min at Fulda')
		expect(en('ICE 941 kam bisher meist sp\u00e4ter an')).toBe('ICE 941 has usually arrived later')
		expect(en('In den letzten 3 Halten +6 min verloren')).toBe('Lost +6 min over the last 3 stops')
		expect(en('Kam meist p\u00fcnktlich an')).toBe('Usually arrived on time')
		expect(en('ICE 941 kam in Kassel-Wilhelmsh\u00f6he meist erst 18:38 an')).toBe('ICE 941 usually arrived in Kassel-Wilhelmsh\u00f6he at 18:38')
		expect(en('\u00c4hnliche ICE kamen oft zu sp\u00e4t an')).toBe('Similar ICE trains often arrived late')
		expect(en('Nahverkehr kam hier meist p\u00fcnktlich an')).toBe('Regional trains usually arrived on time here')
		expect(en('Aus Fahrten von M\u00e4r\u2013Nov 2026.')).toBe('From journeys in Mar\u2013Nov 2026.')
		expect(en('Aus den letzten 30 Tagen und Jan\u2013Jul 2026.')).toBe('From the last 30 days and Jan\u2013Jul 2026.')
		expect(en('P\u00fcnktlich hei\u00dft: unter 6 min zu sp\u00e4t.')).toBe('On time means less than 6 min late.')
		expect(en('6 von 10')).toBe('6 of 10')
		expect(en('Heute laut DB nur 4 min Umstieg \u2013 knapp')).toBe('Only 4 min to change today per DB \u2014 tight')
		expect(en('Plane lieber mit ')).toBe('Better plan for ')
	})
	it('extracts app copy with the app workspace TypeScript installation', async () => {
		const candidates = await appTranslationCandidates()

		expect(candidates.length).toBeGreaterThan(1000)
		expect(candidates.some(candidate => candidate.message === 'Suche')).toBe(true)
	})

	it('keeps German as the source language and translates complete English messages', () => {
		expect(translateAppText('de', 'Suche')).toBe('Suche')
		expect(translateAppText('en', 'Suche')).toBe('Search')
		expect(translateAppText('en', '  Suche  ')).toBe('  Search  ')
		expect(translateAppText('en', 'Fahrt hinzuf&uuml;gen')).toBe('Add journey')
	})

	it('localizes rendered text and accessibility labels without changing the DOM shape', () => {
		const html = renderToStaticMarkup(
			<AppLanguageProvider locale="en">
				<>
					<button type="button" aria-label="Suche öffnen">Suche</button>
					<p><>Preise automatisch im Blick.</></p>
				</>
			</AppLanguageProvider>,
		)

		expect(html).toBe(
			'<button type="button" aria-label="Open search">Search</button>'
			+ '<p>Keep track of fares automatically.</p>',
		)
	})

	it('localizes composed notification messages while keeping route data intact', () => {
		expect(translateAppText('en', 'M\u00f6gliche Entsch\u00e4digung: 9,50 \u20ac'))
			.toBe('Possible compensation: 9.50 \u20ac')
		expect(translateAppText(
			'en',
			'Berlin Hbf \u2192 M\u00fcnchen Hbf, 12. August \u00b7 Preis gefallen.',
		)).toContain('Berlin Hbf \u2192 M\u00fcnchen Hbf')
	})

	it('translates segment booking actions and keeps their route context', () => {
		expect(translateAppText('en', 'Bei \u010cD buchen')).toBe('Book with \u010cD')
		expect(translateAppText('en', 'Bei DB buchen: Ticket 2, B\u0159eclav nach Wien Hbf'))
			.toBe('Book with DB: Ticket 2, B\u0159eclav to Wien Hbf')
	})

	it('formats generated German date labels as English without Intl', () => {
		expect(translateAppText('en', '19.\u201325. Aug.')).toBe('19\u201325 Aug')
		expect(translateAppText('en', 'Di, 15. Sep.')).toBe('Tue, 15 Sep')
		expect(translateAppText('en', 'Montag, 31. August')).toBe('Monday, 31 August')
		expect(translateAppText('en', 'Zeitraum ausw\u00e4hlen: 29. Aug.\u20132. Sep.'))
			.toBe('Select date range: 29 Aug\u20132 Sep')
	})

	it('puts the action first in date-specific English connection buttons', () => {
		expect(translateAppText('en', 'Verbindungen am Mo, 24. Aug. zeigen'))
			.toBe('Show connections on Mon, 24 Aug')
		expect(translateAppText('en', 'Verbindungen am Di, 15. Sep. zeigen'))
			.toBe('Show connections on Tue, 15 Sep')
		expect(translateAppText('de', 'Verbindungen am Mo, 24. Aug. zeigen'))
			.toBe('Verbindungen am Mo, 24. Aug. zeigen')
	})

	it('does not preserve German spacing before translated punctuation', () => {
		expect(translateAppText('en', ' tippen.')).toBe('.')
	})

	it('does not remount a static fragment when a conditional string becomes empty', () => {
		expect(needsIntrinsicLocalization({ children: ['', null] })).toBe(false)
	})

	it('localizes generated active-versus-total summaries', () => {
		expect(translateAppText('en', '8 von 9 im Vergleich')).toBe('8 of 9 providers compared')
		expect(translateAppText('en', '4 von 5 Ticket-Shops')).toBe('4 of 5 ticket shops')
	})

	it('keeps captured booking and calendar controls in natural English', () => {
		expect(translateAppText('en', 'Verbindungen am Mo, 24. Aug. zeigen')).toBe('Show connections on Mon, 24 Aug')
		expect(translateAppText('en', 'Sortiert nach')).toBe('Sorted by')
		expect(translateAppText('en', 'Tag \u00e4ndern')).toBe('Change day')
		expect(translateAppText('en', 'kein anderer Anbieter an diesem Tag')).toBe('No other provider on this day')
	})

	it('localizes dynamic profile status values and relative times', () => {
		expect(translateAppText('en', 'keine')).toBe('none')
		expect(translateAppText('en', 'Mitteilungen erlaubt')).toBe('Notifications allowed')
		expect(translateAppText('en', 'Hintergrundaktualisierung aktiv \u00b7 noch nicht gepr\u00fcft'))
			.toBe('Background refresh active \u00b7 not checked yet')
		expect(translateAppText(
			'en',
			'Hintergrundpr\u00fcfung uneingeschr\u00e4nkt \u00b7 zuletzt vor 10 min',
		)).toBe('Background checks unrestricted \u00b7 last checked 10 min ago')
		expect(translateAppText('en', 'DB-Konto nicht verbunden')).toBe('DB account not connected')
		expect(translateAppText('en', 'an \u00b7 zuletzt 31.08.2026, 09:12'))
			.toBe('on \u00b7 last checked August 31, 2026, 09:12')
		expect(translateAppText('en', 'M\u00fcnchen Hbf nach Berlin Hbf nicht mehr anheften'))
			.toBe('Unpin M\u00fcnchen Hbf to Berlin Hbf')
		expect(translateAppText('en', 'Hamburg Hbf nach BERLIN anheften'))
			.toBe('Pin Hamburg Hbf to BERLIN')
		expect(translateAppText('en', 'M\u00fcnchen Hbf nach Berlin Hbf aus Favoriten entfernen'))
			.toBe('Remove M\u00fcnchen Hbf to Berlin Hbf from favourites')
		expect(translateAppText('en', 'Hamburg Hbf nach BERLIN als Favorit speichern'))
			.toBe('Save Hamburg Hbf to BERLIN as favourite')
		expect(translateAppText('en', 'Favoriten')).toBe('Favourites')
		expect(translateAppText('en', 'Zuletzt gesucht')).toBe('Recently searched')
		expect(translateAppText('en', 'Strecke als Favorit speichern')).toBe('Save route as favourite')
		expect(translateAppText('en', 'Tippe den Stern, um Strecken als Favoriten zu speichern.'))
			.toBe('Tap the star to save routes as favourites.')
		expect(translateAppText('en', 'ab 160,85 \u20ac')).toBe('from 160.85 \u20ac')
		expect(translateAppText('en', 'Anwenden')).toBe('Apply')
		expect(translateAppText('en', 'Zuverl\u00e4ssigkeit ab 90\u00a0%')).toBe('Reliability at least 90 %')
		expect(translateAppText('en', 'Zuverl\u00e4ssigkeit mind. 60 %')).toBe('Reliability at least 60 %')
		expect(translateAppText('en', 'Melde dich auf bahn.de an.')).toBe('Sign in to bahn.de.')
		expect(translateAppText('en', 'Genau dein Limit')).toBe('Exactly your limit')
	})
})
