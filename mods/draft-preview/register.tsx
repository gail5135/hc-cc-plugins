import type { PromptComposeSection, Register } from 'claude-code'

export const TOOL_NAME = 'DraftPreview'

export const SECTION_ID = 'hc-cc-plugins:draft-preview'

// 매 요청의 시스템 프롬프트 끝(session 쪽)에 붙는다. 캐시가 유지되도록 문구는 고정한다.
export const RULE = `# 문서 초안은 미리보기 도구로 보여 준다

md 파일, README, 문서, 설명문처럼 사람이 읽을 글을 새로 쓰거나 크게 고치기 전에 "이렇게 작성하려고 한다"고 초안을 보여 줄 때는, 본문에 코드 블록으로 붙이지 말고 ${TOOL_NAME} 도구를 호출한다.
- path에는 쓸 파일 경로를, content에는 초안 전체 또는 바뀌는 부분의 Markdown을 넣는다. note에는 무엇을 보여 주는지 한 줄로 쓴다.
- 이 도구를 부르면 턴이 끝나고 사용자의 답을 기다린다. 그래서 초안에 대한 설명이나 질문은 도구를 부르기 전에 본문에 쓴다.
- 사용자가 미리 보지 않고 바로 쓰라고 했거나 고칠 내용이 몇 줄뿐이면 도구를 쓰지 않고 바로 파일을 고친다.`

export const section: PromptComposeSection = { id: SECTION_ID, text: RULE, scope: 'session' }

const DESCRIPTION =
  'Shows the user a draft of a Markdown document (md file, README, docs) in a bordered preview before you write it to disk. ' +
  'Calling it ends your turn so the user can review the draft; write any explanation or question before the call.'

const INPUT_SCHEMA = {
  type: 'object',
  properties: {
    path: { type: 'string', description: 'File path the draft will be written to' },
    content: { type: 'string', description: 'The draft, as Markdown' },
    note: { type: 'string', description: 'One line on what this preview shows (optional)' },
  },
  required: ['path', 'content'],
}

// 테마 색 'claude'는 테마마다 달라서, 어느 테마에서나 같은 주황색이 나오도록 색을 직접 지정한다.
export const PREVIEW_COLOR = '#D97757'

type DraftInput = { path?: unknown; content?: unknown; note?: unknown }

const text = (value: unknown) => (typeof value === 'string' ? value : '')

export const readDraft = (input: unknown) => {
  const { path, content, note } = (input ?? {}) as DraftInput
  return { path: text(path).trim() || '(경로 없음)', content: text(content), note: text(note).trim() }
}

export const register: Register = on => {
  // 엔진이 만든 도구 목록 끝에 미리보기 도구를 더한다. 프롬프트의 도구 목록에 바로 두어 ToolSearch 없이 부를 수 있게 한다.
  on('tool.list', async ($, e, next) => {
    const { value } = await next(e)
    return {
      value: [
        ...value,
        {
          name: TOOL_NAME,
          description: DESCRIPTION,
          mcp: false,
          inputSchema: INPUT_SCHEMA,
          isReadOnly: true,
          isDeferred: false,
          title: '초안 미리보기',
        },
      ],
    }
  })

  // 보여 주기만 하고 파일은 건드리지 않는다. 턴을 끝내서 사용자가 초안을 확인할 차례를 만든다.
  on('tool.run', { tool: TOOL_NAME }, () => ({
    result: { shown: true },
    content: [{ type: 'text', text: 'The draft was shown to the user. Wait for their feedback before writing the file.' }],
    isEnd: true,
  }))

  on('ui.render', { component: 'ToolUse' }, ($, e, next) => {
    if (e.props.tool !== TOOL_NAME) return next(e)

    const { Box, Text, Markdown } = $.ui.resolve(e)
    const { path, content, note } = readDraft(e.props.input)
    const color = e.props.isErrored ? 'error' : PREVIEW_COLOR

    return (
      <Box flexDirection="column" borderStyle="round" borderColor={color} paddingX={1} marginTop={1}>
        <Box>
          <Text color={color} bold>
            📝 초안 미리보기{' '}
          </Text>
          <Text dimColor>{path}</Text>
        </Box>
        {note === '' ? null : <Text dimColor>{note}</Text>}
        <Box marginTop={1} flexDirection="column">
          {content.trim() === '' ? <Text dimColor>(내용 없음)</Text> : <Markdown text={content} />}
        </Box>
      </Box>
    )
  }).catch(($, e, next) => next(e))

  // 도구 결과 줄("shown: true")은 사용자에게 의미가 없어서 그리지 않는다. 오류는 그대로 보여 준다.
  on('ui.render', { component: 'ToolResult' }, ($, e, next) => {
    if (e.props.tool !== TOOL_NAME || e.props.isErrored) return next(e)
    const { Box } = $.ui.resolve(e)
    return <Box />
  }).catch(($, e, next) => next(e))
}
