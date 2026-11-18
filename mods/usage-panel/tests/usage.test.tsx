import { expect, mock, test } from 'claude-code/testing'
import type { TestBody } from 'claude-code/testing'
import { commitUrl } from '../register'

const NOW = Date.parse('2026-11-02T00:00:00Z')
const PANE = {
  plugin: 'hc-cc-plugins',
  component: 'Pane',
  requestId: 'usage-panel',
  props: {
    title: '사용량',
    isFocused: false,
    bodyColumns: 30,
    placement: 'dock',
    scroll: { offset: 0, bodyRows: 30 },
    view: {},
  },
} as const

// git var GIT_AUTHOR_IDENT의 출력
const IDENT = '이해창 <hc@example.com> 1794967186 +0900\n'

// session.start는 프로세스를 띄우는 갱신(개발 서버, 브랜치, 시간대, 커밋, subagent)을 기다리지 않는다.
// 그래서 session.start를 부르는 테스트는 mock.clock으로 타이머를 붙잡아 두고, settle()로 그 갱신을 끝까지 돌린 뒤 확인한다.

test('측정값을 받으면 컨텍스트, 5시간, 주간 사용량과 남은 시간을 표시한다', async ($, on) => {
  on('clock.now', () => ({ value: NOW }))
  on('session.measure', (_, e) => ({ changed: e.changed }))

  await $.session.measure({
    context: { tokens: 68_200, window: 200_000, percent: 34 },
    rateLimits: [
      { kind: 'five_hour', percentUsed: 23.5, resetsAt: '2026-11-02T02:14:00Z' },
      { kind: 'seven_day', percentUsed: 12, resetsAt: '2026-11-05T04:00:00Z' },
    ],
    cost: { usd: 1.234 },
    changed: ['context', 'rateLimits', 'cost'],
  })

  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })

  expect(await ui.find({ type: 'Text', text: '34%' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: '68.2K · 131.8K 남음' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: '5h' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: '23.5%' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: '↻ 2026-11-02, 02:14 UTC' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: '7d' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: '12%' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: '↻ 2026-11-05, 04:00 UTC' })).toBeDefined()
  await ui.unmount()
})

test('한도 정보가 없으면 0%로 표시하지 않고 안내한다', async ($, on) => {
  on('clock.now', () => ({ value: NOW }))
  on('session.measure', (_, e) => ({ changed: e.changed }))

  await $.session.measure({ context: { window: 200_000 }, rateLimits: [], changed: ['context'] })

  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })

  expect(await ui.find({ type: 'Text', text: /한도 정보가 아직 없습니다/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: '다음 응답 후 표시' })).toBeDefined()
  await ui.unmount()
})

const running = (ps: string, lsof = '95569\n') => (_: unknown, e: { argv: readonly string[] }) => ({
  value: {
    exitCode: 0,
    stdout: e.argv[0] === 'lsof' ? lsof : e.argv[0] === 'git' ? 'feature/1234-usage\n' : ps,
    stderr: '',
    isStdoutTruncated: false,
    isStderrTruncated: false,
  },
})

const CASES: [ps: string, lsof: string, expected: string][] = [
  ['node node_modules/.bin/vite --host 0.0.0.0', '95569\n', 'proxy dev (5173)'],
  ['node vite --proxyType=cloud --rootDept=fasoo', '95569\n', 'proxy cloud:fasoo (5173)'],
  ['python -m http.server', '95569\n', '5173 다른 프로세스가 사용 중 (pid 95569)'],
]

