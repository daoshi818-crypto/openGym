const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const source = name => fs.readFileSync(path.join(__dirname, '../src/lib', name), 'utf8').replace(/^\uFEFF/, '')
const dataUrl = text => 'data:text/javascript;base64,' + Buffer.from(text).toString('base64')
const dataText = source('health-data.js')
const captureModule = () => import(dataUrl(source('health-capture.js').replace("'./health-data.js'", JSON.stringify(dataUrl(dataText)))))
const scheduleModule = () => import(dataUrl(source('snapshot-schedule.js')))
const tick = () => new Promise(r => setImmediate(r))
test('strict schema and same UTC bucket real pairs', async () => {
 const { validHealthRecord } = await import(dataUrl(dataText))
 const at = 1800000001000
 const row = { type:'HEART_RATE', kind:'sample', value:80, at, previous:{at:at-1000,value:70} }
 assert.equal(validHealthRecord(row), true)
 assert.equal(validHealthRecord({...row, previous:{at,value:70}}), false)
 assert.equal(validHealthRecord({...row, previous:{at:at-300001,value:70}}), false)
 assert.equal(validHealthRecord({...row, value:null}), false)
})
test('foreground stops ownership; ACK clears only matching durable flight; background has no subscriptions', async () => {
 const { createHealthCapture } = await captureModule()
 let time = 1800000001000, interval, snapshot, saved=[], sent=[], subscriptions=[], removed=[]
 const callbacks = {}
 const health = { DATA_TYPES:{HEART_RATE:1,WALKING_SPEED:2},STATISTIC_TYPES:{MIN:1,MAX:2},
  subscribeSample:o=>{subscriptions.push(o.dataType);callbacks[o.dataType]=o.callback}, unsubscribeSample:o=>removed.push(o.dataType),
  getRecentSamples:o=>o.success([]),getTodayStatistic:o=>o.fail() }
 const opts = {health,isConnected:()=>true,canSend:()=>true,send:o=>sent.push(o),readPending:()=>saved,
  savePending:async rows=>{saved=JSON.parse(JSON.stringify(rows));return true},now:()=>time,every:fn=>{interval=fn;return 1},cancel:()=>{},onChange:s=>snapshot=s}
 const c = createHealthCapture(opts); c.start(); callbacks[1]({value:70,timeStamp:time}); time+=1000; callbacks[1]({value:80,timeStamp:time}); interval(); await tick()
 assert.deepEqual(saved[0].previous,{at:time-1000,value:70})
 assert.equal(sent.length,1); c.acknowledge({batchId:'wrong',status:'saved'}); assert.equal(snapshot.pending,1)
 c.acknowledge({batchId:sent[0].batchId,status:'saved'}); assert.equal(snapshot.pending,0)
 c.stop(); callbacks[1]({value:90,timeStamp:time+1000}); assert.deepEqual(removed,[1,2]); assert.equal(snapshot.pending,0)
 subscriptions=[]; const bg=createHealthCapture({...opts,subscribe:false});bg.start(); assert.deepEqual(subscriptions,[]);bg.stop()
})
test('schedule defaults off, persists IDs, blocks duplicate, disables before cancel and handles late callback', async () => {
 const {createSnapshotSchedule}=await scheduleModule()
 let stored, request, timeout, calls=0, canceled=[]
 const s=createSnapshotSchedule({read:()=>stored,write:async v=>{stored={...v};return true},later:fn=>{timeout=fn;return 1},cancelTimer:()=>{},
  schedule:{scheduleJob:o=>{calls++;request=o},cancel:id=>{assert.equal(stored.enabled,false);canceled.push(id);return true}}})
 assert.equal(s.status().enabled,false)
 await s.enable();assert.equal(stored.registering,true);await s.enable();assert.equal(calls,1)
 await request.success({id:5});assert.equal(stored.enabled,true);await s.disable();assert.deepEqual(canceled,[5]);assert.equal(stored.id,null)
 await s.enable(); const late = request; await timeout();assert.equal(stored.enabled,false);await s.enable();assert.equal(calls,3)
 const newToken=stored.token; await late.success({id:6});assert.deepEqual(canceled,[5,6]);assert.equal(stored.token,newToken);await request.fail('',-28);assert.equal(stored.enabled,false)
})
test('schedule cancellation failure stays disabled with ID for retry',async()=>{
 const {createSnapshotSchedule}=await scheduleModule();let stored={enabled:true,id:7,registering:false}
 const s=createSnapshotSchedule({read:()=>stored,write:async v=>{stored=v;return true},schedule:{cancel:()=>false}})
 assert.equal(await s.disable(),false);assert.equal(stored.enabled,false);assert.equal(stored.id,7)
 await s.enable();assert.equal(stored.enabled,false)
})
test('transport rejects unaddressed or wrong-package ACK and empty SDK success',async()=>{
 const text=source('rpc.js').replace(/^import [^\n]*\n/gm,'').replace("const state = () => runtime().healthRpc", "const owner = {}; const runtime = () => owner; const state = () => runtime().healthRpc")
 const {decodeHealthAck}=await import(dataUrl(text))
 assert.equal(decodeHealthAck(undefined),null)
 assert.equal(decodeHealthAck({code:0}),null)
 assert.equal(decodeHealthAck({t:'health_batch_ack',batchId:'x',status:'saved'}),null)
 const ack={t:'health_batch_ack',batchId:'x',status:'saved',targetPackage:'com.zcode.gymhealth'}
 assert.deepEqual(decodeHealthAck({data:JSON.stringify(ack)}),ack)
 assert.equal(decodeHealthAck({...ack,targetPackage:'com.zcode.gymtimer'}),null)
})

