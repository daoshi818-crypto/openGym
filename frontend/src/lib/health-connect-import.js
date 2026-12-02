import { api } from './api.js'

const fail = code => Object.assign(new Error(code), { code })

export async function importHealthConnectSessions(HC, { accountId, isCurrent, refresh }) {
  const checkAccount = () => { if (!isCurrent()) throw fail('account-changed') }
  checkAccount()
  let status = await HC.status()
  checkAccount()
  if (!status.available) throw fail('unavailable')
  if (!status.granted || (status.historySupported && !status.historyGranted)) {
    status = await HC.requestPermissions()
    checkAccount()
  }
  if (!status.granted) throw fail('permission')

  const end = Date.now()
  const totals = { added: 0, updated: 0, skipped: 0, historyLimited: false }
  const tokens = new Set()
  let pageToken = null
  let attempted = false
  try {
    do {
      const page = await HC.readSessions({ end, pageToken, fullHistory: !totals.historyLimited })
      checkAccount()
      if (!Array.isArray(page.sessions) || (page.pageToken != null && typeof page.pageToken !== 'string')) {
        throw fail('invalid-page')
      }
      pageToken = page.pageToken || null
      if (pageToken && tokens.has(pageToken)) throw fail('invalid-page')
      if (pageToken) tokens.add(pageToken)
      totals.historyLimited ||= page.historyLimited === true
      if (page.sessions.length) {
        attempted = true
        const result = await api('/api/data/import/health-connect', {
          method: 'POST',
          body: JSON.stringify({ accountId, sessions: page.sessions }),
        })
        const keys = ['added', 'updated', 'skipped']
        if (!keys.every(key => Number.isSafeInteger(result[key]) && result[key] >= 0)
            || keys.reduce((sum, key) => sum + result[key], 0) !== page.sessions.length) {
          throw fail('invalid-result')
        }
        for (const key of keys) totals[key] += result[key]
      }
      checkAccount()
    } while (pageToken)
    return totals
  } finally {
    // A page may be saved even if the connection drops before its response arrives.
    if (attempted && isCurrent()) await refresh()
  }
}
