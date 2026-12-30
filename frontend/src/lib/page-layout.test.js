import { describe, expect, it } from 'vitest'
import { PAGES, arrange, cardState, groupHidden, isCustom, layoutOf, moveCard, orderedCards, moveSection, placeSection, resetLayout, setCardState, sortSections, statsSectionOrder } from './page-layout.js'
import { mergeStates, stampEdits } from './sync-merge.js'

const ids = page => PAGES[page].map(c => c.id)

describe('page layout (Home and Stats, #1119)', () => {
  it('nothing stored is the page as it always was', () => {
    expect(arrange({}, 'home', ids('home'))).toEqual(ids('home'))
    expect(arrange({ layout: 'junk' }, 'stats', ids('stats'))).toEqual(ids('stats'))
    expect(isCustom({}, 'home')).toBe(false)
  })

  it('hides and folds a card, and a hidden card is not also folded', () => {
    const s = {}
    setCardState(s, 'home', 'deload', 'hidden')
    setCardState(s, 'home', 'streak', 'folded')
    expect(cardState(s, 'home', 'deload')).toBe('hidden')
    expect(cardState(s, 'home', 'streak')).toBe('folded')
    expect(arrange(s, 'home', ids('home'))).not.toContain('deload')
    setCardState(s, 'home', 'streak', 'hidden')
    expect(layoutOf(s, 'home').folded).toEqual([])
    setCardState(s, 'home', 'streak', 'shown')
    expect(cardState(s, 'home', 'streak')).toBe('shown')
  })

  it('only draws the cards the view can draw right now', () => {
    expect(arrange({}, 'home', ['streak', 'recap'])).toEqual(['recap', 'streak'])
  })

  it('moves a card among its neighbours and stops at the edge', () => {
    const s = {}
    expect(moveCard(s, 'home', 'streak', -1)).toBe(true)
    expect(arrange(s, 'home', ids('home')).slice(-2)).toEqual(['streak', 'measurements'])
    expect(moveCard(s, 'home', 'recap', -1)).toBe(false)
  })

  it('on Stats a card stays inside its own part', () => {
    const s = {}
    expect(moveCard(s, 'stats', 'recent', 1)).toBe(false) // last of Overview
    expect(moveCard(s, 'stats', 'bodyweight', -1)).toBe(false) // alone in Body
    expect(moveCard(s, 'stats', 'muscles', -1)).toBe(true)
    const lifts = orderedCards(s, 'stats').filter(c => c.group === 'lifts').map(c => c.id)
    expect(lifts).toEqual(['muscles', 'progress', 'strength'])
    const groups = orderedCards(s, 'stats').map(c => c.group)
    expect(groups).toEqual([...groups].sort((a, b) => ['overview', 'body', 'lifts', 'effort'].indexOf(a) - ['overview', 'body', 'lifts', 'effort'].indexOf(b)))
  })

  it('a card that is new in a later version keeps its built-in place in a stored order', () => {
    const s = { layout: { home: { order: ['streak', 'recap', 'deload'] } } }
    const got = orderedCards(s, 'home').map(c => c.id)
    expect(got.slice(0, 2)).toEqual(['streak', 'recap'])
    expect(got).toHaveLength(ids('home').length)
    expect(got.indexOf('recovery')).toBe(got.indexOf('recap') + 1)
  })

  it('ignores ids it does not know', () => {
    const s = { layout: { home: { order: ['nope', 'streak'], hidden: ['ghost'], folded: [7] } } }
    expect(layoutOf(s, 'home')).toEqual({ order: ['streak'], hidden: [], folded: [] })
  })

  it('the old body weight switch and the layout are one setting', () => {
    const s = { showWeightCard: false }
    expect(cardState(s, 'home', 'bodyweight')).toBe('hidden')
    setCardState(s, 'home', 'bodyweight', 'shown')
    expect(s.showWeightCard).toBe(true)
    setCardState(s, 'home', 'bodyweight', 'hidden')
    expect(s.showWeightCard).toBe(false)
    expect(layoutOf(s, 'home').hidden).toEqual(['bodyweight'])
  })

  it('a part of Stats with every card hidden is gone, and reset brings everything back', () => {
    const s = {}
    setCardState(s, 'stats', 'effort', 'hidden')
    expect(groupHidden(s, 'stats', 'effort')).toBe(false)
    setCardState(s, 'stats', 'time', 'hidden')
    expect(groupHidden(s, 'stats', 'effort')).toBe(true)
    setCardState(s, 'home', 'bodyweight', 'hidden')
    resetLayout(s, 'stats'); resetLayout(s, 'home')
    expect(isCustom(s, 'stats')).toBe(false)
    expect(s.showWeightCard).toBe(true)
    expect(arrange(s, 'stats', ids('stats'))).toEqual(ids('stats'))
  })
})

