import { expect, test } from 'claude-code/testing'
import { describeOther, detailOf, linkFor, RULE, SECTION_ID, summarize, toggled } from '../register'

const row = (props: Record<string, unknown>) =>
  ({
    plugin: 'hc-cc-plugins',
    component: 'ToolUse',
    requestId: 'toolu_1',
    surface: 'terminal',
    props: {
      tool_use_id: 'toolu_1',
      tool: 'Bash',
      input: { command: 'git status --short', description: '작업 트리에서 바뀐 파일을 확인합니다' },
      isRunning: false,
      isErrored: false,
      isInterrupted: false,
      isExpanded: false,
      ...props,
    },
  }) as const

test('description이 있으면 그 문장을 요약으로 쓴다', () => {
  expect(summarize({ command: 'ls', description: '  파일 목록을 봅니다\n둘째 줄' })).toBe('파일 목록을 봅니다')
})

test('description이 없으면 명령의 첫 단어로 요약을 만든다', () => {
  expect(summarize({ command: 'npm run build && npm test' })).toBe('npm 명령을 실행합니다')
  expect(summarize({})).toBe('셸 명령을 실행합니다')
})

test('긴 description은 잘라서 한 줄로 만든다', () => {
  expect(summarize({ description: '가'.repeat(200) })).toHaveLength(80)
})

test('실행 중인 셸 호출은 명령어 대신 요약과 상태를 보여 준다', async $ => {
  const ui = await $.ui.mount(row({ isRunning: true }))

  expect(await ui.find({ type: 'Text', text: '작업 트리에서 바뀐 파일을 확인합니다' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: ' 실행 중' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /git status/ })).toBeUndefined()
  await ui.unmount()
})

test('끝난 호출은 성공과 실패를 표시한다', async $ => {
  const done = await $.ui.mount(row({}))
  expect(await done.find({ type: 'Text', text: '✓ ' })).toBeDefined()
  await done.unmount()

  const failed = await $.ui.mount(row({ isErrored: true }))
  expect(await failed.find({ type: 'Text', text: '✗ ' })).toBeDefined()
  await failed.unmount()
})

test('접힌 줄은 펼칠 수 있다는 표시를 붙인다', async $ => {
  const ui = await $.ui.mount(row({}))

  expect(await ui.find({ type: 'Text', text: ' ▸' })).toBeDefined()
  await ui.unmount()
})

test('펼친 줄은 요약 제목을 남기고 그 아래에 원래 줄을 붙인다', async $ => {
  const ui = await $.ui.mount(row({ isExpanded: true }))

  expect(await ui.find({ type: 'Text', text: '작업 트리에서 바뀐 파일을 확인합니다' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: ' ▾' })).toBeDefined()
  await ui.unmount()
})

test('Windows의 PowerShell 호출도 요약해서 보여 준다', async $ => {
  const ui = await $.ui.mount(
    row({ tool: 'PowerShell', input: { command: 'Get-ChildItem -Recurse', description: '하위 폴더의 파일을 모두 나열합니다' } }),
  )

  expect(await ui.find({ type: 'Text', text: '하위 폴더의 파일을 모두 나열합니다' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /Get-ChildItem/ })).toBeUndefined()
  await ui.unmount()
})

test('셸이 아닌 도구는 건드리지 않는다', async $ => {
  const ui = await $.ui.mount(row({ tool: 'Read', input: { file_path: '/a' } }))

  expect(await ui.find({ type: 'Text', text: '✓ ' })).toBeUndefined()
  await ui.unmount()
})

test('시스템 프롬프트에 셸 설명 규칙을 붙인다', async ($, on) => {
  on('prompt.compose', () => ({ sections: [{ id: 'intro', text: 'x', scope: 'shared' }] }))

  const { sections } = await $.prompt.compose({
    model: 'claude-opus-5-5',
    promptModel: 'claude-opus-5-5',
    surfaces: ['terminal'],
    tools: [],
    outputStyle: null,
    traits: [],
  })

  expect(sections).toContainEqual({ id: SECTION_ID, text: RULE, scope: 'session' })
})

