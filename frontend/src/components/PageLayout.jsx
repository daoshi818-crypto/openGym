// The parts of "arrange your own Home and Stats" you can see (lib/page-layout.js has the rules):
//   <Arranged>      draws a page's cards in the person's order, folded ones as one line, and tells
//                   lib/card-live.js which of them drew anything
//   <CustomizeLink> the quiet button at the end of the page that opens the sheet
//   layoutSheet()   the sheet: Show / Collapsed / Hide per card, and its place among its neighbours;
//                   on Stats also the order of the parts themselves (#1833)
import { useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react'
import { useStore } from '../store/useStore.js'
import { useUI } from '../store/useUI.js'
import { t } from '../lib/i18n.js'
import { isOn } from '../lib/modules.js'
import { useListReorder } from '../lib/use-list-reorder.js'
import { reportCard, cardLive, liveVersion, subscribeLive } from '../lib/card-live.js'
import Icon from './Icon.jsx'
import { Button, Segmented } from './ui.jsx'
import {
  PAGES, GROUP_LABELS, arrange, cardState, orderedCards, setCardState, moveCard, placeCard,
  resetLayout, isCustom, sortSections, placeSection, moveSection,
} from '../lib/page-layout.js'

const labelOf = (page, id) => t(PAGES[page].find(c => c.id === id)?.label || id)

function Fold({ page, id, label, children }) {
  const [open, setOpen] = useState(false)
  const [has, setHas] = useState(true)
  const body = useRef(null)
  useLayoutEffect(() => {
    const now = !!body.current && body.current.childElementCount > 0
    if (now !== has) setHas(now)
    reportCard(page, id, now)
  })
  return <div className={'fold' + (open ? ' open' : '')} data-fold>
    {has && <button type="button" className="fold-h" aria-expanded={open} onClick={() => setOpen(o => !o)}>
      <span>{label}</span><Icon name={open ? 'chevronUp' : 'chevronDown'} />
    </button>}
    <div ref={body} className="fold-b" hidden={!open}>{children}</div>
  </div>
}

function Shown({ page, id, children }) {
  const el = useRef(null)
  useLayoutEffect(() => { reportCard(page, id, !!el.current && el.current.childElementCount > 0) })
  return <div ref={el} className="arr" data-card={id}>{children}</div>
}

/**
 * `items`: [{ id, node }] in the built-in order; falsy nodes are cards that do not apply right now.
 */
export function Arranged({ page, items, S }) {
  const live = items.filter(x => x && x.node)
  const byId = new Map(live.map(x => [x.id, x.node]))
  const off = items.filter(x => x && !x.node).map(x => x.id).join(',')
  useLayoutEffect(() => { for (const id of off ? off.split(',') : []) reportCard(page, id, false) }, [page, off])
  return arrange(S, page, live.map(x => x.id)).map(id => cardState(S, page, id) === 'folded'
    ? <Fold key={id} page={page} id={id} label={labelOf(page, id)}>{byId.get(id)}</Fold>
    : <Shown key={id} page={page} id={id}>{byId.get(id)}</Shown>)
}

export function CustomizeLink({ page }) {
  return <div className="customize-link">
    <Button size="sm" variant="ghost" className="dim" icon="layout" onClick={() => layoutSheet(page)}>{t('Customize')}</Button>
  </div>
}

const STATES = () => [{ value: 'shown', label: t('Show') }, { value: 'folded', label: t('Collapsed') }, { value: 'hidden', label: t('Hide') }]

/** One part of the page (all of Home, or one of Stats' parts): its rows, in order, movable. */
function LayoutGroup({ page, group, cards, S, update }) {
  useSyncExternalStore(subscribeLive, liveVersion)
  const ids = cards.map(c => c.id)
  const r = useListReorder(cards.length, (from, to) => update(s => { placeCard(s, page, ids[from], ids[to]) }))
  return <div className="lay-group">
    {group && <h4 className="sec">{t(GROUP_LABELS[group])}</h4>}
    <div className="sect-b lay-list" ref={r.listRef}>
      {cards.map((c, i) => {
        const name = t(c.label), state = cardState(S, page, c.id)
        const empty = state !== 'hidden' && cardLive(page, c.id) === false
        return <div key={c.id} data-reorder-row data-reorder-key={c.id} data-lay={c.id} style={r.rowStyle(i)}
          className={'lay-row' + (state === 'hidden' ? ' off' : '') + (r.drag?.from === i ? ' held' : '')}>
          <div className="lay-top">
            {cards.length > 1 && <button type="button" className="lay-grip" aria-label={t('Move {0}', name)} title={t('Drag to reorder')} {...r.handle(i)}>
              <Icon name="grip" />
            </button>}
            <span className="lay-name">{name}{empty && <span className="lay-hint">{t('Shows up when there is something to show')}</span>}</span>
            <span className="lay-move">
              <button type="button" className="iconbtn" aria-label={t('Move {0} up', name)} disabled={i === 0}
                onClick={() => update(s => { moveCard(s, page, c.id, -1) })}><Icon name="chevronUp" /></button>
              <button type="button" className="iconbtn" aria-label={t('Move {0} down', name)} disabled={i === cards.length - 1}
                onClick={() => update(s => { moveCard(s, page, c.id, 1) })}><Icon name="chevronDown" /></button>
            </span>
          </div>
          <Segmented ariaLabel={name} value={state} options={STATES()} onChange={v => update(s => { setCardState(s, page, c.id, v) })} />
        </div>
      })}
    </div>
  </div>
}

/** Stats' parts, in the page's order (#1833): drag handle + arrow buttons. */
function SectionOrder({ groups, update }) {
  const r = useListReorder(groups.length, (from, to) => update(s => { placeSection(s, groups, groups[from], groups[to]) }))
  return <div className="lay-group" data-lay-sections>
    <h4 className="sec">{t('Sections')}</h4>
    <div className="sect-b lay-list" ref={r.listRef}>
      {groups.map((g, i) => {
        const name = t(GROUP_LABELS[g])
        return <div key={g} data-reorder-row data-reorder-key={g} data-lay-section={g} style={r.rowStyle(i)}
          className={'lay-row' + (r.drag?.from === i ? ' held' : '')}>
          <div className="lay-top">
            <button type="button" className="lay-grip" aria-label={t('Move {0}', name)} title={t('Drag to reorder')} {...r.handle(i)}>
              <Icon name="grip" />
            </button>
            <span className="lay-name">{name}</span>
            <span className="lay-move">
              <button type="button" className="iconbtn" aria-label={t('Move {0} up', name)} disabled={i === 0}
                onClick={() => update(s => { moveSection(s, groups, g, -1) })}><Icon name="chevronUp" /></button>
              <button type="button" className="iconbtn" aria-label={t('Move {0} down', name)} disabled={i === groups.length - 1}
                onClick={() => update(s => { moveSection(s, groups, g, 1) })}><Icon name="chevronDown" /></button>
            </span>
          </div>
        </div>
      })}
    </div>
  </div>
}

function LayoutSheet({ page, close }) {
  const S = useStore(s => s.S)
  const update = useStore(s => s.update)
  // Which cards to offer is decided once, as the sheet opens: what the page drew, plus the hidden
  // ones. A card turned on here that has nothing yet stays in the list, with a word on when.
  const [offered] = useState(() => new Set(orderedCards(S, page)
    .filter(c => cardState(S, page, c.id) === 'hidden' || cardLive(page, c.id) !== false).map(c => c.id)))
  const cards = orderedCards(S, page).filter(c => (!c.needs || isOn(S, c.needs)) && offered.has(c.id))
  const inCards = [...new Set(cards.map(c => c.group))]
  // Stats' parts in the page's own order, so the sheet reads top to bottom like the page.
  const groups = page === 'stats' ? sortSections(S, inCards) : inCards
  return <>
    <h3>{t('Customize')} · {t(page === 'home' ? 'Home' : 'Stats')}</h3>
    <div className="muted small">{t('Show what you use, collapse what you rarely open and hide the rest. Hold a card to move it.')}</div>
    {page === 'stats' && groups.length > 1 && <SectionOrder groups={groups} update={update} />}
    {groups.map(g => <LayoutGroup key={g || 'all'} page={page} group={g} cards={cards.filter(c => c.group === g)} S={S} update={update} />)}
    <div style={{ height: 14 }} />
    <Button variant="primary" onClick={close}>{t('Done')}</Button>
    {isCustom(S, page) && <><div style={{ height: 8 }} /><Button onClick={() => update(s => { resetLayout(s, page) })}>{t('Reset')}</Button></>}
  </>
}

export const layoutSheet = page => useUI.getState().openSheet(close => <LayoutSheet page={page} close={close} />)