// #1833: the order of Stats' parts, a profile setting of its own.
describe('Stats section order', () => {
  it('is the built-in order for an old profile; unknown and repeated ids are dropped, a missing part sits after its built-in neighbour', () => {
    expect(statsSectionOrder({})).toEqual(['overview', 'body', 'lifts', 'effort'])
    expect(statsSectionOrder({ statsSectionOrder: ['lifts', 'nope', 'lifts', 7, 'overview'] })).toEqual(['lifts', 'effort', 'overview', 'body'])
    expect(sortSections({ statsSectionOrder: ['effort', 'lifts', 'overview', 'body'] }, ['overview', 'lifts'])).toEqual(['lifts', 'overview'])
  })

  it('moves among the offered parts only; one it does not list keeps its slot', () => {
    const s = {}
    const offered = ['overview', 'lifts', 'effort']
    expect(placeSection(s, offered, 'body', 'overview')).toBe(false)
    expect(placeSection(s, offered, 'effort', 'overview')).toBe(true)
    expect(statsSectionOrder(s)).toEqual(['effort', 'body', 'overview', 'lifts'])
    expect(isCustom(s, 'stats')).toBe(true)
    expect(moveSection(s, offered, 'effort', -1)).toBe(false)
    expect(moveSection(s, offered, 'effort', 1)).toBe(true)
    expect(moveSection(s, offered, 'effort', 1)).toBe(true)
    // back to the built-in order: nothing is left stored
    expect('statsSectionOrder' in s).toBe(false)
    expect(isCustom(s, 'stats')).toBe(false)
  })

  it('survives card edits, and Reset clears it', () => {
    const s = {}
    placeSection(s, ['overview', 'body', 'lifts'], 'lifts', 'overview')
    setCardState(s, 'stats', 'recent', 'hidden')
    moveCard(s, 'stats', 'muscles', -1)
    expect(statsSectionOrder(s)).toEqual(['lifts', 'overview', 'body', 'effort'])
    resetLayout(s, 'stats')
    expect('statsSectionOrder' in s).toBe(false)
    expect(cardState(s, 'stats', 'recent')).toBe('shown')
  })

  it('syncs as its own stamped setting: an older app\'s card edit does not undo a reorder', () => {
    const base = { _ts: 1, unit: 'kg', workouts: [], routines: [] }
    const phone = structuredClone(base); phone._ts = 2
    placeSection(phone, ['overview', 'body', 'lifts'], 'lifts', 'overview')
    stampEdits(base, phone, 2)
    expect(phone.edited.statsSectionOrder).toBe(2)
    // an older app rewrites layout.stats whole and knows nothing of the order
    const old = structuredClone(base); old._ts = 3; old.layout = { stats: { order: [], hidden: ['recent'], folded: [] } }
    stampEdits(base, old, 3)
    for (const m of [mergeStates(phone, old), mergeStates(old, phone)]) {
      expect(statsSectionOrder(m)).toEqual(['lifts', 'overview', 'body', 'effort'])
      expect(cardState(m, 'stats', 'recent')).toBe('hidden')
    }
    // a later Reset wins over the earlier reorder
    const reset = structuredClone(phone); reset._ts = 4; resetLayout(reset, 'stats'); stampEdits(phone, reset, 4)
    expect(statsSectionOrder(mergeStates(reset, phone))).toEqual(['overview', 'body', 'lifts', 'effort'])
    expect(statsSectionOrder(mergeStates(phone, reset))).toEqual(['overview', 'body', 'lifts', 'effort'])
  })
})
