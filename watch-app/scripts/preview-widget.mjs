// Browser rendering of native UX for review.
import { readFileSync, writeFileSync, mkdirSync, readdirSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'
import { projectCard } from '../src/widgets/TrainingCard/card-model.js'

const widget = fileURLToPath(new URL('../src/widgets/TrainingCard/', import.meta.url))
const output = fileURLToPath(new URL('../preview-widget/', import.meta.url))
const ux = readFileSync(join(widget, 'index.ux'), 'utf8')
const markup = ux.match(/<template>([\s\S]*?)<\/template>/)[1]
const css = ux.match(/<style>([\s\S]*?)<\/style>/)[1]
  .replace(/\(max-height: 210\)/g, '(max-height: 210px)')
  .replace(/\blines:\s*(\d+);/g, '-webkit-line-clamp: $1;')
const assets = Object.fromEntries(readdirSync(join(widget, 'assets')).filter(name => name.endsWith('.svg')).map(name => [
  '/widgets/TrainingCard/assets/' + name,
  'data:image/svg+xml;base64,' + readFileSync(join(widget, 'assets', name)).toString('base64'),
]))

const now = new Date(2026, 10, 2, 12).getTime()
const row = (done, w = '62.5', r = '8') => ({ done, w, r })
const session = {
  active: true, startedAt: now - 1920000, protocolVersion: 4, exIdx: 1, setIdx: 2,
  hr: { last: 118, sampleAt: now - 5000 },
  workout: {
    name: '推部训练',
    exercises: ['上斜哑铃卧推', '杠铃卧推', '哑铃推肩', '绳索下压'].map(name => ({ name })),
    rows: [
      [row(true), row(true), row(true), row(true)],
      [row(true), row(true), row(false), row(false)],
      [row(false), row(false), row(false)],
      [row(false), row(false)],
    ],
  },
}
const rest = { ...session, restUntil: now + 84000, restTargetSec: 120 }
const summary = { workout: '推部训练', totalMinutes: 52, volume: 5230, sets: 13, savedAt: now }
const longName = '上斜哑铃交替卧推，慢速离心三秒并在最低点停顿，双手保持中立握距'
const extreme = {
  ...session,
  workout: { name: longName, exercises: [{ name: longName }], rows: [[row(false, '99999.999', '99999')]] },
  exIdx: 0, setIdx: 0,
}
const fixtures = [
  ['idle', '空闲待机', {}],
  ['active', '进行中', { session }],
  ['rest', '组间休息', { session: rest }],
  ['paused', '暂停', { session: { ...session, pausedAt: now } }],
  ['complete', '待结算', { session: { ...session, startedAt: now - 2900000,
    workout: { ...session.workout, rows: session.workout.rows.map(sets => sets.map(() => row(true))) } } }],
  ['summary', '最近训练', { summary }],
  ['conflict', '冲突待处理', { session, summary, conflict: { watchSid: 'watch', phoneSid: 'phone' } }],
  ['rest-warn', '倒计时最后 10 秒', { session: { ...rest, restUntil: now + 9000, hr: { last: 118, sampleAt: now - 90000 } } }],
  ['active-extreme', '长动作名与大处方数值', { session: extreme }],
  ['rest-extreme', '长下组名称与大处方数值', { session: { ...extreme, restUntil: now + 68000 } }],
  ['summary-extreme', '长计划名与大统计数值', { summary: { ...summary, workout: longName, totalMinutes: 9999, volume: 999999999, weightUnit: 'lb' } }],
]

function renderScene(markup, assets, card) {
  const source = new DOMParser().parseFromString(markup, 'application/xml')
  if (source.querySelector('parsererror')) throw new Error(source.documentElement.textContent)
  const evaluate = expression => Function('card', 'return (' + expression + ')')(card)
  const bind = value => value.replace(/{{([\s\S]*?)}}/g, (_, expression) => evaluate(expression) ?? '')
  function render(node) {
    const condition = node.getAttribute('if')
    if (condition && !evaluate(condition.slice(2, -2))) return null
    const tag = node.tagName
    const action = node.getAttribute('onclick')
    const el = document.createElement(tag === 'image' ? 'img' : tag === 'text' ? 'span' : action ? 'button' : 'div')
    el.dataset.type = tag
    el.className = bind(node.getAttribute('class') || '')
    if (node.hasAttribute('style')) el.style.cssText = bind(node.getAttribute('style'))
    if (tag === 'image') {
      el.src = assets[bind(node.getAttribute('src'))]
      el.alt = ''
    }
    if (action) el.dataset.route = card.route
    if (tag === 'text') el.textContent = bind(node.textContent)
    for (const child of node.children) {
      const rendered = render(child)
      if (rendered) el.append(rendered)
    }
    return el
  }
  document.body.append(render(source.documentElement))
}

const base = `
* { box-sizing: border-box; }
html, body { margin: 0; width: 100%; height: 100%; background: #000; }
body, button { font: 400 16px/1.2 "Segoe UI", "Microsoft YaHei", sans-serif; }
[data-type="div"] { display: flex; min-width: 0; }
[data-type="text"] {
  display: -webkit-box; -webkit-box-orient: vertical; align-content: center; min-width: 0;
  overflow: hidden; overflow-wrap: anywhere;
}
img { flex: none; }
button { appearance: none; border-style: solid; }
`
const json = value => JSON.stringify(value).replaceAll('<', '\\u003c')
mkdirSync(output, { recursive: true })
const viewport = ([id, title, fixture]) => {
  const card = projectCard(fixture, now)
  const runtime = '(' + renderScene.toString() + ')(' + [markup, assets, card].map(json).join(',') + ')'
  writeFileSync(join(output, id + '.html'), '<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>' + title +
    '</title><style>' + base + css + '</style><body><script>' + runtime + '</script></body></html>')
  return '<article><h2>' + title + '</h2><div class="sizes">' + [346, 168].map((height, idx) =>
    '<figure><figcaption>' + ['2x2', '2x1'][idx] + ' · 346 × ' + height + '</figcaption><iframe title="' + title +
    '" src="' + id + '.html" width="346" height="' + height + '"></iframe></figure>').join('') + '</div></article>'
}

writeFileSync(join(output, 'index.html'), '<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>openGym 训练卡片</title>' +
  '<style>body{margin:28px;background:#101114;color:#f5f5f7;font:16px "Segoe UI","Microsoft YaHei",sans-serif}' +
  'h1{font-size:24px}h2{font-size:18px;margin:0 0 10px}main{display:grid;gap:16px}' +
  'article{border-top:1px solid #26282e;padding-top:16px}.sizes{display:flex;flex-wrap:wrap;gap:12px}' +
  'figure{margin:0}figcaption{font-size:13px;color:#b2b2b9;margin-bottom:4px}iframe{display:block;border:0}</style>' +
  '<h1>openGym 训练卡片</h1><p>BlueOS 源码的浏览器审阅</p><main>' + fixtures.map(viewport).join('') + '</main></html>')
console.log('Generated ' + fixtures.length * 2 + ' widget scenes in ' + output)