const group = (props: Record<string, unknown>) =>
  ({
    plugin: 'hc-cc-plugins',
    component: 'ToolGroup',
    requestId: 'group_1',
    surface: 'terminal',
    props: {
      calls: [
        { tool_use_id: 'a', tool: 'Bash', input: { command: 'git log', description: '최근 커밋을 확인합니다' }, isRunning: false, isErrored: false, isInterrupted: false, output: { stdout: 'c1cc803 fix\nec8ef9d fix\n', stderr: '' } },
        { tool_use_id: 'b', tool: 'Read', input: { file_path: '/repo/a.ts' }, isRunning: false, isErrored: false, isInterrupted: false },
        { tool_use_id: 'c', tool: 'Bash', input: { command: 'ls', description: '폴더 목록을 봅니다' }, isRunning: true, isErrored: false, isInterrupted: false },
      ],
      isActive: false,
      isExpanded: false,
      isCallsOnly: true,
      ...props,
    },
  }) as const

test('셸 호출이 든 묶음은 한 줄로 접지 않고 호출마다 요약 줄을 남긴다', async $ => {
  const ui = await $.ui.mount(group({}))

  expect(await ui.find({ type: 'Markdown', text: `[최근 커밋을 확인합니다](${linkFor('a')}) ▸` })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: 'Read /repo/a.ts' })).toBeDefined()
  expect(await ui.find({ type: 'Markdown', text: `[폴더 목록을 봅니다](${linkFor('c')}) 실행 중 ▸` })).toBeDefined()
  await ui.unmount()
})

test('요약 링크를 누르면 그 호출만 펼치고, 다시 누르면 접는다', async $ => {
  const ui = await $.ui.mount(group({}))

  await ui.press({ key: 'call:a', link: { href: linkFor('a') } })
  expect(await ui.find({ type: 'Text', text: '$ git log' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: 'c1cc803 fix' })).toBeDefined()
  expect(await ui.find({ type: 'Markdown', text: `[폴더 목록을 봅니다](${linkFor('c')}) 실행 중 ▸` })).toBeDefined()

  await ui.press({ key: 'call:a', link: { href: linkFor('a') } })
  expect(await ui.find({ type: 'Text', text: '$ git log' })).toBeUndefined()
  await ui.unmount()
})

test('엔진이 묶음 전체를 펼쳐도 호출마다 접힌 상태를 유지한다', async $ => {
  const ui = await $.ui.mount(group({ isExpanded: true }))

  expect(await ui.find({ type: 'Markdown', text: `[최근 커밋을 확인합니다](${linkFor('a')}) ▸` })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: '$ git log' })).toBeUndefined()
  await ui.unmount()
})

test('펼친 내용은 명령어와 출력이고, 긴 출력은 끝부분만 남긴다', () => {
  expect(detailOf({ command: 'a &&\nb' }, { stdout: 'x\n', stderr: 'y' })).toEqual(['$ a &&', '> b', 'x', 'y'])
  const long = detailOf({ command: 'seq 40' }, { stdout: Array.from({ length: 40 }, (_, i) => String(i + 1)).join('\n') })
  expect(long[1]).toBe('… 앞의 10줄 생략')
  expect(long.at(-1)).toBe('40')
})

test('펼친 목록에 넣고 빼기를 번갈아 한다', () => {
  expect(toggled(['a'], 'b')).toEqual(['a', 'b'])
  expect(toggled(['a', 'b'], 'a')).toEqual(['b'])
})

test('셸 호출이 없거나 다른 줄이 섞인 묶음은 엔진에 맡긴다', async $ => {
  const reads = await $.ui.mount(
    group({ calls: [{ tool: 'Read', input: { file_path: '/a' }, isRunning: false, isErrored: false, isInterrupted: false }] }),
  )
  expect(await reads.find({ type: 'Text', text: 'Read /a' })).toBeUndefined()
  await reads.unmount()

  const mixed = await $.ui.mount(group({ isCallsOnly: false }))
  expect(await mixed.find({ type: 'Text', text: '최근 커밋을 확인합니다' })).toBeUndefined()
  await mixed.unmount()
})

test('셸이 아닌 호출은 도구 이름과 대상만 적는다', () => {
  expect(describeOther('Grep', { pattern: 'TODO', path: '/repo' })).toBe('Grep /repo')
  expect(describeOther('TodoWrite', { todos: [] })).toBe('TodoWrite')
})
