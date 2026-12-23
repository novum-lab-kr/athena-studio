// serve-sim 서버 수명 — 앱(main 프로세스)에 하나. 창 여럿이 같은 기기(UDID)를 열면 서버 하나를 같이 쓰고,
// 앱이 켠 서버는 쓰는 창이 모두 놓은 뒤에만 끈다(창마다 따로 두면 A 를 닫을 때 B 화면이 끊긴다).
// - 창은 serve 를 부르기 전에 사용자로 예약한다(use) — 응답을 기다리는 사이 다른 창이 놓아도 서버를 끄지 않는다
// - 기기마다 serve · unserve 를 차례로 돌린다 — 한 창이 끄는 중에 다른 창이 켜면 뒤늦은 끄기가 켠 서버를 끄지 않는다
// 실제 sim.mjs 호출은 창 쪽(src/main/simulator.mts)이 넘긴다(창마다 본체가 다르다)

import fs from 'node:fs'
import path from 'node:path'
import { serveStateFile, serveTemps, simUsesFolder } from '../../athena/scripts/lib/sim-temp.mjs'

export type ServeReply = { ok: boolean; url?: unknown }

export type SimServers = {
  // 이 창(owner)이 그 기기 서버를 쓴다(serve 전에 부른다)
  use(owner: object, udid: string): void
  // 이 창이 놓는다 — 아무 창도 안 쓰고 앱이 켠 서버면 차례에 맞춰 unserve 를 부른다(다른 쪽 — 에이전트 · 밖에서 켠 서버는 그대로)
  release(owner: object, udid: string, unserve: () => Promise<unknown>): void
  // serve 를 차례에 맞춰 부른다 — 부르기 전에 서버가 없었고 url 을 받았으면 앱이 켠 서버로 적는다
  serve<T extends ServeReply>(udid: string, run: () => Promise<T>): Promise<T>
  // 시험용 — 그 기기를 쓰는 창 수
  userCount(udid: string): number
}

// 이 앱이 그 기기를 보는 중이라는 표시 — 에이전트의 sim.mjs shutdown 이 읽고 끄지 않는다(앱이 죽으면 pid 가 없어 무시된다).
// 자리는 코어와 같은 파일(sim-temp.mjs)이 정하고, 이름은 athena/scripts/lib/sim-owner.mjs 의 사용 표시와 같아야 한다(test/sim.test.js 가 함께 본다)
export function markSimUse(udid: string, using: boolean): void {
  try {
    const folder = simUsesFolder(udid)
    const file = path.join(folder, `pid-${process.pid}`)
    if (!using) return fs.rmSync(file, { force: true })
    fs.mkdirSync(folder, { recursive: true, mode: 0o700 })
    fs.writeFileSync(file, '')
  } catch (error) {
    console.error(`[sim] 사용 표시를 바꾸지 못했다: ${error instanceof Error ? error.message : error}`)
  }
}

// 그 기기 서버의 상태 파일이 이미 있나 — 있으면 다른 쪽(에이전트 · 다른 창)이 켠 서버라 끄지 않는다. 자리를 못 알아내도 있는 것으로 본다(남의 서버를 끄지 않게)
export function hasServeState(udid: string): boolean {
  try {
    return serveTemps().some((temp) => fs.existsSync(serveStateFile(temp, udid)))
  } catch (error) {
    console.error(`[sim] 서버 상태 자리를 못 알아냈다: ${error instanceof Error ? error.message : error}`)
    return true
  }
}

// existed — 부르기 전에 그 기기 서버가 이미 있었나(serve-sim 상태 파일) · onUse — 쓰는 창이 생기거나(참) 모두 놓았다(거짓)
export function createSimServers(existed: (udid: string) => boolean, onUse: (udid: string, using: boolean) => void = () => {}): SimServers {
  const users = new Map<string, Set<object>>()
  const appServers = new Set<string>()
  const queue = new Map<string, Promise<unknown>>()

  function inQueue<T>(udid: string, task: () => Promise<T>): Promise<T> {
    const run = (queue.get(udid) || Promise.resolve()).then(task, task)
    const settled = run.catch(() => {})
    queue.set(udid, settled)
    void settled.then(() => {
      if (queue.get(udid) === settled) queue.delete(udid)
    })
    return run
  }

  return {
    use(owner, udid) {
      const set = users.get(udid) || new Set<object>()
      set.add(owner)
      users.set(udid, set)
      onUse(udid, true)
    },
    release(owner, udid, unserve) {
      const set = users.get(udid)
      set?.delete(owner)
      if (set && set.size > 0) return
      users.delete(udid)
      onUse(udid, false)
      if (!appServers.delete(udid)) return
      void inQueue(udid, async () => {
        // 차례를 기다리는 사이 다른 창이 다시 잡았으면 끄지 않는다 — 그 창이 이 서버를 쓴다
        if (users.get(udid)?.size) {
          appServers.add(udid)
          return
        }
        await unserve()
      })
    },
    serve(udid, run) {
      return inQueue(udid, async () => {
        const before = existed(udid)
        const reply = await run()
        if (reply.ok && typeof reply.url === 'string' && !before) appServers.add(udid)
        return reply
      })
    },
    userCount: (udid) => users.get(udid)?.size || 0,
  }
}
