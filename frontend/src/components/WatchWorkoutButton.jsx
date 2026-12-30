import { useEffect, useState, useSyncExternalStore } from 'react'
import { useStore } from '../store/useStore.js'
import { onWatchConnection, watchConnection } from '../lib/watch-link.js'
import Icon from './Icon.jsx'
import { currentWorkoutWatchStatus, onCurrentWorkoutWatchStatus, retryCurrentWorkoutOnWatch } from '../lib/watch-current-workout.js'

const label = '通过手表练'
const hidden = { phase: 'idle' }
const server = () => hidden

export default function WatchWorkoutButton() {
  const { phase } = useSyncExternalStore(onCurrentWorkoutWatchStatus, currentWorkoutWatchStatus, server)
  const [link, setLink] = useState(watchConnection)
  useEffect(() => onWatchConnection(setLink), [])
  const hr = useStore(s => s.S.active?.liveHr ?? s.S.active?.hr)
  if (phase === 'idle' || !link.selectedId) return null
  const connected = link.appConnected && link.selectedId === link.peerId && phase !== 'closed'
  const bpm = connected && Number.isFinite(hr) && hr > 0 && hr <= 300 ? Math.round(hr) : null
  const busy = ['launching', 'handshake', 'starting'].includes(phase)
  const title = phase === 'synced' ? (connected ? '手表已同步' : '手表连接已断开')
    : phase === 'closed' ? '等待手表训练报告'
    : phase === 'conflict' ? '手表已有训练，先在手表上结束后再同步'
    : phase === 'failed' ? '重试同步本次训练到手表'
      : busy ? '正在连接并同步本次训练' : label
  return <button className="iconbtn watch-pill" aria-label={title} title={title} disabled={busy || phase === 'synced' || phase === 'closed'}
    onClick={retryCurrentWorkoutOnWatch}>
    <span className={connected ? 'online' : ''} />
    {bpm ? '♥ ' + bpm : <Icon name="watch" />}
  </button>
}
