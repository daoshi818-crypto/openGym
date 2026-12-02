import { useEffect, useRef, useState } from 'react'
import { Button } from './ui.jsx'
import { t, tn } from '../lib/i18n.js'
import { importHealthConnectSessions } from '../lib/health-connect-import.js'
import { MOBILE, isAndroid } from '../lib/mobile.js'
import { useStore } from '../store/useStore.js'

export default function HealthConnectImport() {
  const user = useStore(s => s.user)
  const server = useStore(s => s.sync.server)
  const ready = useStore(s => s.ready && !s.sync.held)
  const [android, setAndroid] = useState(false)
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState(null)
  const running = useRef(false)

  useEffect(() => {
    if (!MOBILE) return
    let alive = true
    isAndroid().then(value => { if (alive) setAndroid(value) }).catch(() => {})
    return () => { alive = false }
  }, [])

  if (!android) return null

  async function run() {
    if (!user || !server || !ready || running.current) return
    const isCurrent = () => {
      const state = useStore.getState()
      return state.user === user && state.sync.server === server && state.ready && !state.sync.held
    }
    running.current = true
    setBusy(true)
    setNotice(null)
    const show = (message, limited = false) => {
      if (isCurrent()) setNotice({ user, server, message, limited })
    }
    try {
      const { registerPlugin } = await import('@capacitor/core')
      const result = await importHealthConnectSessions(registerPlugin('HealthConnectImport'), {
        accountId: user.id, isCurrent, refresh: () => useStore.getState().syncNow(),
      })
      const parts = []
      if (result.added) parts.push(tn('{0} workout imported', '{0} workouts imported', result.added))
      if (result.updated) parts.push(tn('{0} workout updated', '{0} workouts updated', result.updated))
      show(parts.length ? parts.join(' · ') : t('No new or updated workouts in Health Connect.'), result.historyLimited)
    } catch (error) {
      if (error.code === 'unavailable' || error.code === 'UNIMPLEMENTED') show(t('Health Connect is unavailable.'))
      else if (error.code === 'permission') show(t('Allow exercise access in Health Connect to import workouts.'))
      else show(t('Health Connect import did not finish. You can try again.'))
    } finally {
      running.current = false
      setBusy(false)
    }
  }

  const status = notice && notice.user === user && notice.server === server ? notice : null
  return <div style={{ marginBottom: 12 }}>
    <p className="small muted">{t('Imported exercise sessions are saved to your openGym account.')}</p>
    <Button icon="download" disabled={!user || !server || !ready || busy} onClick={run}>
      {busy ? t('Importing workouts…') : t('Import from Health Connect')}
    </Button>
    <div role="status" className="small muted">
      {!user || !server ? t('Connect to your account to import workouts.') : status?.message}
      {status?.limited && <div>{t('Import was limited to the last 30 days.')}</div>}
    </div>
  </div>
}
