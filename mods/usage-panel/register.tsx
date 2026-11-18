import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register, SessionUsage } from 'claude-code'

import { findGitCalls } from '../../shared/git-command'
import { modelLabel } from '../../shared/model'
import type { AgentRow, AskedQuestion, CommitGroup, UsageSnapshot } from '../../types'

const PANE = 'usage-panel'
const TITLE = '사용량'
const REFRESH_MS = 15_000
const AGENT_REFRESH_MS = 2_000
// 커밋과 워크트리는 git 명령으로만 바뀐다. `.git/` 같은 경로는 뒤에 공백이 없어 걸리지 않는다.
const SHELL_TOOLS = ['Bash', 'PowerShell'] as const
// 카드마다 색을 하나씩 정해 테두리, 제목, 핵심 값에 같이 쓴다. 사용량 막대의 단계 색과 겹치지 않게 고른다.
const SERVER_COLOR = '#2dd4bf'
const USAGE_COLOR = '#a78bfa'
const AGENT_COLOR = '#fbbf24'
const COMMIT_COLOR = '#f472b6'
const QUESTION_COLOR = '#38bdf8'
// 달러 지폐의 녹색. 사용량 막대의 초록(#22c55e)보다 탁해서 구분된다.
const COST_COLOR = '#85bb65'
// 사용량 막대에서 아직 차지 않은 부분의 색.
const BAR_TRACK_COLOR = '#3f3f46'
const MIN_BAR_CELLS = 4

// 필드가 바뀌면 태그를 바꾼다: 이전 버전이 저장한 값은 reload 후에도 남는다.
const snapshot = atom({ plugin: 'hc-cc-plugins', key: 'snapshot' } as const, null, {
  shape: 'snapshot-1',
})

const devServer = atom({ plugin: 'hc-cc-plugins', key: 'devServer' } as const, '')

const gitBranch = atom({ plugin: 'hc-cc-plugins', key: 'gitBranch' } as const, '')
const utcOffsetMinutes = atom({ plugin: 'hc-cc-plugins', key: 'utcOffsetMinutes' } as const, null)

// null이면 항상 최신 페이지를 따라간다.
const questionPage = atom({ plugin: 'hc-cc-plugins', key: 'questionPage' } as const, null)
const effortLevel = atom({ plugin: 'hc-cc-plugins', key: 'effortLevel' } as const, '')
const modelName = atom({ plugin: 'hc-cc-plugins', key: 'modelName' } as const, '')
const agents = atom({ plugin: 'hc-cc-plugins', key: 'agents' } as const, [], { shape: 'agents-1' })
const commitGroups = atom({ plugin: 'hc-cc-plugins', key: 'commitGroups' } as const, [], { shape: 'commits-1' })
const questions = atom({ plugin: 'hc-cc-plugins', key: 'questions' } as const, [], { shape: 'questions-1' })

const USER_ORIGINS = new Set(['composer', 'bridge', 'sdk'])
const ACTIVE_STATUSES = new Set(['pending', 'running', 'waiting', 'idle'])
const SHOWN_FINISHED_AGENTS = 5
const AGENT_MARKS: Record<string, string> = {
  pending: '○',
  running: '●',
  waiting: '○',
  idle: '○',
  completed: '✓',
  failed: '✗',
  killed: '✗',
}
const MAX_COMMITS_PER_BRANCH = 10
const SHOWN_QUESTIONS = 10
const STORED_QUESTION_CHARS = 200

const LIMIT_LABELS: Record<string, string> = {
  five_hour: '5h',
  seven_day: '7d',
  spend_limit: '$',
}

type Figures = Pick<SessionUsage, 'context' | 'rateLimits' | 'cost'>

const save = async ($: EngineInterface, figures: Figures) => {
  const measuredAt = await $.clock.now()
  const next: UsageSnapshot = {
    contextTokens: figures.context.tokens,
    contextWindow: figures.context.window,
    contextPercent: figures.context.percent,
    rateLimits: figures.rateLimits.map(({ kind, percentUsed, resetsAt }) => ({ kind, percentUsed, resetsAt })),
    costUsd: figures.cost?.usd,
    measuredAt,
  }
  await update($, snapshot, () => next)
}

const DEV_PORT = '5173'

