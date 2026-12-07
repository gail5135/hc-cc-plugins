import { expect, test } from 'claude-code/testing'
import { readDraft, RULE, SECTION_ID, TOOL_NAME } from '../register'

const row = (props: Record<string, unknown>) =>
  ({
    plugin: 'hc-cc-plugins',
    component: 'ToolUse',
    requestId: 'toolu_1',
    surface: 'terminal',
    props: {
      tool_use_id: 'toolu_1',
      tool: TOOL_NAME,
      input: { path: 'docs/guide.md', content: '# 안내\n\n본문입니다.', note: '설치 절차를 새로 씁니다' },
      isRunning: false,
      isErrored: false,
      isInterrupted: false,
      isExpanded: false,
      ...props,
    },
  }) as const

test('미리보기 도구는 파일을 건드리지 않고 턴을 끝낸다', async $ => {
  const answer = await $.tool.call({ tool: TOOL_NAME, path: 'a.md', content: '# 제목' })

  expect(answer.deny).toBeUndefined()
  expect(answer.result).toEqual({ shown: true })
})

test('입력이 비어 있어도 그릴 값을 만든다', () => {
  expect(readDraft(undefined)).toEqual({ path: '(경로 없음)', content: '', note: '' })
  expect(readDraft({ path: ' a.md ', content: 'x', note: 3 })).toEqual({ path: 'a.md', content: 'x', note: '' })
})

test('테두리 안에 파일 경로, 설명, Markdown 본문을 그린다', async $ => {
  const ui = await $.ui.mount(row({}))

  expect(await ui.find({ type: 'Text', text: 'docs/guide.md' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: '설치 절차를 새로 씁니다' })).toBeDefined()
  expect(await ui.find({ type: 'Markdown', text: '# 안내\n\n본문입니다.' })).toBeDefined()
  await ui.unmount()
})

test('다른 도구의 줄은 건드리지 않는다', async $ => {
  const ui = await $.ui.mount(row({ tool: 'Read', input: { file_path: 'a.md' } }))

  expect(await ui.find({ type: 'Text', text: /초안 미리보기/ })).toBeUndefined()
  await ui.unmount()
})

test('시스템 프롬프트 끝에 미리보기 규칙을 session 섹션으로 붙인다', async ($, on) => {
  on('prompt.compose', () => ({ sections: [] }))

  const { sections } = await $.prompt.compose({
    model: 'claude-opus-5-5',
    promptModel: 'claude-opus-5-5',
    surfaces: ['terminal'],
    tools: [],
    outputStyle: null,
    traits: [],
  })

  expect(sections).toContainEqual({ id: SECTION_ID, text: RULE, scope: 'session' })
  expect(RULE).toContain(TOOL_NAME)
})
