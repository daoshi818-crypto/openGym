// @vitest-environment happy-dom
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { DEF, useStore } from '../store/useStore.js'
import { useUI } from '../store/useUI.js'
import { resetLive } from '../lib/card-live.js'
import { Arranged, layoutSheet } from './PageLayout.jsx'

globalThis.IS_REACT_ACT_ENVIRONMENT = true
const clone = v => JSON.parse(JSON.stringify(v))

const mounted = []
function renderNode(node) {
  const host = document.createElement('div')
  document.body.appendChild(host)
  const root = createRoot(host)
  mounted.push(root)
  act(() => root.render(node))
  return host
}
function mountTopSheet() {
  const sheet = useUI.getState().sheets.at(-1)
  return renderNode(sheet.render(() => useUI.getState().closeSheet(sheet.id)))
}

beforeEach(() => {
  resetLive()
  useUI.setState({ sheets: [], toastMsg: '' })
  useStore.setState({ S: clone(DEF), user: null })
  document.body.innerHTML = ''
})
afterEach(() => { act(() => { mounted.splice(0).forEach(r => r.unmount()) }) })

describe('PageLayout', () => {
  it('arranges, folds and hides cards according to S.layout', () => {
    const items = [
      { id: 'checkin', node: <div className="card">Checkin</div> },
      { id: 'bodyweight', node: <div className="card">BW</div> },
      { id: 'streak', node: <div className="card">Streak</div> },
    ]
    const S = { ...clone(DEF), layout: { home: { order: ['streak', 'checkin', 'bodyweight'], folded: ['bodyweight'], hidden: ['checkin'] } } }
    const host = renderNode(<Arranged page="home" S={S} items={items} />)
    expect(host.textContent).not.toContain('Checkin')
    expect(host.querySelector('[data-card="streak"]')).toBeTruthy()
    const fold = host.querySelector('[data-fold]')
    expect(fold).toBeTruthy()
    expect(fold.querySelector('.fold-b').hidden).toBe(true)
    act(() => { fold.querySelector('.fold-h').click() })
    expect(fold.querySelector('.fold-b').hidden).toBe(false)
  })

  it('layoutSheet moves cards and Stats sections, and Reset restores defaults', () => {
    // Report live stats cards so layoutSheet offers them.
    const S = clone(DEF)
    renderNode(<Arranged page="stats" S={S} items={[
      { id: 'totals', node: <div>Totals</div> },
      { id: 'activity', node: <div>Activity</div> },
      { id: 'bodyweight', node: <div>BW</div> },
      { id: 'progress', node: <div>Progress</div> },
    ]} />)
    layoutSheet('stats')
    const sheet = mountTopSheet()
    const downBtn = sheet.querySelector('[data-lay-section="overview"] button[aria-label="Move Overview down"]')
    expect(downBtn).toBeTruthy()
    act(() => { downBtn.click() })
    expect(useStore.getState().S.statsSectionOrder[0]).toBe('body')
    const resetBtn = [...sheet.querySelectorAll('button')].find(b => b.textContent.trim() === 'Reset')
    expect(resetBtn).toBeTruthy()
    act(() => { resetBtn.click() })
    expect(useStore.getState().S.statsSectionOrder).toBeUndefined()
  })
})