test('개발 서버가 없으면 서버 줄을 비우고 브랜치만 표시한다', async ($, on) => {
  const clock = mock.clock(on, { now: NOW })
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('command.register', () => ({ value: { command: 'usage-panel' } }))
  on('session.usage', () => ({ value: { startedAt: NOW, context: { window: 200_000 }, rateLimits: [] } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('process.run', running('', ''))

  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await clock.settle()

  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect(await ui.find({ type: 'Text', text: /5173/ })).toBeUndefined()
  expect(await ui.find({ type: 'Text', text: '현재 브랜치: feature/1234-usage' })).toBeDefined()
  await ui.unmount()
})

for (const [ps, lsof, expected] of CASES) {
  test(`개발 서버 상태를 패널에 표시한다: ${expected}`, async ($, on) => {
    const clock = mock.clock(on, { now: NOW })
    on('session.start', (_, e) => ({ cwd: e.cwd }))
    on('command.register', () => ({ value: { command: 'usage-panel' } }))
    on('session.usage', () => ({ value: { startedAt: NOW, context: { window: 200_000 }, rateLimits: [] } }))
    on('ui.open', () => ({ value: { isPlaced: true } }))
    on('process.run', running(ps, lsof))

    await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
    await clock.settle()

    const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
    expect(await ui.find({ type: 'Text', text: expected })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: '현재 브랜치: feature/1234-usage' })).toBeDefined()
    await ui.unmount()
  })
}

test('초기화 시각을 시스템 시간대로 표시한다', async ($, on) => {
  const clock = mock.clock(on, { now: NOW })
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('command.register', () => ({ value: { command: 'usage-panel' } }))
  on('session.usage', () => ({
    value: {
      startedAt: NOW,
      context: { window: 200_000 },
      rateLimits: [{ kind: 'five_hour', percentUsed: 10, resetsAt: '2026-12-09T14:22:00Z' }],
    },
  }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('process.run', (_, e) => ({
    value: {
      exitCode: 0,
      stdout: e.argv[0] === 'date' ? '+0900\n' : '',
      stderr: '',
      isStdoutTruncated: false,
      isStderrTruncated: false,
    },
  }))

  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await clock.settle()

  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect(await ui.find({ type: 'Text', text: /2026-12-09, 23:22$/ })).toBeDefined()
  await ui.unmount()
})

const LEVELS: [percent: number, color: string][] = [
  [24.9, '#3b82f6'],
  [25, '#22c55e'],
  [49.9, '#22c55e'],
  [50, '#eab308'],
  [74.9, '#eab308'],
  [75, '#f97316'],
  [89.9, '#f97316'],
  [90, '#ef4444'],
  [100, '#ef4444'],
]

for (const [percent, color] of LEVELS) {
  test(`${percent}%는 ${color}로 표시한다`, async ($, on) => {
    on('clock.now', () => ({ value: NOW }))
    on('session.measure', (_, e) => ({ changed: e.changed }))

    await $.session.measure({
      context: { window: 200_000 },
      rateLimits: [{ kind: 'seven_day', percentUsed: percent }],
      changed: ['rateLimits'],
    })

    const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
    const label = await ui.find({ type: 'Text', text: `${percent}%` })
    expect(label?.props.color).toBe(color)
    await ui.unmount()
  })
}

const BRANCHES: [name: string, branch: readonly [exitCode: number, stdout: string], expected: string | null][] = [
  ['detached HEAD면 커밋 해시를 표시한다', [0, ''], '현재 브랜치: detached abc1234'],
  ['저장소 밖이면 브랜치 줄을 표시하지 않는다', [128, ''], null],
]

for (const [name, [exitCode, stdout], expected] of BRANCHES) {
  test(name, async ($, on) => {
    const clock = mock.clock(on, { now: NOW })
    on('session.start', (_, e) => ({ cwd: e.cwd }))
    on('command.register', () => ({ value: { command: 'usage-panel' } }))
    on('session.usage', () => ({ value: { startedAt: NOW, context: { window: 200_000 }, rateLimits: [] } }))
    on('ui.open', () => ({ value: { isPlaced: true } }))
    on('process.run', (_, e) => {
      const isBranch = e.argv[1] === 'branch'

      return {
        value: {
          exitCode: isBranch ? exitCode : 0,
          stdout: isBranch ? stdout : e.argv[0] === 'git' ? 'abc1234\n' : '',
          stderr: '',
          isStdoutTruncated: false,
          isStderrTruncated: false,
        },
      }
    })

    await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
    await clock.settle()

    const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
    const row = await ui.find({ type: 'Text', text: /^현재 브랜치:/ })
    expect(row?.text).toBe(expected ?? undefined)
    await ui.unmount()
  })
}

const asked = (uuid: string, text: string, kind: 'composer' | 'task-notification' = 'composer') =>
  ({
    uuid,
    door: 'prompt',
    origin: { kind },
    message: { type: 'user', role: 'user', content: [{ type: 'text', text }] },
  }) as const

test('사용자 질문만 기록하고, 이동에 실패하면 안내한다', async ($, on) => {
  const toasts: string[] = []
  on('session.append', (_, e, next) => next(e))
  on('ui.toast', (_, e) => {
    toasts.push(e.text)

    return { value: undefined }
  })
  on('clock.now', () => ({ value: NOW }))
  on('session.measure', (_, e) => ({ changed: e.changed }))
  await $.session.measure({ context: { window: 200_000 }, rateLimits: [], changed: ['context'] })

  for (const row of [
    asked('m1', '첫 번째 질문'),
    asked('m1', '첫 번째 질문'),
    asked('m2', '두 번째 질문'),
    asked('n1', '알림', 'task-notification'),
    asked('c1', '/usage-panel'),
  ]) {
    await $.session.append(row as never)
  }

  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect(await ui.find({ type: 'Text', text: '질문 로그 · 총 2개 (1~2)' })).toBeDefined()
  expect(await ui.find({ key: 'm2' })).toBeDefined()
  expect(await ui.find({ key: 'n1' })).toBeUndefined()
  await ui.press({ key: 'm1' })
  // 테스트 환경에는 대화 화면이 없으므로 이동 호출이 실패해 안내가 표시된다.
  for (let tries = 0; tries < 20 && toasts.length === 0; tries += 1) await Promise.resolve()
  expect(toasts).toEqual(['이 질문의 위치로 이동할 수 없습니다.'])
  await ui.unmount()
})

test('/clear 하면 질문 로그를 비운다', async ($, on) => {
  on('clock.now', () => ({ value: NOW }))
  on('session.measure', (_, e) => ({ changed: e.changed }))
  on('session.end', (_, e) => ({ sessionId: e.sessionId }))
  on('session.append', (_, e, next) => next(e))
  await $.session.measure({ context: { window: 200_000 }, rateLimits: [], changed: ['context'] })
  await $.session.append(asked('m1', '질문') as never)

  await $.session.end({ reason: 'clear', sessionId: 's', resume: { id: 's' } as never })

  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect(await ui.find({ type: 'Text', text: '질문 로그 · 총 0개' })).toBeDefined()
  await ui.unmount()
})

test('세션의 커밋을 브랜치별로 표시하고, 커밋이 없는 워크트리는 숨긴다', async ($, on) => {
  const clock = mock.clock(on, { now: NOW })
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('command.register', () => ({ value: { command: 'usage-panel' } }))
  on('session.usage', () => ({ value: { startedAt: NOW, context: { window: 200_000 }, rateLimits: [] } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('process.run', (_, e) => {
    const argv = e.argv.join(' ')
    const stdout = argv.includes('worktree list')
      ? 'worktree /a\nHEAD 1\nbranch refs/heads/develop\n\nworktree /b\nHEAD 2\nbranch refs/heads/feature/x\n\nworktree /c\nHEAD 3\ndetached\n\n'
      : argv.includes('var GIT_AUTHOR_IDENT')
        ? IDENT
        : argv.includes('-C /b log')
          ? 'abc1234\tabc1234def5678\tfeat: 새 기능\n'
          : argv.includes('-C /b remote get-url origin')
            ? 'git@github.com:hc/sample.git\n'
            : argv.includes('-C /b remote')
              ? 'origin\n'
              : ''

    return { value: { exitCode: 0, stdout, stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }
  })

  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await clock.settle()

  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect(await ui.find({ type: 'Text', text: 'feature/x' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: 'abc1234 feat: 새 기능' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: 'develop' })).toBeUndefined()
  await ui.unmount()
})

test('원격이 없는 저장소의 커밋은 해시를 링크 없이 표시한다', async ($, on) => {
  const clock = mock.clock(on, { now: NOW })
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('command.register', () => ({ value: { command: 'usage-panel' } }))
  on('session.usage', () => ({ value: { startedAt: NOW, context: { window: 200_000 }, rateLimits: [] } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('process.run', (_, e) => {
    const argv = e.argv.join(' ')
    const stdout = argv.includes('worktree list')
      ? 'worktree /b\nHEAD 2\nbranch refs/heads/main\n\n'
      : argv.includes('var GIT_AUTHOR_IDENT')
        ? IDENT
        : argv.includes('-C /b log')
          ? 'abc1234\tabc1234def5678\tfix: 고침\n'
          : ''

    return { value: { exitCode: 0, stdout, stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }
  })

  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await clock.settle()

  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect(await ui.find({ type: 'Text', text: 'abc1234 fix: 고침' })).toBeDefined()
  expect(await ui.find({ type: 'Link' })).toBeUndefined()
  await ui.unmount()
})

test('브랜치가 따라가는 원격의 웹 커밋 페이지로 해시를 링크한다', async ($, on) => {
  const clock = mock.clock(on, { now: NOW })
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('command.register', () => ({ value: { command: 'usage-panel' } }))
  on('session.usage', () => ({ value: { startedAt: NOW, context: { window: 200_000 }, rateLimits: [] } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('process.run', (_, e) => {
    const argv = e.argv.join(' ')
    const stdout = argv.includes('worktree list')
      ? 'worktree /b\nHEAD 2\nbranch refs/heads/main\n\n'
      : argv.includes('var GIT_AUTHOR_IDENT')
        ? IDENT
        : argv.includes('-C /b log')
          ? 'abc1234\tabc1234def5678\tfix: 고침\n'
          : argv.includes('config branch.main.remote')
            ? 'upstream\n'
            : argv.includes('remote get-url upstream')
              ? 'https://gitlab.com/group/sub/repo.git\n'
              : argv.includes('remote get-url origin')
                ? 'git@github.com:hc/fork.git\n'
                : argv.endsWith('-C /b remote')
                  ? 'origin\nupstream\n'
                  : ''

    return { value: { exitCode: 0, stdout, stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }
  })

  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await clock.settle()

  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  const link = await ui.find({ type: 'Link', text: 'abc1234' })
  expect(link?.props.href).toBe('https://gitlab.com/group/sub/repo/-/commit/abc1234def5678')
  await ui.unmount()
})

const REMOTES: [remote: string, expected: string | undefined][] = [
  ['git@github.com:hc/repo.git', 'https://github.com/hc/repo/commit/SHA'],
  ['https://github.com/hc/repo', 'https://github.com/hc/repo/commit/SHA'],
  ['https://token@github.com/hc/repo.git', 'https://github.com/hc/repo/commit/SHA'],
  ['ssh://git@gitlab.example.com:2222/group/sub/repo.git', 'https://gitlab.example.com/group/sub/repo/-/commit/SHA'],
  ['http://gitlab.local:8080/group/repo.git', 'http://gitlab.local:8080/group/repo/-/commit/SHA'],
  ['git@bitbucket.org:team/repo.git', 'https://bitbucket.org/team/repo/commits/SHA'],
  ['git@ssh.dev.azure.com:v3/org/proj/repo', 'https://dev.azure.com/org/proj/_git/repo/commit/SHA'],
  ['https://org@dev.azure.com/org/proj/_git/repo', 'https://dev.azure.com/org/proj/_git/repo/commit/SHA'],
  ['git@codeberg.org:hc/repo.git', 'https://codeberg.org/hc/repo/commit/SHA'],
  ['/srv/git/repo.git', undefined],
  ['file:///srv/git/repo.git', undefined],
]

test('원격 주소 형식마다 웹 커밋 주소를 만든다', () => {
  for (const [remote, expected] of REMOTES) {
    expect(commitUrl(remote, 'SHA')).toBe(expected)
  }
})

test('실행 중인 subagent를 먼저 표시하고 끝난 항목은 뒤에 표시한다', async ($, on) => {
  const clock = mock.clock(on, { now: NOW })
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('command.register', () => ({ value: { command: 'usage-panel' } }))
  on('session.usage', () => ({ value: { startedAt: NOW, context: { window: 200_000 }, rateLimits: [] } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('process.run', () => ({
    value: { exitCode: 1, stdout: '', stderr: '', isStdoutTruncated: false, isStderrTruncated: false },
  }))
  on(
    'agent.list',
    () =>
      ({
        value: [
          { id: 'a1', type: 'Explore', description: '코드 탐색', status: 'completed' },
          { id: 'a2', type: 'general-purpose', description: '테스트 작성', status: 'running' },
          { id: 'a3', type: 'Plan', description: '설계 검토', status: 'failed' },
        ],
      }) as never,
  )

  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await clock.settle()

  const ui = await $.ui.mount({ ...PANE, props: { ...PANE.props, bodyColumns: 60 }, surface: 'terminal' })
  expect(await ui.find({ type: 'Text', text: 'Subagent (실행 중 1)' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: '● general-purpose · 테스트 작성' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: '✓ Explore · 코드 탐색' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: '✗ Plan · 설계 검토' })).toBeDefined()
  await ui.unmount()
})

test('모델 이름과 비용을 표시한다', async ($, on) => {
  const clock = mock.clock(on, { now: NOW })
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('command.register', () => ({ value: { command: 'usage-panel' } }))
  on('session.usage', () => ({
    value: { startedAt: NOW, context: { window: 1_000_000 }, rateLimits: [], cost: { usd: 187.24 } },
  }))
  on('session.model', () => ({ value: 'claude-opus-5-5[1m]' }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('process.run', () => ({
    value: { exitCode: 1, stdout: '', stderr: '', isStdoutTruncated: false, isStderrTruncated: false },
  }))

  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await clock.settle()

  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect(await ui.find({ type: 'Text', text: 'Opus 5.5' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: '$187.24' })).toBeDefined()
  await ui.unmount()
})

test('질문은 최신 10개만 표시하고 전체 개수를 함께 표시한다', async ($, on) => {
  on('clock.now', () => ({ value: NOW }))
  on('session.measure', (_, e) => ({ changed: e.changed }))
  on('session.append', (_, e, next) => next(e))
  await $.session.measure({ context: { window: 200_000 }, rateLimits: [], changed: ['context'] })

  for (let index = 1; index <= 120; index += 1) {
    await $.session.append(asked(`q${index}`, `질문 ${index}`) as never)
  }

  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect(await ui.find({ type: 'Text', text: '질문 로그 · 총 120개 (111~120)' })).toBeDefined()
  expect(await ui.find({ key: 'q120' })).toBeDefined()
  expect(await ui.find({ key: 'q111' })).toBeDefined()
  expect(await ui.find({ key: 'q110' })).toBeUndefined()
  await ui.unmount()
})

test('이전, 다음 버튼으로 질문 페이지를 이동한다', async ($, on) => {
  on('clock.now', () => ({ value: NOW }))
  on('session.measure', (_, e) => ({ changed: e.changed }))
  on('session.append', (_, e, next) => next(e))
  await $.session.measure({ context: { window: 200_000 }, rateLimits: [], changed: ['context'] })

  for (let index = 1; index <= 13; index += 1) {
    await $.session.append(asked(`q${index}`, `질문 ${index}`) as never)
  }

  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect(await ui.find({ type: 'Text', text: '질문 로그 · 총 13개 (11~13)' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: '2 / 2' })).toBeDefined()
  expect(await ui.find({ key: 'q13' })).toBeDefined()
  expect(await ui.find({ key: 'q11' })).toBeDefined()
  expect(await ui.find({ key: 'q10' })).toBeUndefined()
  expect(await ui.find({ key: 'questions-newer' })).toBeUndefined()

  await ui.press({ key: 'questions-older' })
  expect(await ui.find({ type: 'Text', text: '질문 로그 · 총 13개 (1~10)' })).toBeDefined()
  expect(await ui.find({ key: 'q10' })).toBeDefined()
  expect(await ui.find({ key: 'q1' })).toBeDefined()
  expect(await ui.find({ key: 'q11' })).toBeUndefined()
  expect(await ui.find({ key: 'questions-older' })).toBeUndefined()

  // 이전 페이지를 보는 중에 새 질문이 들어와도 목록이 밀리지 않는다.
  await $.session.append(asked('q14', '질문 14') as never)
  expect(await ui.find({ type: 'Text', text: '질문 로그 · 총 14개 (1~10)' })).toBeDefined()

  await ui.press({ key: 'questions-newer' })
  expect(await ui.find({ key: 'q14' })).toBeDefined()
  await ui.unmount()
})

test('질문이 10개 이하면 페이지 버튼을 표시하지 않는다', async ($, on) => {
  on('clock.now', () => ({ value: NOW }))
  on('session.measure', (_, e) => ({ changed: e.changed }))
  on('session.append', (_, e, next) => next(e))
  await $.session.measure({ context: { window: 200_000 }, rateLimits: [], changed: ['context'] })

  for (let index = 1; index <= 10; index += 1) {
    await $.session.append(asked(`q${index}`, `질문 ${index}`) as never)
  }

  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect(await ui.find({ type: 'Text', text: '1 / 1' })).toBeUndefined()
  await ui.unmount()
})

test('메인 루프의 effort를 모델 옆에 표시하고 subagent의 값은 무시한다', async ($, on) => {
  const clock = mock.clock(on, { now: NOW })
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('command.register', () => ({ value: { command: 'usage-panel' } }))
  on('session.usage', () => ({ value: { startedAt: NOW, context: { window: 1_000_000 }, rateLimits: [] } }))
  on('session.model', () => ({ value: 'claude-opus-5-5' }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('process.run', () => ({
    value: { exitCode: 1, stdout: '', stderr: '', isStdoutTruncated: false, isStderrTruncated: false },
  }))
  on('turn.step', async function* (_, e) {
    yield { kind: 'text', index: 0, text: 'x' } as never

    return { turnId: e.turnId, index: e.index, answer: 'x', toolUses: [] } as never
  })

  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await clock.settle()

  const step = { turnId: 't', index: 0, model: 'claude-opus-5-5', messageCount: 1 }
  for await (const _ of $.turn.step({ ...step, effort: 'xhigh' })) void _
  for await (const _ of $.turn.step({ ...step, effort: 'low', agentId: 'a1' })) void _

  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect((await ui.find({ type: 'Text', text: 'xhigh' }))?.props.color).toBe('#f97316')
  expect(await ui.find({ type: 'Text', text: 'low' })).toBeUndefined()
  await ui.unmount()
})

test('첫 응답 전에도 현재 effort를 모델 옆에 표시한다', async ($, on) => {
  const clock = mock.clock(on, { now: NOW })
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('command.register', () => ({ value: { command: 'usage-panel' } }))
  on('session.usage', () => ({ value: { startedAt: NOW, context: { window: 1_000_000 }, rateLimits: [] } }))
  on('session.model', () => ({ value: 'claude-opus-5-5' }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('process.run', () => ({
    value: { exitCode: 1, stdout: '', stderr: '', isStdoutTruncated: false, isStderrTruncated: false },
  }))
  on('env.get', () => ({ value: 'medium' }))

  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await clock.settle()

  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect((await ui.find({ type: 'Text', text: 'medium' }))?.props.color).toBe('#22c55e')
  await ui.unmount()
})

const AGENT_LIST = [{ id: 'a2', type: 'Explore', description: '탐색', status: 'running' }]

test('subagent를 누르면 해당 화면을 열고, 그 화면에서는 메인 복귀 버튼을 표시한다', async ($, on) => {
  const views: unknown[] = []
  const clock = mock.clock(on, { now: NOW })
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('command.register', () => ({ value: { command: 'usage-panel' } }))
  on('session.usage', () => ({ value: { startedAt: NOW, context: { window: 200_000 }, rateLimits: [] } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('process.run', () => ({
    value: { exitCode: 1, stdout: '', stderr: '', isStdoutTruncated: false, isStderrTruncated: false },
  }))
  on('agent.list', () => ({ value: AGENT_LIST }) as never)
  on('ui.view', (_, e) => {
    views.push(e)

    return { value: {} } as never
  })

  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await clock.settle()

  const main = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect(await main.find({ key: 'a2' })).toBeDefined()
  expect(await main.find({ key: 'agent-main' })).toBeUndefined()
  await main.press({ key: 'a2' })
  expect(JSON.stringify(views[0])).toContain('a2')
  await main.unmount()

  const viewed = await $.ui.mount({
    ...PANE,
    props: { ...PANE.props, view: { agentId: 'a2' } },
    surface: 'terminal',
  })
  expect(await viewed.find({ key: 'agent-main' })).toBeDefined()
  await viewed.press({ key: 'agent-main' })
  expect(JSON.stringify(views[1])).not.toContain('a2')
  await viewed.unmount()
})

// 막대는 패널 폭에서 이름·비율·간격 12칸과 가장 긴 오른쪽 글자('50.0K · 150.0K 남음', 19칸)를 뺀 만큼이다.
const BAR_WIDTHS: [bodyColumns: number, cells: number][] = [
  [30, 4],
  [60, 23],
  [100, 63],
]

for (const [bodyColumns, cells] of BAR_WIDTHS) {
  test(`패널 폭이 ${bodyColumns}칸이면 막대를 ${cells}칸으로 그리고 비율만큼 칠한다`, async ($, on) => {
    on('clock.now', () => ({ value: NOW }))
    on('session.measure', (_, e) => ({ changed: e.changed }))

    await $.session.measure({
      context: { tokens: 50_000, window: 200_000, percent: 50 },
      rateLimits: [],
      changed: ['context', 'rateLimits'],
    })

    const ui = await $.ui.mount({ ...PANE, props: { ...PANE.props, bodyColumns }, surface: 'terminal' })
    const parts = await ui.findAll({ type: 'Text', text: /^━+$/ })
    const filled = parts.find(part => part.props.color === '#eab308')
    const empty = parts.find(part => part.props.color === '#3f3f46')
    expect((filled?.text.length ?? 0) + (empty?.text.length ?? 0)).toBe(cells)
    expect(filled?.text.length).toBe(Math.round(cells / 2))
    await ui.unmount()
  })
}

type Env = Parameters<Parameters<typeof test>[1]>

// 세션을 시작하고, 그 뒤에 실행된 git 명령만 모은다.
// session.start는 갱신을 기다리지 않으므로 settle()로 시작 갱신을 끝낸 뒤부터 모은다.
const startRecording = async ($: Env[0], on: Env[1]) => {
  const clock = mock.clock(on, { now: NOW })
  const ran: string[] = []
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('command.register', () => ({ value: { command: 'usage-panel' } }))
  on('session.usage', () => ({ value: { startedAt: NOW, context: { window: 200_000 }, rateLimits: [] } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('tool.call', () => ({ result: {} }))
  on('process.run', (_, e) => {
    if (e.argv[0] === 'git') ran.push(e.argv.join(' '))
    const stdout = e.argv.includes('worktree') ? 'worktree /a\nHEAD 1\nbranch refs/heads/main\n\n' : ''

    return { value: { exitCode: 0, stdout, stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }
  })

  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await clock.settle()
  ran.length = 0

  return { clock, ran, worktreeLists: () => ran.filter(argv => argv.includes('worktree list')).length }
}

// session.start에 필요한 응답을 걸고, 프로세스 실행은 run이 명령줄(공백으로 이은 argv)을 보고 답한다.
// 돌려주는 시계의 settle()이 session.start가 기다리지 않고 시작한 갱신을 끝까지 돌린다.
const answerStart = (on: Parameters<TestBody>[1], run: (argv: string) => { exitCode: number; stdout: string }) => {
  const clock = mock.clock(on, { now: NOW })
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('command.register', () => ({ value: { command: 'usage-panel' } }))
  on('session.usage', () => ({ value: { startedAt: NOW, context: { window: 200_000 }, rateLimits: [] } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('process.run', (_, e) => ({
    value: { ...run(e.argv.join(' ')), stderr: '', isStdoutTruncated: false, isStderrTruncated: false },
  }))

  return clock
}

test('주기 갱신에서는 브랜치만 읽고 커밋 목록은 다시 읽지 않는다', async ($, on) => {
  const { clock, ran, worktreeLists } = await startRecording($, on)

  await clock.advance(60_000)

  expect(ran.some(argv => argv.includes('branch --show-current'))).toBe(true)
  expect(worktreeLists()).toBe(0)
  expect(ran.some(argv => argv.includes(' log '))).toBe(false)
})

const SHELL_CASES: [tool: 'Bash' | 'PowerShell', command: string, refreshes: boolean][] = [
  ['Bash', 'git status', true],
  ['Bash', 'cd repo && git -C . log -1', true],
  ['PowerShell', 'git log -1', true],
  ['Bash', 'ls -la', false],
  ['Bash', 'cat .git/config', false],
  ['PowerShell', 'Get-ChildItem', false],
]

for (const [tool, command, refreshes] of SHELL_CASES) {
  test(`${tool} \`${command}\` 뒤에 커밋 목록을 ${refreshes ? '다시 읽는다' : '다시 읽지 않는다'}`, async ($, on) => {
    const { clock, worktreeLists } = await startRecording($, on)

    await $.tool.call({ tool, command } as never)
    await clock.settle()

    expect(worktreeLists()).toBe(refreshes ? 1 : 0)
  })
}

test('커밋 목록을 읽는 중에 들어온 갱신 요청은 끝난 뒤 한 번으로 합친다', async ($, on) => {
  const { clock, worktreeLists } = await startRecording($, on)

  await Promise.all([1, 2, 3, 4].map(() => $.tool.call({ tool: 'Bash', command: 'git status' })))
  await clock.settle()

  expect(worktreeLists()).toBeGreaterThan(0)
  expect(worktreeLists()).toBeLessThanOrEqual(2)
})

const MAIN_SCREEN = { columns: 148, rows: 40, isFullscreen: false }

// 전체 화면 안내에 쓰는 저장소와 토스트를 흉내 낸다. env는 이름별 값을 준다.
const hintEnvironment = (on: Env[1], { stored = {}, env = {} }: { stored?: Record<string, unknown>; env?: Record<string, string> } = {}) => {
  const toasts: string[] = []
  on('clock.now', () => ({ value: NOW }))
  on('store.get', (_, e) => ({ value: stored[e.key] }))
  on('store.set', (_, e) => {
    stored[e.key] = e.value

    return { value: undefined }
  })
  on('env.get', (_, e) => ({ value: env[e.name] }))
  on('ui.toast', (_, e) => {
    toasts.push(e.text)

    return { value: undefined }
  })

  return { toasts, stored }
}

const settle = async (toasts: string[]) => {
  for (let tries = 0; tries < 50 && toasts.length === 0; tries += 1) await Promise.resolve()
}

test('일반 화면 터미널에서 처음 그릴 때 전체 화면 안내를 한 번만 띄우고 기록한다', async ($, on) => {
  const { toasts, stored } = hintEnvironment(on)

  const first = await $.ui.mount({ ...PANE, surface: 'terminal', viewport: MAIN_SCREEN })
  await settle(toasts)
  await first.unmount()
  const second = await $.ui.mount({ ...PANE, surface: 'terminal', viewport: MAIN_SCREEN })
  await settle([])
  await second.unmount()

  expect(toasts).toHaveLength(1)
  expect(toasts[0]).toContain('/tui fullscreen')
  expect(stored.fullscreenHintShown).toBe(true)
})

const NO_HINT_CASES: [name: string, viewport: typeof MAIN_SCREEN, surface: 'terminal' | 'mobile', stored: Record<string, unknown>, env: Record<string, string>][] = [
  ['전체 화면 모드', { ...MAIN_SCREEN, isFullscreen: true }, 'terminal', {}, {}],
  ['예전 세션에서 이미 안내함', MAIN_SCREEN, 'terminal', { fullscreenHintShown: true }, {}],
  ['CLAUDE_CODE_NO_FLICKER=0으로 일반 화면을 고름', MAIN_SCREEN, 'terminal', {}, { CLAUDE_CODE_NO_FLICKER: '0' }],
  ['CLAUDE_CODE_DISABLE_ALTERNATE_SCREEN=1로 일반 화면을 고름', MAIN_SCREEN, 'terminal', {}, { CLAUDE_CODE_DISABLE_ALTERNATE_SCREEN: '1' }],
  ['터미널이 아닌 화면', MAIN_SCREEN, 'mobile', {}, {}],
]

for (const [name, viewport, surface, initial, env] of NO_HINT_CASES) {
  test(`${name}이면 전체 화면 안내를 띄우지 않는다`, async ($, on) => {
    const { toasts } = hintEnvironment(on, { stored: { ...initial }, env })

    const ui = await $.ui.mount({ ...PANE, surface, viewport })
    for (let tries = 0; tries < 50; tries += 1) await Promise.resolve()
    await ui.unmount()

    expect(toasts).toEqual([])
  })
}

for (const isFullscreen of [false, true]) {
  test(`/usage-panel은 ${isFullscreen ? '전체 화면에서 안내를 붙이지 않는다' : '일반 화면에서 매번 전체 화면 안내를 붙인다'}`, async ($, on) => {
    hintEnvironment(on, { stored: { fullscreenHintShown: true } })
    on('session.usage', () => ({ value: { startedAt: NOW, context: { window: 200_000 }, rateLimits: [] } }))
    on('ui.open', () => ({ value: { isPlaced: true } }))
    on('process.run', () => ({
      value: { exitCode: 1, stdout: '', stderr: '', isStdoutTruncated: false, isStderrTruncated: false },
    }))

    const ran = await $.command.run({ command: 'usage-panel', presentation: { isFullscreen, columns: 148 } } as never)

    expect(ran.text).toContain('사용량 패널을 열었습니다.')
    expect(ran.text?.includes('/tui fullscreen')).toBe(!isFullscreen)
  })
}

test('커밋 로그는 작성자 이메일이 정확히 같은 커밋만 찾는다', async ($, on) => {
  const logs: string[] = []
  const clock = answerStart(on, argv => {
    if (argv.includes(' log ')) logs.push(argv)

    return argv.includes('worktree list')
      ? { exitCode: 0, stdout: 'worktree /b\nHEAD 2\nbranch refs/heads/main\n\n' }
      : { exitCode: 0, stdout: argv.includes('var GIT_AUTHOR_IDENT') ? IDENT : '' }
  })

  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await clock.settle()

  expect(logs).toHaveLength(1)
  expect(logs[0]).toContain(' --author=<hc@example.com> --fixed-strings --regexp-ignore-case ')
})

test('작성자를 알 수 없으면 커밋 로그를 읽지 않는다', async ($, on) => {
  const commands: string[] = []
  const clock = answerStart(on, argv => {
    commands.push(argv)

    return argv.includes('worktree list')
      ? { exitCode: 0, stdout: 'worktree /b\nHEAD 2\nbranch refs/heads/main\n\n' }
      : { exitCode: argv.includes('var GIT_AUTHOR_IDENT') ? 128 : 0, stdout: '' }
  })

  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await clock.settle()

  expect(commands.some(one => one.includes('var GIT_AUTHOR_IDENT'))).toBe(true)
  expect(commands.some(one => one.includes(' log '))).toBe(false)
})

test('git을 부른 Bash 명령 뒤에만 커밋 로그를 다시 읽는다', async ($, on) => {
  const lists: string[] = []
  const clock = mock.clock(on, { now: NOW })
  on('session.usage', () => ({ value: { startedAt: NOW, context: { window: 200_000 }, rateLimits: [] } }))
  on('process.run', (_, e) => {
    if (e.argv.includes('worktree')) lists.push(e.argv.join(' '))

    return { value: { exitCode: 1, stdout: '', stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }
  })
  on('tool.call', () => ({ result: {} }))

  await $.tool.call({ tool: 'Bash', command: 'ls -la' })
  await $.tool.call({ tool: 'Bash', command: 'grep -rn "git log" docs' })
  await clock.settle()
  expect(lists).toEqual([])

  await $.tool.call({ tool: 'Bash', command: 'git status' })
  await clock.settle()
  expect(lists).toEqual(['git worktree list --porcelain'])
})

test('칸에 딱 맞는 질문은 자르지 않고, 넘치는 질문만 …으로 자른다', async ($, on) => {
  on('clock.now', () => ({ value: NOW }))
  on('session.measure', (_, e) => ({ changed: e.changed }))
  on('session.append', (_, e, next) => next(e))
  await $.session.measure({ context: { window: 200_000 }, rateLimits: [], changed: ['context'] })

  // 패널 폭이 30칸이면 질문 글은 번호('1.')와 빈칸 뒤 21칸에 들어간다.
  await $.session.append(asked('q1', 'abcdefghijklmnopqrstu') as never)
  await $.session.append(asked('q2', 'abcdefghijklmnopqrstuv') as never)

  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect(await ui.find({ type: 'Text', text: 'abcdefghijklmnopqrstu' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: 'abcdefghijklmnopqrst…' })).toBeDefined()
  await ui.unmount()
})

test('메인 루프의 effort가 바뀌면 다시 표시한다', async ($, on) => {
  const clock = answerStart(on, () => ({ exitCode: 1, stdout: '' }))
  on('session.model', () => ({ value: 'claude-opus-5-5' }))
  on('turn.step', async function* (_, e) {
    yield { kind: 'text', index: 0, text: 'x' } as never

    return { turnId: e.turnId, index: e.index, answer: 'x', toolUses: [] } as never
  })

  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await clock.settle()

  const step = { turnId: 't', index: 0, model: 'claude-opus-5-5', messageCount: 1 }
  for (const effort of ['medium', 'medium', 'low'] as const) {
    for await (const _ of $.turn.step({ ...step, effort })) void _
  }

  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect((await ui.find({ type: 'Text', text: 'low' }))?.props.color).toBe('#3b82f6')
  expect(await ui.find({ type: 'Text', text: 'medium' })).toBeUndefined()
  await ui.unmount()
})

