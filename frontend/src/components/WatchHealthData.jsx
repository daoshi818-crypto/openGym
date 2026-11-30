import { useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { useStore } from '../store/useStore.js'
import { t } from '../lib/i18n.js'
import { MOBILE, isAndroid } from '../lib/mobile.js'
import { isOn } from '../lib/modules.js'
import { Button, Section, Row } from './ui.jsx'
import { loadWatchHealth, onWatchHealthChange, latestWatchHealth } from '../lib/watch-health.js'
import { HEALTH_METRICS, healthDay } from '../../../watch-health-app/src/lib/health-data.js'
import { connectHealthWatch, openHealthWatchApp, healthWatchState, onHealthWatchState, healthWatchLastError } from '../lib/watch-link.js'
import { loadWatchHealthConnect, watchHealthConnectStatus, enableWatchHealthConnect, disableWatchHealthConnect, syncWatchHealthConnect, onWatchHealthConnectChange } from '../lib/watch-health-connect.js'
import { openHealthConnect } from '../lib/health-sync.js'

const LABELS = ['Heart rate', 'Walking heart rate', 'Resting heart rate', 'Blood oxygen', 'Stress', 'Step cadence', 'Sleep status', 'Walking status', 'Standing today', 'Intensity minutes today', 'Steps today', 'Distance today', 'Total calories today']
export default function WatchHealthData() {
  const nav = useNavigate(), S = useStore(s => s.S)
  const [data,setData] = useState(null), [error,setError] = useState(''), [day,setDay] = useState(healthDay(Date.now()))
  const [android,setAndroid] = useState(false), [transport,setTransport] = useState(healthWatchState()), [busy,setBusy] = useState(false)
  const [hc,setHc] = useState(null), [status,setStatus] = useState(null), [notice,setNotice] = useState('')
  const reload = async () => { setError(''); try { setData(await loadWatchHealth()); setHc(await loadWatchHealthConnect()); setStatus(await watchHealthConnectStatus()) } catch { setError(t('Could not read saved health data. Retry to recover.')) } }
  useEffect(() => {
    let live = true
    isAndroid().then(value => { if(live) setAndroid(MOBILE && value) }).catch(() => {})
    void reload()
    const off = onWatchHealthChange(value => { setData(value); setError('') })
    const offTransport = onHealthWatchState(setTransport), offHc = onWatchHealthConnectChange(setHc)
    return () => { live = false; off(); offTransport(); offHc() }
  }, [])
  const action = async fn => { setBusy(true); setNotice(''); try { await fn() } catch { setNotice(t('The action failed. Your saved snapshots are kept. Retry when ready.')) } finally { setBusy(false) } }
  const enabled = isOn(S,'health')
  const rows = (data?.records || []).filter(row => healthDay(row.at) === day), latest = latestWatchHealth({records:rows})
  const valueLabel = row => {
    if(!row) return t('Not received')
    if(row.type === 'SLEEP_STATUS') return row.value === 1 ? t('Asleep') : t('Awake')
    if(row.type === 'WALKING_STATUS') return row.value === 1 ? t('Walking') : t('Not walking')
    const unit = { WALKING_SPEED: t('steps/min'), STANDING: t('hours'), INTENSITY_SPORT:t('min'), STEP_COUNT:t('steps'), DISTANCE:'m', CALORIES:'kcal', SPO2:'%', HEART_RATE:'bpm', HEART_RATE_STEP:'bpm', HEART_RATE_RESTING:'bpm' }[row.type] || ''
    return Math.round(row.value * 10) / 10 + ' ' + unit
  }
  const stateLabels = { off:'Not connected', connecting:'Connecting…', ready:'SDK bound; waiting for watch data', receiving:'Receiving watch data', error:'Connection error' }
  return <div className="narrow feature-page">
    <Button variant="ghost" onClick={() => nav('/settings/integrations')}>{t('Back')}</Button><h1>{t('Watch health data')}</h1>
    <p className="muted">{t('Open the separate Health Data app on your watch to collect and upload. Leaving stops foreground subscriptions and upload. If hourly snapshots are enabled on the watch, they continue saving locally; reopen the health app to send them.')}</p>
    {!android && <p role="status">{t('Watch reception requires the Android app on a supported vivo phone with vivo Health. Saved snapshots remain viewable here.')}</p>}
    {!enabled && <p role="status">{t('Health is paused in Modules. Enable it to receive or export health data.')}</p>}
    <Section title={t('Watch transfer')} footer={t('SDK binding does not confirm watch delivery. A saved receipt appears only after the phone stores a batch.')}>
      <Row title={t('Connection')} value={t(stateLabels[transport] || 'Not connected')} />
      <Row title={t('Last saved on this phone')} value={data?.receivedAt ? new Date(data.receivedAt).toLocaleString() : t('Not received')} />
      {transport === 'error' && <p role="status">{String(healthWatchLastError()?.message || healthWatchLastError()?.code || t('Connection error'))}</p>}
      <div className="feature-presets"><Button disabled={!android || !enabled || busy} onClick={() => action(async () => { if(!await connectHealthWatch()) setNotice(t('Connection error')) })}>{t('Connect health watch')}</Button>
      <Button disabled={!android || !enabled || busy} onClick={() => action(async () => { const result = await openHealthWatchApp(); setNotice(result.ok ? t('Open request sent. Check the watch screen.') : t('Could not open the health watch app. Check installation and pairing.')) })}>{t('Open health watch app')}</Button></div>
    </Section>
    <Section title={t('Saved snapshots')} footer={t('Watch cache: 7 days. Phone cache: 90 days. An empty date means this phone has no snapshot yet; it may be waiting on the watch. Uncollected or expired snapshots cannot be reconstructed. Daily totals stop at the shown time. Recent readings are not continuous monitoring.')}>
      <label className="lrow">{t('Date')}<input type="date" value={day} max={healthDay(Date.now())} onChange={e => setDay(e.target.value)} /></label>
      {error && <p role="alert">{error}</p>}<Button disabled={busy} onClick={() => action(reload)}>{t('Refresh saved data')}</Button>
      {!rows.length && <p role="status">{t('No snapshots for this date.')}</p>}
      {!!rows.length && HEALTH_METRICS.map((metric,index) => {
        const row = latest[metric.type + (metric.total ? ':sum' : ':sample')]
        const extras = ['min','max'].map(kind => latest[metric.type+':'+kind]).filter(Boolean)
        return <Row key={metric.type} title={t(LABELS[index])} value={valueLabel(row)} subtitle={<>{row ? t(metric.total ? 'Total through {0}' : 'Sampled at {0}',new Date(row.at).toLocaleString()) : t('Not received')}{extras.map(extra => <span key={extra.kind}> · {t(extra.kind === 'min' ? 'Minimum' : 'Maximum')}: {valueLabel(extra)} ({new Date(extra.at).toLocaleTimeString()})</span>)}</>} />
      })}
    </Section>
    <Section title={t('Health Connect export')} footer={t('Separate optional permission on this phone. Existing training and weight export stays separate. Turning this off keeps records already written; manage them in Health Connect.')}>
      <p className="small muted">{t('Supported: heart rate, step cadence, resting heart rate, blood oxygen, steps, distance and total calories. Heart rate and cadence require two real samples in the same five-minute window. Missing intervals, extrema, stress, sleep and activity states, standing and intensity minutes remain local.')}</p>
      <p className="small muted">{t('Daily total calories are written only as total energy, never workout or active energy. Health Connect shows openGym as the writer and the watch as the source device. No data is read from Health Connect or exported again.')}</p>
      <Row title={t('Export status')} value={hc?.on ? t('On') : t('Off')} subtitle={hc?.error ? t('Export needs attention: {0}',hc.error) : hc?.at ? t('Last export check: {0}',new Date(hc.at).toLocaleString()) : t('Not exported yet')} />
      {status?.status !== 'available' && <p role="status">{t('Health Connect availability: {0}',status?.status || 'checking')}</p>}
      <div className="feature-presets"><Button disabled={!android || !enabled || busy || (!hc?.on && status && status.status !== 'available')} onClick={() => action(async () => { if(hc?.on) setHc(await disableWatchHealthConnect()); else { const result = await enableWatchHealthConnect(); if(!result.ok) setNotice(t('Export needs attention: {0}',result.reason)); await reload() } })}>{hc?.on ? t('Stop health export') : t('Authorize health export')}</Button>
      <Button disabled={!android || !enabled || !hc?.on || busy} onClick={() => action(async () => { const result = await syncWatchHealthConnect(); setHc(result); if(result?.error === 'permission') { const enabled = await enableWatchHealthConnect(); if(!enabled.ok) setNotice(t('Export needs attention: {0}',enabled.reason)) } })}>{t('Retry health export')}</Button>
      <Button disabled={!android || busy} onClick={() => action(openHealthConnect)}>{t('Open Health Connect')}</Button></div>
    </Section>
    {notice && <p role="status">{notice}</p>}
  </div>
}
