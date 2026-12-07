// Run with Node 22.15+; use shipped modules and replace only the device SDK.
import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import { setTimeout as delay } from 'node:timers/promises'
import { createDurableWatchLifecycle } from '../../frontend/src/lib/watch-commit.js'
const disk = new Map(), sent = []; let holdNext=false, releaseSend=null, holdStorage=false, releaseStorage=null, phoneEpoch=''
const phoneSession = sid => ({ start:Date.now(), watchSid:sid, watchPhoneSession:true, watchSessionGeneration:sid, cur:0,
 exercises:undefined, entries:[{ id:'bench', entryInstanceId:'entry1', sets:[{setId:'r1',w:40,r:'8',done:false},{setId:'r2',w:45,r:'6',done:false}] }] })
const phoneState = { unit:'kg', active:phoneSession('s1') }
const phoneReceiver = createDurableWatchLifecycle({ getState:()=>phoneState, update:mutate=>mutate(phoneState), isForeground:()=>true,
 checkpoint:async()=>{}, finish:()=>{}, rest:()=>{}, stop:()=>{}, send:()=>{}, sendSync:()=>{} })
const errors=[]
const conn = { getReadyState({ success }) { success({ status: 0 }) }, send({ data, success, fail }) {
 sent.push(structuredClone(data))
 if (data?.protocolVersion===4 && data.phoneLed===true && data.linkEpoch===phoneEpoch) phoneReceiver(data)
 // STATE_SNAPSHOT is link/recovery metadata, not an update to phone training.
 if (holdNext) { holdNext=false; releaseSend=error => error ? fail(error, 'simulated') : success() } else success()
 }, close() {} }
