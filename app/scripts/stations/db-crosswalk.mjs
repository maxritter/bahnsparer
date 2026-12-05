// Match a provider's own station list against DB's station search.
//
// The generated assets pair one provider code with one DB station id. That pair
// is the whole safety property: get it wrong and the app prices the wrong
// station. So a pair is written only when geography AND name agree and exactly
// one candidate qualifies; everything else is written to the ledger with the
// candidates it was weighed against, and ships as "not served".

const GENERIC = new Set([
  'hbf', 'hauptbahnhof', 'bahnhof', 'bf', 'hl', 'n', 'hlavni', 'nadrazi', 'nadr',
  'main', 'central', 'centraal', 'centrale', 'centralna', 'centralny', 'centraln',
  'glowny', 'glowna', 'gl', 'c', 'station', 'stacja', 'st', 'dworzec', 'gare',
  'stazione', 'banegard', 'palyaudvar', 'pu', 'railway',
])

const normalized = value => value
  .toLowerCase()
  .replace(/\u00e4/g, 'ae')
  .replace(/\u00f6/g, 'oe')
  .replace(/\u00fc/g, 'ue')
  .replace(/\u00df/g, 'ss')
  .replace(/\u0142/g, 'l')
  .replace(/\u0111/g, 'd')
  .normalize('NFKD')
  .replace(/[\u0300-\u036f]/g, '')
  .replace(/[^a-z0-9]+/g, ' ')
  .trim()

/** The name form two lists can be compared in. */
export const comparableName = normalized

/** What is left of a station name once every word for "main station" is gone. */
export const distinctiveTokens = name => {
  const tokens = normalized(name).split(' ').filter(token => token && !GENERIC.has(token))
  return [...new Set(tokens)].sort()
}

/** Great-circle distance in kilometres. */
export const distanceKm = (left, right) => {
  const radians = Math.PI / 180
  const dLat = (right.lat - left.lat) * radians
  const dLon = (right.lon - left.lon) * radians
  const a = Math.sin(dLat / 2) ** 2 +
    Math.cos(left.lat * radians) * Math.cos(right.lat * radians) * Math.sin(dLon / 2) ** 2
  return 6371 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a))
}

const SAME_NAME_KM = 8
const SAME_PLACE_KM = 2

const sameTokens = (left, right) => {
  const a = distinctiveTokens(left)
  const b = distinctiveTokens(right)
  return a.length > 0 && a.length === b.length && a.every((token, index) => token === b[index])
}

const usable = candidate => typeof candidate.extId === 'string' && /^\d+$/.test(candidate.extId) &&
  Number.isFinite(candidate.lat) && Number.isFinite(candidate.lon)

/**
 * One provider station against DB's answers for it.
 *
 * `exact-name` is the same name at the same place. `same-place` is the same
 * place under a spelling the two lists write differently ("Malmoe C" against
 * "Malmoe Central"), which is only accepted when nothing else is close enough
 * to be confused with it.
 */
export const matchProviderStation = (station, candidates) => {
  const near = candidates.filter(candidate => usable(candidate) &&
    distanceKm(station, candidate) <= SAME_NAME_KM)
  if (near.length === 0) return { status: 'no-candidate', candidates: [] }

  const byName = near.filter(candidate =>
    normalized(candidate.name) === normalized(station.name))
  const byPlace = near.filter(candidate =>
    distanceKm(station, candidate) <= SAME_PLACE_KM && sameTokens(candidate.name, station.name))
  const [group, evidence] = byName.length > 0 ? [byName, 'exact-name'] : [byPlace, 'same-place']

  if (group.length > 1) return { status: 'ambiguous', candidates: group.map(one => one.extId) }
  if (group.length === 0) {
    return { status: 'no-match', candidates: near.map(candidate => candidate.extId) }
  }
  const winner = group[0]
  return { status: 'matched', extId: winner.extId, dbNames: [winner.name], evidence }
}

const paced = async (items, worker, concurrency) => {
  const results = new Array(items.length)
  let next = 0
  const runners = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    for (let index = next++; index < items.length; index = next++) {
      results[index] = await worker(items[index], index)
    }
  })
  await Promise.all(runners)
  return results
}

/**
 * Resolve a whole provider station list into asset rows plus a dropped ledger.
 *
 * DB answers the same id with the name that matched the query - "Praha hl.n."
 * for a Czech one, "Prag Hbf" for a German one - so every spelling seen is
 * collected as evidence. Runtime resolution keys on the id.
 */
export const buildCrosswalk = async (stations, { locations, concurrency = 4, onProgress }) => {
  const resolved = await paced(stations, async station => {
    const candidates = await locations(station.name)
    const match = matchProviderStation(station, candidates)
    if (match.status !== 'matched') {
      onProgress?.({ station, match })
      return { station, match }
    }
    const canonical = await locations(match.extId)
    const names = [...new Set([
      ...match.dbNames,
      ...canonical.filter(one => one.extId === match.extId).map(one => one.name),
    ])]
    onProgress?.({ station, match })
    return { station, match: { ...match, dbNames: names } }
  }, concurrency)

  const rows = []
  const dropped = []
  const claimed = new Map()
  for (const { station, match } of resolved) {
    if (match.status !== 'matched') {
      dropped.push({
        code: station.code,
        name: station.name,
        status: match.status,
        candidates: match.candidates ?? [],
      })
      continue
    }
    if (claimed.has(match.extId)) {
      dropped.push({
        code: station.code,
        name: station.name,
        status: 'duplicate-db-station',
        candidates: [match.extId],
      })
      continue
    }
    claimed.set(match.extId, station.code)
    rows.push({
      extId: match.extId,
      dbNames: match.dbNames,
      code: station.code,
      name: station.name,
      lat: station.lat,
      lon: station.lon,
      countryCode: station.countryCode,
      evidence: match.evidence,
      ...(station.extra ?? {}),
    })
  }
  return { rows, dropped }
}
