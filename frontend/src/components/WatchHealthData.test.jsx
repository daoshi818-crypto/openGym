// @vitest-environment happy-dom
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import WatchHealthData from './WatchHealthData.jsx'
const m = vi.hoisted(() => ({availability:'available',android:false,data:{records:[]},hc:{on:false},enable:vi.fn(async () => ({ok:true})),retry:vi.fn(async () => ({on:true}))}))
vi.mock('../lib/mobile.js',()=>({MOBILE:true,isAndroid:async()=>m.android}))
vi.mock('../lib/i18n.js',()=>({t:(key,...args)=>key.replace(/\{(\d+)\}/g,(_,i)=>args[i])}))
vi.mock('../store/useStore.js',()=>({useStore:fn=>fn({S:{}})}))
vi.mock('react-router-dom',()=>({useNavigate:()=>vi.fn()}))
vi.mock('../lib/watch-health.js',()=>({loadWatchHealth:async()=>m.data,onWatchHealthChange:()=>()=>{},latestWatchHealth:data=>Object.fromEntries(data.records.map(row=>[row.type+':'+row.kind,row]))}))
vi.mock('../lib/watch-link.js',()=>({healthWatchState:()=> 'ready',onHealthWatchState:()=>()=>{},healthWatchLastError:()=>'',connectHealthWatch:async()=>true,openHealthWatchApp:async()=>({ok:true})}))
vi.mock('../lib/watch-health-connect.js',()=>({loadWatchHealthConnect:async()=>m.hc,watchHealthConnectStatus:async()=>({status:m.availability}),onWatchHealthConnectChange:()=>()=>{},enableWatchHealthConnect:()=>m.enable(),disableWatchHealthConnect:async()=>({on:false}),syncWatchHealthConnect:()=>m.retry()}))
vi.mock('../lib/health-sync.js',()=>({openHealthConnect:vi.fn()}))
globalThis.IS_REACT_ACT_ENVIRONMENT=true
let host,root
async function mount(){host=document.createElement('div');document.body.appendChild(host);root=createRoot(host);await act(async()=>root.render(<WatchHealthData />))}
afterEach(()=>{act(()=>root.unmount());host.remove();m.availability='available';m.android=false;m.hc={on:false};m.data={records:[]};vi.clearAllMocks()})
const button=text=>[...host.querySelectorAll('button')].find(b=>b.textContent===text)
describe('watch health page',()=>{
 it('allows disabling an enabled export when Health Connect is unavailable',async()=>{m.android=true;m.hc={on:true};m.availability='missing';await mount();expect(button('Stop health export').disabled).toBe(false);await act(async()=>button('Stop health export').click());expect(button('Authorize health export').disabled).toBe(true)})
 it('explains browser limitations without requesting permission',async()=>{await mount();expect(host.textContent).toContain('requires the Android app');expect(button('Connect health watch').disabled).toBe(true);expect(m.enable).not.toHaveBeenCalled();expect(host.textContent).toContain('SDK binding does not confirm watch delivery')})
 it('does not substitute another day for a missing date',async()=>{m.data={records:[{type:'STEP_COUNT',kind:'sum',value:100,at:Date.now()-3*86400000,startTime:Date.now()-4*86400000}]};await mount();expect(host.textContent).toContain('No snapshots for this date.');expect(host.textContent).not.toContain('100 steps')})
 it('shows actual cumulative timestamp and export limitations',async()=>{m.data={records:[{type:'STEP_COUNT',kind:'sum',value:123,at:Date.now(),startTime:Date.now()-3600000}]};await mount();expect(host.textContent).toContain('123 steps');expect(host.textContent).toContain('Total through');expect(host.textContent).toContain('two real samples');expect(host.textContent).toContain('Phone cache: 90 days')})
 it('authorizes explicitly and offers retry for enabled exports',async()=>{m.android=true;await mount();await act(async()=>button('Authorize health export').click());expect(m.enable).toHaveBeenCalledTimes(1);m.hc={on:true,error:'failed'};await act(async()=>button('Refresh saved data').click());expect(button('Retry health export').disabled).toBe(false);await act(async()=>button('Retry health export').click());expect(m.retry).toHaveBeenCalledTimes(1)})
})