const describeDevServer = async ($: EngineInterface) => {
  const listener = await $.process.run(['lsof', '-nP', '-t', `-iTCP:${DEV_PORT}`, '-sTCP:LISTEN'])
  const pid = listener.stdout.trim().split('\n')[0]

  // 서버를 띄우지 않은 상태가 기본이므로 따로 알리지 않는다.
  if (!pid) return ''

  const ps = await $.process.run(['ps', '-o', 'command=', '-p', pid])
  const command = ps.stdout.trim()

  if (!/\bvite\b/.test(command)) return `${DEV_PORT} 다른 프로세스가 사용 중 (pid ${pid})`

  // proxy.config.ts의 기본 preset은 dev이므로 인자가 없으면 dev로 표시한다.
  const proxy = /--proxyType[= ](\S+)/.exec(command)?.[1] ?? 'dev'
  const rootDept = /--rootDept[= ](\S+)/.exec(command)?.[1]

  return `proxy ${proxy}${rootDept ? `:${rootDept}` : ''} (${DEV_PORT})`
}

// 저장소 밖이면 빈 문자열을 돌려주어 패널에 표시하지 않는다.
const describeBranch = async ($: EngineInterface) => {
  const current = await $.process.run(['git', 'branch', '--show-current'])
  if (current.exitCode !== 0) return ''

  const name = current.stdout.trim()
  if (name) return name

  const head = await $.process.run(['git', 'rev-parse', '--short', 'HEAD'])

  return head.exitCode === 0 ? `detached ${head.stdout.trim()}` : ''
}

// 상태는 쓸 때마다 패널을 다시 그리므로, 주기적으로 읽는 refresh 함수들은 값이 바뀌었을 때만 쓴다.
// 엔진이 어떤 상태를 읽고 쓰는지 소스에서 찾아내므로 read와 update에는 atom을 직접 넘긴다(atom을 받는 공용 함수로 뺄 수 없다).
const refreshDevServer = async ($: EngineInterface) => {
  const text = await describeDevServer($).catch(() => '확인할 수 없음')
  if ((await read($, devServer)) !== text) await update($, devServer, () => text)
  const branch = await describeBranch($).catch(() => '')
  if ((await read($, gitBranch)) !== branch) await update($, gitBranch, () => branch)
}

// mod 실행 환경의 Date 시간대를 보장할 수 없으므로 시스템 시간대를 직접 읽는다.
const refreshUtcOffset = async ($: EngineInterface) => {
  const date = await $.process.run(['date', '+%z']).catch(() => null)
  const match = /^([+-])(\d{2})(\d{2})$/.exec(date?.stdout.trim() ?? '')
  const offset = match ? (match[1] === '-' ? -1 : 1) * (Number(match[2]) * 60 + Number(match[3])) : null
  if ((await read($, utcOffsetMinutes)) !== offset) await update($, utcOffsetMinutes, () => offset)
}

const formatResetDate = (resetsAt: string | undefined, offset: number | null) => {
  const target = resetsAt === undefined ? Number.NaN : Date.parse(resetsAt)
  if (Number.isNaN(target)) return undefined

  const shifted = new Date(target + (offset ?? 0) * 60_000).toISOString()
  const text = `${shifted.slice(0, 10)}, ${shifted.slice(11, 16)}`

  return offset === null ? `${text} UTC` : text
}

const refreshAgents = async ($: EngineInterface) => {
  const list = await $.agent.list().catch(() => null)
  if (list === null) return

  const rows: AgentRow[] = list.map(({ id, type, description, status }) => ({ id, type, description, status }))
  if (JSON.stringify(await read($, agents)) !== JSON.stringify(rows)) await update($, agents, () => rows)
}

type WebRepo = { origin: string; path: string; host: string }

