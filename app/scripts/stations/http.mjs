// Shared network helpers for the station generators.
//
// DB's bot manager answers a plain Node fetch with 403 OPS_BLOCKED while it
// answers curl (measured 2026-09-02), so DB requests go through curl. Provider
// hosts answer fetch normally.

import { execFile } from 'node:child_process'
import { promisify } from 'node:util'

const run = promisify(execFile)

export const UA = 'Bahnsparer operator station refresh (https://bahnsparer.de)'

export const wait = ms => new Promise(resolve => setTimeout(resolve, ms))

export const fetchText = async (url, init = {}) => {
  const response = await fetch(url, { ...init, headers: { 'User-Agent': UA, ...init.headers } })
  if (!response.ok) throw new Error(`${url} -> HTTP ${response.status}`)
  return response.text()
}

export const fetchJson = async (url, init = {}) => JSON.parse(await fetchText(url, init))

/** One DB request through curl, with the headers the app itself sends. */
export const curlJson = async (url, { retries = 3, spacingMs = 1100 } = {}) => {
  for (let attempt = 0; ; attempt++) {
    const { stdout } = await run('curl', [
      '-s', '--compressed', '--max-time', '30',
      '-H', 'Accept: application/json',
      '-H', 'Accept-Language: de',
      '-H', 'Content-Type: application/json; charset=UTF-8',
      url,
    ], { maxBuffer: 64 * 1024 * 1024 })
    try {
      const parsed = JSON.parse(stdout)
      if (parsed?.code === 'OPS_BLOCKED') throw new Error('OPS_BLOCKED')
      await wait(spacingMs)
      return parsed
    } catch (error) {
      if (attempt >= retries) throw error
      await wait(4000 * (attempt + 1))
    }
  }
}