globalThis.__testSdk = { storage: { getSync: ({ key }) => structuredClone(disk.get(key)), set: ({ key, value, success }) => {
 const write = () => { disk.set(key, structuredClone(value)); success?.() }
 if (holdStorage && key==='session_state') { holdStorage=false; releaseStorage=write } else write()
} }, rpc: { instance: () => conn } }
registerHooks({ resolve(id, ctx, next) { const sdk = { '@blueos.storage.storage': 'storage', '@blueos.bluexlink.connectionManager': 'rpc' }[id]; return sdk ? { url: 'data:text/javascript,export default globalThis.__testSdk.' + sdk, shortCircuit: true } : next(id, ctx) } })
const rpc = await import('../src/lib/rpc.js'), session = await import('../src/lib/session.js'), rt = (await import('../src/lib/runtime.js')).runtime, valueStep = await import('../src/lib/value-step.js')
const start = { t: 'START_SESSION', protocolVersion: 4, requestId: 'start1', sid: 's1', workout: '力量', exercises: [{ entryInstanceId: 'entry1', exerciseId: 'bench', name: '卧推', sets: [{ setId: 'r1', reps: 8, weight: 40 }, { setId: 'r2', reps: 6, weight: 45 }] }] }
const waitFor = async (f, tries=150) => { for (let i=0;i<tries;i++) { if (f()) return; await delay(20) } assert.fail('timed out: ' + f) }
const helloEpoch = () => sent.findLast(frame=>frame.t==='hello')?.linkEpoch
const receive = body => conn.onMessage({ protocolVersion:4, linkEpoch:phoneEpoch, ...body })
const query = async id => {
 phoneEpoch=helloEpoch(); assert.ok(phoneEpoch)
 receive({ t:'hello_ack', capabilities:{ stateSnapshot:true, deviceSelection:true } })
 receive({ t:'STATE_QUERY',requestId:id })
 await waitFor(()=>sent.some(m=>m.t==='STATE_SNAPSHOT'&&m.requestId===id))
 const frame=sent.find(m=>m.t==='STATE_SNAPSHOT'&&m.requestId===id)
 assert.equal(frame.linkEpoch,phoneEpoch)
 return frame
}
const accept = async msg => { const n=sent.length; receive(msg); await waitFor(()=>sent.slice(n).some(m=>m.t==='SESSION_ACCEPTED')); return sent.slice(n).find(m=>m.t==='SESSION_ACCEPTED') }
let entered=0
try {
 rpc.startServer({ onPhoneStart() { entered++ }, onError(error) { errors.push(error) } }); conn.onOpen(); assert.equal((await query('idle')).active,false)
 assert.equal(valueStep.rotationStep({delta:9}),1); assert.equal(valueStep.rotationStep({delta:-7}),-1)
 assert.equal((await accept(start)).status,'accepted'); assert.equal(disk.get('session_state').sid,'s1'); assert.equal((await accept(start)).status,'accepted'); assert.equal(entered,1)
 assert.equal((await accept({...start,sid:'s2',requestId:'conflict'})).reason,'watch_active_session')
 await query('live-baseline'); await phoneReceiver.idle()
 // A v4 live value must be a compact transient control, and old ordinary edits
 // from the previous durable outbox must be retired at the first v4 query.
 const legacy = [
  {t:'weight',sid:'s1',eventId:'old-weight',protocolVersion:3,phoneLed:true},
  {t:'reps',sid:'s1',eventId:'old-reps',protocolVersion:3,phoneLed:true},
  {t:'session_close',sid:'s1',eventId:'old-close',protocolVersion:4,phoneLed:true,linkEpoch:'expired'}
 ]
 const terminalEvents = [
  {t:'session_close',sid:'prior',eventId:'keep-close',protocolVersion:3},
  {t:'summary',sid:'prior',eventId:'keep-summary',protocolVersion:3}
 ]
 const staleEvents = legacy.map(msg=>({msg,sent:true,receivedAt:1})), keepEvents=terminalEvents.map(msg=>({msg,sent:true,receivedAt:1}))
 rt().rpc.outbox = [...staleEvents,...keepEvents]; disk.set('rpc_outbox',structuredClone(rt().rpc.outbox))
 const beforeLive = sent.length
 assert.equal(rpc.sendLiveValue({t:'weight',sid:'s1',ex:0,set:1,entryInstanceId:'entry1',setId:'r1',weight:41,weightUnit:'kg'}),true)
 await waitFor(()=>sent.slice(beforeLive).some(m=>m.t==='weight'&&m.weight===41))
 const liveFrame=sent.slice(beforeLive).find(m=>m.t==='weight')
 assert.equal(liveFrame.protocolVersion,4); assert.equal(liveFrame.linkEpoch,phoneEpoch); assert.ok(liveFrame.eventId); assert.ok(Number.isSafeInteger(liveFrame.rev)); await phoneReceiver.idle()
 assert.equal(phoneState.active.entries[0].sets[0].w,41); assert.equal(rpc.pendingCount(),5)
 // SDK callbacks can still be outstanding when the next live operation is ready.
 const duringControl = sent.length
 holdNext = true
 conn.onMessage({ t: 'link_probe', requestId: 'hold-control' })
 await waitFor(() => !!releaseSend)
 const finishControl = releaseSend
 releaseSend = null
 const firstRow = { sid: 's1', ex: 0, set: 1, entryInstanceId: 'entry1', setId: 'r1' }
 holdNext = true
 assert.equal(rpc.sendLiveValue({ ...firstRow, t: 'weight', weight: 44, weightUnit: 'kg' }), true)
 const finishWeight = releaseSend
 releaseSend = null
 assert.equal(rpc.sendLiveValue({ ...firstRow, t: 'reps', reps: 10 }), true)
 const complete = n => session.commitSessionAction('s1', state => {
  const row = state.workout.rows[0][n]
  row.done = true
  state.setIdx = n
  rpc.sendEvent({ t: 'set', sid: 's1', ex: 0, set: n + 1, at: Date.now() })
 })
 holdNext = true
 assert.ok((await complete(0)).ok)
 const finishCompletion = releaseSend
 releaseSend = null
 assert.ok((await complete(1)).ok)
 await phoneReceiver.idle()
 const live = sent.slice(duringControl).filter(m => m.phoneLed === true)
 assert.deepEqual(live.map(m => m.t), ['weight', 'reps', 'set', 'set'])
 assert.ok(live.every((m, index) => index === 0 || m.rev > live[index - 1].rev))
 assert.deepEqual(live.slice(2).map(m => m.setId), ['r1', 'r2'])
 assert.equal(live[2].weight, undefined)
 assert.equal(live[2].reps, undefined)
 assert.equal(live[2].rest, undefined)
 assert.deepEqual(phoneState.active.entries[0].sets.map(row => [row.w, row.r, row.done]), [[44, '10', true], [45, '6', true]])
 assert.equal(rt().rpc.liveInFlight.size, 2)
 assert.equal(rpc.pendingCount(), 5)
 finishCompletion()
 finishControl()
 finishWeight()
 assert.equal(rt().rpc.liveInFlight.size, 0)

 // A failure frees the slot; retry work is transient and tied to this epoch.
 holdNext = true
 assert.equal(rpc.sendLiveValue({ ...firstRow, t: 'weight', weight: 45, weightUnit: 'kg' }), true)
 const failedId = sent.at(-1).eventId
 releaseSend(new Error('SDK send failed'))
 releaseSend = null
 assert.equal(rt().rpc.liveRetryTimers.size, 1)
 assert.ok(!errors.some(error => error.eventId === failedId))
 assert.equal(rt().rpc.liveInFlight.size, 0)

 const finishes = []
 for (let i = 0; i < 8; i++) {
  holdNext = true
  assert.equal(rpc.sendLiveValue({ ...firstRow, t: 'reps', reps: 10 + i }), true)
  finishes.push(releaseSend)
  releaseSend = null
 }
 const atCapacity = sent.length
 const cascadeValues = Array.from({length:12},(_,i)=>18+i)
 assert.ok((await session.commitSessionAction('s1', () => {
  for (const reps of cascadeValues) rpc.sendEvent({ ...firstRow, t:'reps', reps, at:Date.now() })
 })).ok)
 assert.equal(sent.length, atCapacity)
 assert.equal(rt().rpc.liveInFlight.size, 8)
 assert.equal(rt().rpc.liveQueue.length, 12)
 for (const finish of finishes.reverse()) finish()
 const cascade = sent.slice(atCapacity).filter(frame=>frame.t==='reps')
 assert.deepEqual(cascade.map(frame=>frame.reps),cascadeValues)
 assert.ok(cascade.every((frame,i)=>frame.linkEpoch===phoneEpoch && (!i || frame.rev>cascade[i-1].rev)))
 assert.equal(rt().rpc.liveInFlight.size, 0)
 await query('legacy-cleanup')
 await waitFor(()=>rpc.pendingCount()===2)
 const assertLegacyArchiveIsHistorical = () => {
  const status = rpc.synchronizationStatus()
  assert.equal(status.pending, 0)
  assert.equal(status.phonePending, 0)
  assert.equal(status.historicalPending, 2)
 }
 assertLegacyArchiveIsHistorical()
 assert.deepEqual(rt().rpc.outbox.map(e=>e.msg.eventId),['keep-close','keep-summary'])
 assert.deepEqual(sent.filter(m=>['old-weight','old-reps','old-close'].includes(m.eventId)),[])
 await waitFor(()=>sent.filter(m=>m.eventId===failedId).length===2)
 const attempts=sent.filter(m=>m.eventId===failedId)
 assert.equal(attempts[0].rev,attempts[1].rev); assert.equal(attempts[0].linkEpoch,attempts[1].linkEpoch)
 const transact = (t, fields) => session.commitSessionAction('s1', () => rpc.sendEvent({ t, sid: 's1', at: Date.now(), ...fields }))
 assert.ok((await transact('effort', { ex: 0, set: 1, scale: 'rpe', value: 8, effortVersion: Date.now() })).ok)
 await phoneReceiver.idle()
 assert.equal(phoneState.active.entries[0].sets[0].rpe, 8)
 const endsAt = Date.now() + 60000
 assert.ok((await transact('rest', { restId: 'test-rest', startedAt: endsAt - 60000, endsAt, totalSec: 60, leftSec: 60, paused: false })).ok)
 await phoneReceiver.idle()
 assert.equal(phoneState.watchRest?.endsAt, endsAt)
 const addStart = sent.length
 let addedId
 assert.ok((await session.commitSessionAction('s1', s => {
   session.addSet(s, 0); addedId = s.workout.rows[0].at(-1).setId
   rpc.sendEvent({ t: 'add_set', sid: 's1', ex: 0, set: 3, sets: 3, at: Date.now() })
 })).ok)
 await phoneReceiver.idle()
 assert.deepEqual(sent.slice(addStart).find(m => m.t === 'add_set')?.newSetIds, [addedId])
 assert.equal(phoneState.active.entries[0].sets.at(-1).setId, addedId)
 assert.ok((await session.commitSessionAction('s1', s => {
   session.removeSet(s, 0)
   rpc.sendEvent({ t: 'remove_set', sid: 's1', ex: 0, set: 3, sets: 2, removedSetIds: [addedId], at: Date.now() })
 })).ok)
 await phoneReceiver.idle()
 assert.deepEqual(phoneState.active.entries[0].sets.map(row => row.setId), ['r1', 'r2'])
 const beforeActualSet=sent.length; assert.ok((await complete(0)).ok); await waitFor(()=>sent.slice(beforeActualSet).some(m=>m.t==='set'&&m.setId==='r1')); await phoneReceiver.idle(); assert.equal(phoneState.active.entries[0].sets[0].done,true); assert.equal(rpc.pendingCount(),2)
 const sendEffort = async (value, baseEffortVersion) => {
  const boundary = sent.length, effortVersion = Date.now()
  const result = await session.commitSessionAction('s1', state => {
   session.setEffort(state, 0, 0, 'rpe', value, effortVersion)
   rpc.sendEvent({ t:'effort',sid:'s1',ex:0,set:1,scale:'rpe',value,clear:value==null,effortVersion,baseEffortVersion,at:effortVersion })
  })
  assert.ok(result.ok)
  const frame = sent.slice(boundary).find(m=>m.t==='effort')
  assert.ok(frame)
  assert.deepEqual([frame.scale,frame.value,frame.clear,frame.effortVersion,frame.baseEffortVersion], ['rpe',value,value==null,effortVersion,baseEffortVersion])
  await phoneReceiver.idle()
  assert.equal(phoneState.active.entries[0].sets[0].rpe,value ?? undefined)
 }
 await sendEffort(8,0)
 await sendEffort(null,1)
 const setFrame=sent.slice(beforeActualSet).find(m=>m.t==='set'&&m.setId==='r1'); assert.notEqual(setFrame.eventId,'idle-set'); assert.equal(setFrame.weight,undefined); assert.equal(setFrame.reps,undefined); assert.equal(setFrame.rest,undefined); assert.equal(setFrame.workout,undefined); assert.equal(setFrame.summary,undefined); assert.ok(setFrame.setId)
 // A stale SDK callback after close must not retry a live event or touch a new connection.
 holdNext = true
 assert.equal(rpc.sendLiveValue({ t: 'weight', sid: 's1', ex: 0, set: 2, entryInstanceId: 'entry1', setId: 'r2', weight: 46, weightUnit: 'kg' }), true)
 const lateRelease = releaseSend
 releaseSend = null
 const disconnectedId = sent.at(-1).eventId
 holdNext = true
 assert.equal(rpc.sendLiveValue({ ...firstRow, t:'reps', reps:31 }),true)
 const abandonedRetryId=sent.at(-1).eventId
 releaseSend(new Error('retry scheduled just before disconnect')); releaseSend=null
 assert.equal(rt().rpc.liveRetryTimers.size,1)
 const oldEpoch=phoneEpoch
 assert.equal(rt().rpc.liveInFlight.size, 1)
 conn.onClose()
 assert.equal(rt().rpc.liveRetryTimers.size,0)
 assertLegacyArchiveIsHistorical()
 const boundary = sent.length
 assert.equal(rt().rpc.liveInFlight.size, 0)
 assert.ok((await complete(1)).ok)
 assert.equal(sent.length, boundary)
 assert.equal(session.loadState().workout.rows[0][1].done, true)
 assert.equal(rpc.pendingCount(), 2)
 conn.onOpen()
 assertLegacyArchiveIsHistorical()
 assert.notEqual(helloEpoch(),oldEpoch)
 receive({ t:'hello_ack', linkEpoch:oldEpoch })
 receive({ t:'hello_ack', linkEpoch:undefined })
 receive({ t:'STATE_QUERY', requestId:'wrong-ack', linkEpoch:helloEpoch() })
 await delay(50)
 assert.ok(!sent.some(frame=>frame.requestId==='wrong-ack'))
 const restored = await query('reconnect')
 assert.equal(rpc.sendLiveValue({ ...firstRow, t:'reps', reps:77 }),false)
 assertLegacyArchiveIsHistorical()
 lateRelease(new Error('stale SDK callback'))
 assert.equal(rt().rpc.liveInFlight.size, 0)
 assert.equal(errors.some(error => error.eventId === disconnectedId), false)
 assert.equal(sent.filter(m => m.eventId === abandonedRetryId).length, 1)
 assert.deepEqual(sent.filter(m => m.eventId === disconnectedId).length, 1)
 assert.equal(restored.setIdx, 1)
 assert.deepEqual(restored.rows.map(rows => rows.map(r => r.setId)), [['r2']])
 assert.equal(entered, 1)
 assert.ok(!sent.slice(boundary).some(m => m.t === 'set'))
 // An edit committed while offline and an offline close remain watch-local.
 conn.onClose()
 const closed = await session.commitLocalClose('s1','saved'); assert.ok(closed.ok,JSON.stringify(closed))
 rpc.stopServer(); (await import('../src/lib/runtime.js')).bindRuntime({}); rpc.startServer({})
 conn.onOpen()
 const terminal=await query('reboot'); assertLegacyArchiveIsHistorical()
 assert.equal(terminal.active,false); assert.equal(terminal.terminal.disposition,'saved'); assert.equal(terminal.terminal.sid,'s1')
 assert.equal(phoneState.active.watchSid,'s1')
 assert.equal((await accept(start)).reason,'session_closed')
 assert.ok(!sent.slice(boundary).some(m=>m.t==='session_close'))
 assert.equal(disk.get('watch_close_journal_v1')?.entries?.s1,undefined)
 const startedAt=Date.now()-40000, segmentStartedAt=startedAt+1000, pausedAt=startedAt+20000
 const authoritative={ ...start,t:'SYNC_STATE',requestId:'authoritative',startedAt,segmentStartedAt,pausedAt,pausedMs:1500,exIdx:0,setIdx:1,
  rest:{ restId:'phone-rest',startedAt:pausedAt-5000,endsAt:0,totalSec:30,leftSec:25,paused:true,seq:7 } }
 receive({ ...authoritative, linkEpoch:oldEpoch })
 await delay(20); assert.equal(session.loadState().active,false)
 receive(authoritative)
 await waitFor(()=>session.loadState().active)
 let current=session.loadState()
 assert.deepEqual([current.startedAt,current.segmentStartedAt,current.pausedAt,current.pausedMs,current.setIdx], [startedAt,segmentStartedAt,pausedAt,1500,1])
 assert.deepEqual([current.restId,current.restUntil,current.restTargetSec,current.restLeftSec,current.restVersion], ['phone-rest',0,30,25,7])
 assert.deepEqual(current.pendingEdits,[])
 assert.equal(current.workout.rows[0][1].done,false)
 // A transaction that crossed a link boundary may save locally but cannot submit.
 holdStorage=true
 const delayed=transact('reps',{...firstRow,reps:88})
 await waitFor(()=>!!releaseStorage)
 conn.onClose(); conn.onOpen(); await query('delayed-commit')
 receive({ ...authoritative, requestId:'after-delay', pausedAt:0, rest:null })
 releaseStorage(); releaseStorage=null
 assert.ok((await delayed).ok)
 await waitFor(()=>session.loadState().restId==='')
 assert.ok(!sent.some(frame=>frame.t==='reps'&&frame.reps===88))
 // The current phone may close the mirror without causing a phone-led echo.
 receive({ t:'session_close',sid:'s1',disposition:'discarded',eventId:'remote-close',closedAt:Date.now(),linkEpoch:oldEpoch })
 await delay(20); assert.equal(session.loadState().active,true)
 receive({ t:'session_close',sid:'s1',disposition:'discarded',eventId:'remote-close',closedAt:Date.now() })
 await waitFor(()=>sent.some(frame=>frame.t==='session_close_ack'&&frame.eventId==='remote-close'&&frame.linkEpoch===phoneEpoch))
 assert.equal(session.loadState().active,false)
 assert.ok(!sent.slice(boundary).some(m=>m.t==='session_close'))
 const next = {...start,sid:'s2',requestId:'start2'}
 phoneState.active = phoneSession('s2')
 assert.equal((await accept(next)).status,'accepted')
 // A bridge receipt (success()) frees no slot on its own when the phone
 // advertises durable business receipts. A same-link retry keeps its event ID.
 receive({ t:'hello_ack', capabilities:{ stateSnapshot:true,deviceSelection:true,liveCommitReceipt:true } })
 const receiptBoundary = sent.length
 assert.equal(rpc.sendLiveValue({ ...firstRow, sid:'s2',t:'reps',reps:21 }),true)
 const waiting = sent[receiptBoundary]
 assert.ok(waiting.eventId)
 assert.equal(rt().rpc.liveInFlight.size,1)
 receive({ t:'live_committed',linkEpoch:oldEpoch,sid:'s2',eventId:waiting.eventId,status:'committed' })
 assert.equal(rt().rpc.liveInFlight.size,1)
 await waitFor(()=>sent.filter(frame=>frame.eventId===waiting.eventId).length===2, 400)
 receive({ t:'live_committed',sid:'s2',eventId:waiting.eventId,status:'committed' })
 assert.equal(rt().rpc.liveInFlight.size,0)
 await phoneReceiver.idle()
 assert.equal(phoneState.active.entries[0].sets[0].r,'21')
 const closeBoundary = sent.length, closedAt = Date.now()
 const liveClose = await session.commitLocalClose('s2','discarded',closedAt)
 assert.ok(liveClose.ok)
 const closeFrame = sent.slice(closeBoundary).find(m=>m.t==='session_close')
 assert.ok(closeFrame)
 assert.deepEqual([closeFrame.sid,closeFrame.disposition,closeFrame.closedAt], ['s2','discarded',closedAt])
 await phoneReceiver.idle()
 assert.equal(phoneState.active,null)
 assert.equal(phoneState.watchClosed.s2.disposition,'discarded')
 assert.equal(closeFrame.linkEpoch,phoneEpoch)
 assert.equal(rpc.pendingCount(),2)
 console.log('PASS: V4 handshake, epoch-bound sends/retries, cascade overflow, offline close recovery, delayed commits and scoped close.')
} finally { phoneReceiver.dispose(); rpc.stopServer(); rt().destroyed=true }