// 원격 주소(https, ssh://, git@host:path)를 웹 저장소 주소로 바꾼다. ssh 포트는 웹 포트와 다르므로 버린다.
const parseRemote = (remote: string): WebRepo | undefined => {
  const text = remote.trim()
  const web = /^(https?):\/\/(?:[^@/]+@)?([^/]+)\/(.+?)(?:\.git)?\/*$/.exec(text)
  const ssh = /^(?:ssh|git\+ssh):\/\/(?:[^@/]+@)?([^/:]+)(?::\d+)?\/(.+?)(?:\.git)?\/*$/.exec(text)
  const scp = /^(?:[^@/:]+@)?([^/:]+):(?!\/)(.+?)(?:\.git)?\/*$/.exec(text)
  const [scheme, host, path] = web ? [web[1], web[2], web[3]] : ssh ? ['https', ssh[1], ssh[2]] : scp ? ['https', scp[1], scp[2]] : []
  if (!scheme || !host || !path) return undefined

  // Azure DevOps의 ssh 주소(ssh.dev.azure.com:v3/org/project/repo)는 웹 주소와 모양이 다르다.
  const azure = /^v3\/([^/]+)\/([^/]+)\/([^/]+)$/.exec(path)
  if (azure && host === 'ssh.dev.azure.com') {
    return { origin: 'https://dev.azure.com', path: `${azure[1]}/${azure[2]}/_git/${azure[3]}`, host: 'dev.azure.com' }
  }
  if (azure && host === 'vs-ssh.visualstudio.com') {
    return { origin: `https://${azure[1]}.visualstudio.com`, path: `${azure[2]}/_git/${azure[3]}`, host: 'visualstudio.com' }
  }

  return { origin: `${scheme}://${host}`, path, host: host.toLowerCase() }
}

// 호스트로 서비스를 가린다. 모르는 호스트는 GitHub, Gitea, Forgejo 등이 쓰는 /commit/<sha>로 만든다.
export const commitUrl = (remote: string, sha: string) => {
  const repo = parseRemote(remote)
  if (!repo) return undefined

  const base = `${repo.origin}/${repo.path}`
  if (/(^|\.)gitlab\b/.test(repo.host)) return `${base}/-/commit/${sha}`
  if (repo.host === 'bitbucket.org') return `${base}/commits/${sha}`

  return `${base}/commit/${sha}`
}

// 브랜치가 따라가는 원격을 먼저 쓰고, 없으면 origin, 그것도 없으면 첫 원격을 쓴다.
const remoteUrlOf = async ($: EngineInterface, path: string, branch: string) => {
  const git = (...args: string[]) => $.process.run(['git', '-C', path, ...args])
  const tracked = (await git('config', `branch.${branch}.remote`)).stdout.trim()
  const names = (await git('remote')).stdout.split('\n').map(name => name.trim()).filter(Boolean)
  const name = [tracked, 'origin', names[0]].find(one => one && names.includes(one))
  if (!name) return undefined

  const url = await git('remote', 'get-url', name)

  return url.exitCode === 0 ? url.stdout.trim() : undefined
}

// 새 커밋에 쓰일 작성자의 이메일(git var GIT_AUTHOR_IDENT의 <…>). 이름은 다른 사람과 겹칠 수 있어 쓰지 않는다.
const authorEmail = async ($: EngineInterface) => {
  const ident = await $.process.run(['git', 'var', 'GIT_AUTHOR_IDENT'])

  return ident.exitCode === 0 ? (/<([^<>]*)>/.exec(ident.stdout)?.[1]?.trim() ?? '') : ''
}

// 이번 세션 동안 각 워크트리에 내 이메일로 남긴 커밋만 모은다.
const collectCommitGroups = async ($: EngineInterface) => {
  const list = await $.process.run(['git', 'worktree', 'list', '--porcelain'])
  if (list.exitCode !== 0) return []

  // 작성자를 알 수 없으면 git이 커밋을 만들지 못하므로 내 커밋도 없다.
  const email = await authorEmail($)
  if (!email) return []

  const { startedAt } = await $.session.usage()
  const since = `--since=@${Math.floor(startedAt / 1000)}`
  const groups: CommitGroup[] = []

  for (const block of list.stdout.split('\n\n')) {
    const path = /^worktree (.+)$/m.exec(block)?.[1]
    const branch = /^branch refs\/heads\/(.+)$/m.exec(block)?.[1]
    if (!path || !branch) continue

    const log = await $.process.run([
      'git',
      '-C',
      path,
      'log',
      since,
      // --author는 정규식 부분 일치라 <이메일>을 고정 문자열로 찾아야 이메일이 정확히 같은 커밋만 남는다.
      `--author=<${email}>`,
      '--fixed-strings',
      '--regexp-ignore-case',
      '--format=%h%x09%H%x09%s',
      '-n',
      String(MAX_COMMITS_PER_BRANCH),
    ])
    if (log.exitCode !== 0) continue

    const lines = log.stdout.split('\n').filter(Boolean)
    const remote = lines.length > 0 ? await remoteUrlOf($, path, branch).catch(() => undefined) : undefined
    const commits = lines.map(line => {
      const [hash = '', sha = '', ...subject] = line.split('\t')
      const url = remote === undefined ? undefined : commitUrl(remote, sha)

      return { hash, subject: subject.join('\t'), ...(url === undefined ? {} : { url }) }
    })
    if (commits.length > 0) groups.push({ branch, commits })
  }

  return groups
}

// 커밋 목록 한 번에 git을 워크트리 수 + 2번 이상 띄운다. 갱신은 한 번에 하나만 돌고, 도는 동안 들어온 요청은 끝난 뒤 한 번으로 합친다.
let commitRefresh: Promise<void> | undefined
let isCommitRefreshQueued = false

const refreshCommits = ($: EngineInterface): Promise<void> => {
  if (commitRefresh !== undefined) {
    isCommitRefreshQueued = true
    return commitRefresh
  }

  commitRefresh = (async () => {
    do {
      isCommitRefreshQueued = false
      const groups = await collectCommitGroups($).catch(() => null)
      if (groups !== null && JSON.stringify(await read($, commitGroups)) !== JSON.stringify(groups)) {
        await update($, commitGroups, () => groups)
      }
    } while (isCommitRefreshQueued)
  })().finally(() => {
    commitRefresh = undefined
  })

  return commitRefresh
}

const rememberQuestion = async ($: EngineInterface, question: AskedQuestion) => {
  await update($, questions, list =>
    list.some(one => one.id === question.id)
      ? list
      : [...list, { ...question, text: question.text.slice(0, STORED_QUESTION_CHARS) }],
  )
}

const isWide = (char: string) => (char.codePointAt(0) ?? 0) >= 0x1100

const columnsOf = (text: string) => [...text].reduce((sum, char) => sum + (isWide(char) ? 2 : 1), 0)

// 한글은 두 칸을 차지하므로 글자 수가 아니라 칸 수로 자른다. 넘칠 때만 끝에 …(한 칸)를 붙인다.
const clip = (text: string, columns: number) => {
  const line = text.replace(/\s+/g, ' ').trim()
  if (columnsOf(line) <= columns) return line

  let used = 0
  let result = ''
  for (const char of line) {
    used += isWide(char) ? 2 : 1
    if (used > columns - 1) break
    result += char
  }

  return `${result}…`
}

const formatTokens = (tokens: number) => {
  if (tokens >= 1_000_000) return `${(tokens / 1_000_000).toFixed(2)}M`
  if (tokens >= 1_000) return `${(tokens / 1_000).toFixed(1)}K`

  return String(tokens)
}

// ▰▱는 글꼴마다 폭이 달라 칸을 넘쳐 깨진다. 굵은 가로선(━)은 터미널이 칸에 맞춰 그리므로 줄 가운데에 얇은 막대로 이어진다.
const BAR_CELL = '━'
const barCells = (percent: number, cells: number) => {
  const filled = Math.round((Math.min(100, Math.max(0, percent)) / 100) * cells)

  return { filled: BAR_CELL.repeat(filled), empty: BAR_CELL.repeat(cells - filled) }
}

// 첫 모델 요청 전에는 turn.step이 없으므로, 엔진이 셸에 넘기는 현재 effort를 먼저 읽고 없으면 설정값을 쓴다.
const refreshEffort = async ($: EngineInterface) => {
  const fromEnv = await $.env.get('CLAUDE_EFFORT').catch(() => undefined)
  const fromSettings = fromEnv ? undefined : await $.settings.read({ key: 'effortLevel' }).catch(() => undefined)
  const effort = fromEnv || (typeof fromSettings === 'string' ? fromSettings : '')
  if (effort && (await read($, effortLevel)) !== effort) await update($, effortLevel, () => effort)
}

// claude-opus-5-5[1m] → Opus 5.5. 모르는 형식이면 id를 그대로 쓴다.
const refreshModel = async ($: EngineInterface) => {
  const model = await $.session.model().catch(() => '')
  const name = modelLabel(model) ?? model
  if ((await read($, modelName)) !== name) await update($, modelName, () => name)
}

// 25%, 50%, 75%, 90%에 도달할 때마다 파랑 → 초록 → 노랑 → 주황 → 빨강으로 바뀐다.
const levelColor = (percent: number) => {
  if (percent >= 90) return '#ef4444'
  if (percent >= 75) return '#f97316'
  if (percent >= 50) return '#eab308'
  if (percent >= 25) return '#22c55e'

  return '#3b82f6'
}

// 사용량 막대와 같은 색을 낮은 단계부터 파랑 → 초록 → 노랑 → 주황 → 빨강 순으로 쓴다.
const EFFORT_COLORS: Record<string, string> = {
  low: '#3b82f6',
  medium: '#22c55e',
  high: '#eab308',
  xhigh: '#f97316',
  max: '#ef4444',
}

// lsof, ps, date, git을 띄우는 갱신과 subagent 목록을 기다리지 않고 함께 돌린다. 실패한 것은 다음 주기에 다시 읽는다.
const refreshInBackground = ($: EngineInterface) =>
  Promise.allSettled([refreshDevServer($), refreshUtcOffset($), refreshCommits($), refreshAgents($)])

// 마지막으로 기록한 메인 루프의 effort. 모델 요청마다 불리므로 값이 같으면 상태를 읽지도 쓰지도 않는다.
let recordedEffort: string | undefined

// effort를 직접 읽는 API가 없어 메인 루프의 모델 요청에서 읽는다. 세션의 설정값이 요청마다 실린다.
// turn.step은 플러그인마다 한 번만 걸 수 있어 hooks/register.ts에서 부른다.
export async function recordEffort($: EngineInterface, e: { agentId?: string; effort?: unknown }) {
  if (e.agentId !== undefined || e.effort === undefined) return

  const effort = String(e.effort)
  if (effort === recordedEffort) return

  await update($, effortLevel, () => effort)
  recordedEffort = effort
}

// 패널은 Claude Code의 전체 화면 렌더러에서만 채팅 오른쪽에 붙는다. 맥은 대개 기본으로 켜져 있지만 Windows는 꺼진 채 시작하는 경우가 많다.
const FULLSCREEN_HINT =
  '사용량 패널을 채팅 오른쪽에 붙이려면 /tui fullscreen을 실행하세요. Claude Code가 전체 화면 모드로 다시 시작하고 세션을 이어갑니다.'
const FULLSCREEN_HINT_KEY = 'fullscreenHintShown'
const FULLSCREEN_HINT_MS = 15_000

// 사용자가 일반 화면을 직접 고른 경우에는 안내하지 않는다.
const prefersClassicScreen = async ($: EngineInterface) => {
  const tui = await $.settings.read({ key: 'tui' }).catch(() => undefined)
  const noFlicker = (await $.env.get('CLAUDE_CODE_NO_FLICKER').catch(() => undefined))?.toLowerCase()
  const noAltScreen = (await $.env.get('CLAUDE_CODE_DISABLE_ALTERNATE_SCREEN').catch(() => undefined))?.toLowerCase()

  return (
    tui === 'default' ||
    ['0', 'false', 'no', 'off'].includes(noFlicker ?? '') ||
    ['1', 'true', 'yes', 'on'].includes(noAltScreen ?? '')
  )
}

// 토스트는 처음 한 번만 띄운다. 본 기록은 세션이 끝나도 남긴다.
const offerFullscreenOnce = async ($: EngineInterface) => {
  if ((await $.store.get(FULLSCREEN_HINT_KEY)) === true) return
  if (await prefersClassicScreen($)) return

  await $.store.set(FULLSCREEN_HINT_KEY, true)
  $.ui.toast(FULLSCREEN_HINT, { timeoutMs: FULLSCREEN_HINT_MS })
}

export const register: Register = on => {
  let isTicking = false
  let isFullscreenChecked = false

  on('session.start', async ($, e, next) => {
    const started = await next(e)
    await $.command.register({ name: 'usage-panel', description: '사용량 패널을 채팅 옆에 엽니다' })
    // 엔진은 첫 프롬프트 전에 첫 session.start를 기다리므로, 프로세스를 띄우지 않는 값만 읽고 패널을 연다.
    // effort는 첫 모델 요청이 기록한 값을 덮어쓰지 않도록 여기서 끝까지 읽는다.
    await save($, await $.session.usage())
    await refreshModel($)
    await refreshEffort($)
    $.ui.open({ id: PANE, title: TITLE }).catch(() => undefined)
    void refreshInBackground($)

    // 초기화까지 남은 시간은 응답이 없어도 줄어들므로 주기적으로 다시 읽는다.
    // 커밋은 주기에서 뺀다: Windows에서 프로세스 생성이 멈추면 세션 전체가 멈추므로 git 실행을 최소로 줄인다.
    // 세션이 끝나면 상태 쓰기가 거부될 수 있으므로 실패는 버리고 다음 주기에 다시 읽는다.
    if (!isTicking) {
      isTicking = true
      $.clock.every(AGENT_REFRESH_MS, () => {
        refreshAgents($).catch(() => undefined)
      })
      $.clock.every(REFRESH_MS, () => {
        void Promise.allSettled([
          $.session.usage().then(usage => save($, usage)),
          refreshDevServer($),
          refreshModel($),
        ])
      })
    }

    return started
  })

  on('command.run', { command: 'usage-panel' }, async ($, e) => {
    await save($, await $.session.usage())
    await refreshModel($)
    void refreshInBackground($)
    const opened = await $.ui.open({ id: PANE, title: TITLE })
    const text = opened.isPlaced ? '사용량 패널을 열었습니다.' : `사용량 패널이 대기 중입니다: ${opened.reason}`
    const needsHint = e.presentation.isFullscreen === false && !(await prefersClassicScreen($))

    return { text: needsHint ? `${text}\n${FULLSCREEN_HINT}` : text }
  })

  // 커밋 목록은 git을 실행한 셸 명령 뒤에만 다시 읽는다. 세션 밖 터미널에서 만든 커밋은 다음 git 명령이나 /usage-panel에서 반영된다.
  for (const tool of SHELL_TOOLS) {
    on('tool.call', { tool }, async ($, e, next) => {
      const ran = await next(e)
      // 세션이 먼저 끝나면 갱신이 거부될 수 있다. 다음 git 명령에서 다시 읽으므로 무시한다.
      if (findGitCalls(e.command).length > 0) refreshCommits($).catch(() => undefined)

      return ran
    })
  }

  // /clear 후에는 대화가 사라져 이동할 위치가 없으므로 질문 로그도 비운다.
  on('session.end', async ($, e, next) => {
    if (e.reason === 'clear') {
      await update($, questions, () => [])
      await update($, questionPage, () => null)
    }

    return next(e)
  })

  // ui.render 안에서는 상태를 쓸 수 없으므로 대화 행이 저장될 때 기록한다. uuid는 화면 행의 메시지 id와 같다.
  on('session.append', { door: 'prompt' }, async ($, e, next) => {
    const text = e.message.content
      .flatMap(block => (block.type === 'text' ? [block.text] : []))
      .join(' ')
      .trim()
    if (!e.agentId && !e.message.isMeta && text && !text.startsWith('/') && USER_ORIGINS.has(e.origin.kind)) {
      await rememberQuestion($, { id: e.uuid, text })
    }

    return next(e)
  }).catch(($, e, next) => next(e))

  on('session.measure', async ($, e, next) => {
    await save($, e)

    return next(e)
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const { Box, Button, Link, Text } = $.ui.resolve(e)

    // 세션 시작 시점에는 화면 모드를 알 수 없어 처음 그릴 때 확인한다. 모바일 앱도 false라고 알리므로 터미널만 본다.
    if (!isFullscreenChecked && e.surface === 'terminal' && e.viewport?.isFullscreen === false) {
      isFullscreenChecked = true
      offerFullscreenOnce($).catch(() => undefined)
    }

    const data = await read($, snapshot)
    const server = await read($, devServer)
    const branch = await read($, gitBranch)
    const offset = await read($, utcOffsetMinutes)
    const model = await read($, modelName)
    const effort = await read($, effortLevel)
    const groups = await read($, commitGroups)
    const viewedAgentId = e.props.view.agentId
    const agentRows = await read($, agents)
    const activeAgents = agentRows.filter(agent => ACTIVE_STATUSES.has(agent.status))
    const finishedAgents = agentRows.filter(agent => !ACTIVE_STATUSES.has(agent.status)).slice(-SHOWN_FINISHED_AGENTS)
    const asked = await read($, questions)
    // 페이지는 1~5번, 6~10번처럼 고정되므로 새 질문이 들어와도 보고 있는 목록이 밀리지 않는다.
    const lastPage = Math.max(1, Math.ceil(asked.length / SHOWN_QUESTIONS))
    const page = Math.min((await read($, questionPage)) ?? lastPage, lastPage)
    const firstNumber = (page - 1) * SHOWN_QUESTIONS + 1
    const lastNumber = Math.min(page * SHOWN_QUESTIONS, asked.length)
    const shownQuestions = asked
      .slice(firstNumber - 1, lastNumber)
      .map((question, index) => ({ ...question, number: firstNumber + index }))
      .reverse()
    const shownRange = firstNumber === lastNumber ? `(${lastNumber})` : `(${firstNumber}~${lastNumber})`

    // 카드의 테두리와 안쪽 여백이 좌우 2칸씩 차지한다.
    const width = Math.max(8, e.props.bodyColumns - 6)

    if (data === null) return <Text dimColor>사용량을 읽는 중입니다.</Text>

    const contextPercent = data.contextPercent
    // 'a / b'는 b를 전체로 읽기 쉬우므로 남은 양에는 '남음'을 붙인다.
    const contextDetail =
      data.contextTokens === undefined
        ? '다음 응답 후 표시'
        : `${formatTokens(data.contextTokens)} · ${formatTokens(Math.max(0, data.contextWindow - data.contextTokens))} 남음`
    const resetDetail = (resetsAt: string | undefined) =>
      resetsAt === undefined ? '' : `↻ ${formatResetDate(resetsAt, offset) ?? '-'}`
    // 이름 3칸, 비율 6칸, 사이 간격 3칸과 가장 긴 오른쪽 글자를 뺀 나머지를 모두 막대로 쓴다. 줄마다 같은 길이라 막대 끝이 맞는다.
    const detailWidth = Math.max(
      columnsOf(contextDetail),
      ...data.rateLimits.map(limit => columnsOf(resetDetail(limit.resetsAt))),
    )
    const barWidth = Math.max(MIN_BAR_CELLS, width - 12 - detailWidth)

    return (
      <Box flexDirection="column">
        {(server !== '' || branch !== '') && (
          <Box flexDirection="column" borderStyle="round" borderColor={SERVER_COLOR} paddingX={1}>
            {server !== '' && <Text color={SERVER_COLOR}>{server}</Text>}
            {branch !== '' && (
              <Text>
                <Text dimColor>현재 브랜치:</Text> <Text color={SERVER_COLOR}>{branch}</Text>
              </Text>
            )}
          </Box>
        )}
        <Box flexDirection="column" borderStyle="round" borderColor={USAGE_COLOR} paddingX={1}>
          {model !== '' && (
            <Box flexDirection="row" gap={1}>
              <Text bold color={USAGE_COLOR}>
                {model}
              </Text>
              {effort !== '' &&
                (EFFORT_COLORS[effort] ? <Text color={EFFORT_COLORS[effort]}>{effort}</Text> : <Text dimColor>{effort}</Text>)}
            </Box>
          )}
          <Box flexDirection="row" gap={1}>
            <Box width={3}>
              <Text dimColor>ctx</Text>
            </Box>
            <Box flexDirection="row">
              <Text color={levelColor(contextPercent ?? 0)}>{barCells(contextPercent ?? 0, barWidth).filled}</Text>
              <Text color={BAR_TRACK_COLOR}>{barCells(contextPercent ?? 0, barWidth).empty}</Text>
            </Box>
            <Box width={6}>
              <Text color={contextPercent === undefined ? undefined : levelColor(contextPercent)}>
                {contextPercent === undefined ? '-' : `${contextPercent}%`}
              </Text>
            </Box>
            <Text dimColor>{contextDetail}</Text>
          </Box>
          {data.rateLimits.map(limit => (
            <Box flexDirection="row" gap={1}>
              <Box width={3}>
                <Text dimColor>{LIMIT_LABELS[limit.kind] ?? limit.kind}</Text>
              </Box>
              <Box flexDirection="row">
                <Text color={levelColor(limit.percentUsed)}>{barCells(limit.percentUsed, barWidth).filled}</Text>
                <Text color={BAR_TRACK_COLOR}>{barCells(limit.percentUsed, barWidth).empty}</Text>
              </Box>
              <Box width={6}>
                <Text color={levelColor(limit.percentUsed)}>{`${limit.percentUsed}%`}</Text>
              </Box>
              {limit.resetsAt !== undefined && <Text dimColor>{resetDetail(limit.resetsAt)}</Text>}
            </Box>
          ))}
          {data.rateLimits.length === 0 && (
            <Text dimColor>한도 정보가 아직 없습니다. 구독 계정에서 응답을 받으면 표시됩니다.</Text>
          )}
          {data.costUsd !== undefined && (
            <Text bold color={COST_COLOR}>{`$${data.costUsd.toFixed(2)}`}</Text>
          )}
        </Box>
        <Box flexDirection="column" borderStyle="round" borderColor={AGENT_COLOR} paddingX={1}>
          <Text bold color={AGENT_COLOR}>{`Subagent (실행 중 ${activeAgents.length})`}</Text>
          {agentRows.length === 0 && <Text dimColor>실행한 subagent가 없습니다.</Text>}
          {[...activeAgents, ...finishedAgents].map(agent => {
            const isViewed = agent.id === viewedAgentId
            const isActive = ACTIVE_STATUSES.has(agent.status)
            const label = clip(`${AGENT_MARKS[agent.status] ?? '○'} ${agent.type} · ${agent.description}`, width)

            return (
              <Button
                key={agent.id}
                plain
                onPress={() => {
                  void $.ui
                    .view({ agentId: agent.id })
                    .then(moved => moved.deny === undefined)
                    .catch(() => false)
                    .then(isMoved => {
                      if (!isMoved) $.ui.toast('이 subagent의 화면을 열 수 없습니다.')
                    })
                }}
              >
                <Text bold={isViewed} color={isViewed || isActive ? AGENT_COLOR : undefined} dimColor={!isViewed && !isActive}>
                  {label}
                </Text>
              </Button>
            )
          })}
          {viewedAgentId !== undefined && (
            <Button
              key="agent-main"
              plain
              onPress={() => {
                void $.ui.view({}).catch(() => {
                  $.ui.toast('메인 화면으로 돌아갈 수 없습니다.')
                })
              }}
            >
              <Text color={AGENT_COLOR}>◀◀◀ 메인으로 돌아가기</Text>
            </Button>
          )}
        </Box>
        <Box flexDirection="column" gap={1} borderStyle="round" borderColor={COMMIT_COLOR} paddingX={1}>
          <Text bold color={COMMIT_COLOR}>
            커밋 로그
          </Text>
          {groups.length === 0 && <Text dimColor>이번 세션의 커밋이 없습니다.</Text>}
          {groups.map(group => (
            <Box flexDirection="column">
              <Text bold>{clip(group.branch, width)}</Text>
              {group.commits.map(commit => (
                <Text>
                  {commit.url === undefined ? (
                    <Text color={COMMIT_COLOR}>{commit.hash}</Text>
                  ) : (
                    <Link href={commit.url}>
                      <Text color={COMMIT_COLOR} underline>
                        {commit.hash}
                      </Text>
                    </Link>
                  )}{' '}
                  <Text dimColor>{clip(commit.subject, width - commit.hash.length - 1)}</Text>
                </Text>
              ))}
            </Box>
          ))}
        </Box>
        <Box flexDirection="column" borderStyle="round" borderColor={QUESTION_COLOR} paddingX={1}>
          <Text bold color={QUESTION_COLOR}>
            {asked.length === 0 ? '질문 로그 · 총 0개' : `질문 로그 · 총 ${asked.length}개 ${shownRange}`}
          </Text>
          {asked.length === 0 && <Text dimColor>아직 질문이 없습니다.</Text>}
          {shownQuestions.map(question => {
            const prefix = `${question.number}.`

            return (
              <Button
                key={question.id}
                plain
                onPress={() => {
                  void $.ui
                    .scroll({ to: { requestId: question.id }, block: 'start' })
                    .then(moved => moved.deny === undefined)
                    .catch(() => false)
                    .then(isMoved => {
                      if (!isMoved) $.ui.toast('이 질문의 위치로 이동할 수 없습니다.')
                    })
                }}
              >
                <Text color={QUESTION_COLOR}>{prefix}</Text> <Text>{clip(question.text, width - prefix.length - 1)}</Text>
              </Button>
            )
          })}
          {lastPage > 1 && (
            <Box flexDirection="row" gap={1}>
              {page > 1 ? (
                <Button
                  key="questions-older"
                  plain
                  onPress={() => {
                    void update($, questionPage, () => page - 1)
                  }}
                >
                  <Text color={QUESTION_COLOR}>◀◀◀</Text>
                </Button>
              ) : (
                <Text dimColor>◀◀◀</Text>
              )}
              <Text color={QUESTION_COLOR}>{`${page} / ${lastPage}`}</Text>
              {page < lastPage ? (
                <Button
                  key="questions-newer"
                  plain
                  onPress={() => {
                    void update($, questionPage, () => (page + 1 === lastPage ? null : page + 1))
                  }}
                >
                  <Text color={QUESTION_COLOR}>▶▶▶</Text>
                </Button>
              ) : (
                <Text dimColor>▶▶▶</Text>
              )}
            </Box>
          )}
        </Box>
      </Box>
    )
  })
}
