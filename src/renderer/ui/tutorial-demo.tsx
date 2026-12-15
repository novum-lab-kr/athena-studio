// 둘러보기 예시 작업 화면 — 처음 시작 안내(tutorial.tsx start)가 팩을 만들기 전에 보여 주는 가짜 작업 화면.
// 진짜 칸(팩 줄 · spaces · 탭 · pane · 모니터 · Explorer)과 같은 CSS 클래스로 모양만 그린다. studio.* 를 부르지 않아
// 데몬 · 파일 · 팩 목록을 건드리지 않는다 — 닫으면 그냥 사라지고 남는 것이 없다. 자리는 index.html #tutorial-demo(작업 창 위 · 탭 줄 아래)
// 짚는 칸은 tutorial.tsx 가 .tutorial-demo 안의 클래스로 찾는다(id 는 진짜 칸 것이라 쓰지 않는다)
import type { CSSProperties } from 'react'
import type { Say } from './bridge.ts'

// 예시 팩의 레포 · 에이전트 — 이름은 코드 · 브랜치라 번역하지 않는다
const WEB_COLOR = '#5b8def'
const API_COLOR = '#c9853d'
const PACK_COLOR = '#8a6fd1'
const ICON_ROOT = '../../node_modules/material-icon-theme/icons'

// phase — setup: 첫 설정(/setup) 예시 대화 · work: 일 맡기기 예시 대화
export type DemoPhase = 'setup' | 'work'

const colorStyle = (color: string): CSSProperties => ({ '--space-color': color }) as CSSProperties
const labelStyle = (color: string): CSSProperties => ({ '--label-color': color }) as CSSProperties

export function DemoScreen({ say, phase }: { say: Say; phase: DemoPhase }) {
  const pack = say('tutorial.demo.pack')
  return (
    <div className="tutorial-demo" aria-hidden="true">
      <nav className="pack-rail">
        <button type="button" tabIndex={-1} className="space-icon pack-icon" aria-current="true" style={colorStyle(PACK_COLOR)} title={pack}>
          {[...pack].slice(0, 2).join('')}
        </button>
        <button type="button" tabIndex={-1} className="space-icon add pack-add">＋</button>
      </nav>
      <aside className="spaces">
        <div className="side-title with-fold">
          <span>spaces</span>
        </div>
        <button type="button" tabIndex={-1} className="space space-repo" aria-current="true">
          <span className="space-repo-icon">
            <img className="pack-icon-image space-athena-logo" src="assets/logo/athena-white-180.png" alt="" draggable={false} />
          </span>
          <span className="space-text">
            <span className="space-label">athena</span>
          </span>
        </button>
        <div className="space-children">
          <button type="button" tabIndex={-1} className="space space-pane" aria-current="true">
            <span className="space-status working" />
            <span className="space-label">main</span>
            <span className="space-role">athena</span>
          </button>
        </div>
        <button type="button" tabIndex={-1} className="space space-repo">
          <span className="space-repo-icon space-repo-badge" style={colorStyle(WEB_COLOR)}>
            we
          </span>
          <span className="space-text">
            <span className="space-label">web</span>
          </span>
        </button>
        {phase === 'work' ? (
          <div className="space-children">
            <button type="button" tabIndex={-1} className="space space-pane">
              <span className="space-status working" />
              <span className="space-label">feat/login-link</span>
              <span className="space-role">web-fe</span>
            </button>
          </div>
        ) : null}
        <button type="button" tabIndex={-1} className="space space-repo space-idle">
          <span className="space-repo-icon space-repo-badge" style={colorStyle(API_COLOR)}>
            ap
          </span>
          <span className="space-text">
            <span className="space-label">api</span>
          </span>
          <span className="space-call">{say('spaces.call')}</span>
        </button>
      </aside>
      <div className="center">
        <nav className="studio-tabs">
          <button type="button" tabIndex={-1} className="studio-tab" aria-selected="true">
            <span>athena</span>
            <span className="close">✕</span>
          </button>
          <button type="button" tabIndex={-1} className="studio-tab add">＋</button>
        </nav>
        <div className="work-area">
          <div className="panes">
            <div className="pane focused tutorial-demo-athena">
              <div className="pane-head">
                <span className="pane-head-label">athena</span>
                <span className="pane-head-fill" />
              </div>
              <pre className="pane-body tutorial-demo-term">{say(phase === 'setup' ? 'tutorial.demo.setupTalk' : 'tutorial.demo.workTalk')}</pre>
            </div>
          </div>
        </div>
        <section className="dock monitor">
          <div className="monitor-head">
            <div className="monitor-sessions">
              <button type="button" tabIndex={-1} className="monitor-chip live" style={labelStyle(WEB_COLOR)}>
                <span className="name">web-fe</span>
                <span className="count">4 · {say('tutorial.demo.justNow')}</span>
              </button>
            </div>
          </div>
          <div className="monitor-feed">
            <MonitorRow time="10:02:11" icon="📖" text="src/pages/login.tsx" />
            <MonitorRow time="10:02:40" icon="✏️" text="src/pages/login.tsx" />
            <MonitorRow time="10:03:05" icon="⚙" text="npm test -- login" />
            <MonitorRow time="10:03:31" icon="💬" text={say('tutorial.demo.monitorSay')} kind="say" />
          </div>
        </section>
      </div>
      <aside className="side-panel">
        <div className="explorer-head">
          <span className="explorer-name">main</span>
        </div>
        <FileRow icon="folder-tasks" label="plans" folder />
        <FileRow icon="folder" label="issues" folder />
        <FileRow icon="folder-docs" label="docs" folder />
        <FileRow icon="markdown" label="AGENTS.md" />
        <FileRow icon="markdown" label="CLAUDE.md" />
      </aside>
    </div>
  )
}

function MonitorRow({ time, icon, text, kind = 'tool' }: { time: string; icon: string; text: string; kind?: 'tool' | 'say' }) {
  return (
    <div className={`monitor-row ${kind}`} style={labelStyle(WEB_COLOR)}>
      <span className="monitor-time">{time}</span>
      <span className="monitor-label">[web-fe]</span>
      <span className="monitor-icon">{icon}</span>
      <span className="monitor-text">{text}</span>
    </div>
  )
}

function FileRow({ icon, label, folder }: { icon: string; label: string; folder?: boolean }) {
  return (
    <button type="button" tabIndex={-1} className="tree-row" style={{ paddingLeft: '6px' }}>
      <span className={`twisty${folder ? '' : ' none'}`}>
        {folder ? (
          <svg viewBox="0 0 10 10" aria-hidden="true">
            <path d="M3.5 1.5L7 5L3.5 8.5" />
          </svg>
        ) : null}
      </span>
      <img className="file-icon" alt="" src={`${ICON_ROOT}/${icon}.svg`} />
      <span className="label">{label}</span>
      <span className="mark" />
    </button>
  )
}