test('flush sends the frozen persisted version when samples arrive during storage write', async()=>{
 const {createHealthCapture}=await captureModule(); let time=1800000001000, interval, callback, resolveWrite, sent=[]
 const c=createHealthCapture({health:{DATA_TYPES:{HEART_RATE:1},STATISTIC_TYPES:{MIN:1,MAX:2}, subscribeSample:o=>callback=o.callback,unsubscribeSample:()=>{},getRecentSamples:o=>o.success([]),getTodayStatistic:o=>o.fail()},
 isConnected:()=>true,canSend:()=>true,send:o=>sent.push(o),readPending:()=>[],savePending:()=>new Promise(r=>resolveWrite=r),now:()=>time,every:fn=>{interval=fn;return 1},cancel:()=>{}})
 c.start();callback({value:70,timeStamp:time});interval();time+=1000;callback({value:80,timeStamp:time});resolveWrite(true);await tick()
 assert.equal(sent[0].records[0].value,70);c.stop()
})
test('quick foreground restart reads synchronous pending mirror before disk completion',async()=>{
 const {createHealthCapture}=await captureModule();let mirror=[],cb,interval,snapshot;const pendingWrites=[]
 const opts={health:{DATA_TYPES:{HEART_RATE:1},STATISTIC_TYPES:{MIN:1,MAX:2},subscribeSample:o=>cb=o.callback,unsubscribeSample:()=>{},getRecentSamples:o=>o.success([]),getTodayStatistic:o=>o.fail()},
 isConnected:()=>false,canSend:()=>true,send:()=>{},readPending:()=>mirror,savePending:rows=>{mirror=JSON.parse(JSON.stringify(rows));return new Promise(r=>pendingWrites.push(r))},now:()=>1800000001000,every:fn=>{interval=fn;return 1},cancel:()=>{},onChange:s=>snapshot=s}
 const first=createHealthCapture(opts);first.start();cb({value:70,timeStamp:1800000001000});first.stop()
 const second=createHealthCapture(opts);second.start();assert.equal(snapshot.pending,1);assert.equal(snapshot.latest['HEART_RATE:sample'].value,70);second.stop();pendingWrites.forEach(r=>r(true));await tick()
})
test('background starts with core daily totals even if samples never reply',async()=>{
 const {createHealthCapture}=await captureModule();let interval,time=1800000001000;const requests=[]
 const types={};['HEART_RATE','STANDING','INTENSITY_SPORT','STEP_COUNT','DISTANCE','CALORIES'].forEach(t=>types[t]=t)
 const c=createHealthCapture({health:{DATA_TYPES:types,STATISTIC_TYPES:{SUM:'sum'},getTodayStatistic:o=>requests.push(o.dataType),getRecentSamples:()=>{}},subscribe:false,background:true,isConnected:()=>false,canSend:()=>true,send:()=>{},readPending:()=>[],savePending:async()=>true,now:()=>time,every:fn=>{interval=fn;return 1},cancel:()=>{}})
 c.start();for(let i=0;i<25;i++){time+=1000;interval()}assert.deepEqual(requests,['STANDING','INTENSITY_SPORT','STEP_COUNT','DISTANCE','CALORIES']);c.stop()
})
