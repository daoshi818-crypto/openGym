// A persisted token makes stale/orphan jobs inert, even when their ID was never returned.
export function createSnapshotSchedule({ schedule, read, write, changed = () => {}, later = setTimeout, cancelTimer = clearTimeout }) {
  let busy = false, sequence = 0
  const config = () => read() || { enabled: false, id: null, registering: false, token: '' }
  const report = notice => changed({ ...config(), busy, notice })
  const freshToken = () => Date.now() + '-' + (++sequence) + '-' + Math.random().toString(36).slice(2)
  async function disable() {
    if (busy) return false
    busy = true
    const old = config(), token = freshToken()
    if (!await write({ ...old, token, enabled: false, registering: false })) { busy = false; report('关闭设置保存失败，请重试'); return false }
    let ok = true
    if (old.id != null) { try { ok = schedule.cancel(old.id) === true } catch { ok = false } }
    if (ok) ok = await write({ enabled: false, id: null, registering: false, token })
    busy = false; report(ok ? '定时快照已关闭' : '已禁用；取消失败，可再次关闭重试')
    return ok
  }
  async function enable() {
    const old = config()
    if (busy || old.enabled) return false
    if (old.id != null) { report('请先关闭旧任务后重试'); return false }
    busy = true; const token = freshToken()
    if (!await write({ enabled: false, id: null, registering: true, token })) { busy = false; report('设置保存失败'); return false }
    let finished = false
    const timer = later(async () => {
      if (finished) return
      finished = true
      if (config().token === token) await write({ enabled: false, id: null, registering: false, token })
      busy = false; report('注册未确认，保持禁用；可重试')
    }, 10000)
    const fail = async (data, code) => {
      if (finished) return
      finished = true; cancelTimer(timer)
      if (config().token === token) await write({ enabled: false, id: null, registering: false, token })
      busy = false; report(code === -28 ? '系统提示已注册，保持禁用；稍后重试' : '系统拒绝注册，请重试')
    }
    try {
      schedule.scheduleJob({ type: 2, timeout: 3600000, interval: 3600000, triggerMethod: 'healthSnapshot', params: { version: 1, token },
        success: async data => {
          const id = data?.id
          if (!Number.isInteger(id)) { await fail('', 0); return }
          if (finished || config().token !== token) {
            // Do not overwrite a newer registration while cleaning up this stale callback.
            try { schedule.cancel(id) } catch {}
            return
          }
          finished = true; cancelTimer(timer)
          const ok = await write({ enabled: true, id, registering: false, token })
          if (!ok) { await write({ enabled: false, id, registering: false, token }); try { schedule.cancel(id) } catch {} }
          busy = false; report(ok ? '每小时快照已开启' : '保存失败，保持禁用；请关闭重试')
        }, fail,
      })
    } catch { await fail('', 0) }
    return true
  }
  return { enable, disable, status: () => ({ ...config(), busy }), refresh: () => report('') }
}
