import type { PromptComposeSection, Register } from 'claude-code'

const SHELL_TOOLS = new Set(['Bash', 'PowerShell'])
const MAX_SUMMARY = 80

// 접힌 묶음 맨 위에 붙이는 제목 줄
export const GROUP_TITLE = '<<< 실행된 셸 명령어들 >>>'

export const SECTION_ID = 'hc-cc-plugins:shell-summary'

// 셸 도구 호출 줄에 보여 줄 한 문장을 description에 담도록 모델에게 알려 준다.
export const RULE = `# 셸 명령 설명

Bash나 PowerShell 같은 셸 도구를 호출할 때 description에는 이 명령이 무슨 작업을 하는지를 한국어 한 문장으로 쓴다.
- 사용자는 명령어 대신 이 문장만 보고 작업을 파악하므로, 명령어나 플래그를 옮겨 적지 말고 작업의 목적과 대상을 쓴다.
- 예: "git status" → "작업 트리에서 바뀐 파일을 확인합니다", "npm test" → "단위 테스트를 실행합니다"
- 40자 안팎으로 짧게 쓰고, 문장은 "~합니다"로 끝낸다.`

export const section: PromptComposeSection = { id: SECTION_ID, text: RULE, scope: 'session' }

type ShellInput = { command?: unknown; description?: unknown; run_in_background?: unknown }

const firstLine = (text: string) => text.trim().split('\n')[0]?.trim() ?? ''

const clip = (text: string) => (text.length > MAX_SUMMARY ? `${text.slice(0, MAX_SUMMARY - 1)}…` : text)

// description이 있으면 그 문장을, 없으면 명령의 첫 단어로 만든 문장을 쓴다.
export const summarize = (input: unknown): string => {
  const { command, description } = (input ?? {}) as ShellInput
  if (typeof description === 'string' && description.trim() !== '') return clip(firstLine(description))

  const program = typeof command === 'string' ? firstLine(command).split(/\s+/)[0] : ''
  return program ? `${clip(program)} 명령을 실행합니다` : '셸 명령을 실행합니다'
}

const isBackground = (input: unknown) => (input as ShellInput | undefined)?.run_in_background === true

type CallState = { isRunning: boolean; isErrored: boolean; isInterrupted: boolean }

const statusMark = ({ isRunning, isErrored, isInterrupted }: CallState): [string, 'inactive' | 'error' | 'warning' | 'success'] =>
  isInterrupted ? ['■', 'inactive'] : isErrored ? ['✗', 'error'] : isRunning ? ['●', 'warning'] : ['✓', 'success']

const TARGET_FIELDS = ['file_path', 'path', 'pattern', 'url', 'query']

// 셸이 아닌 호출은 도구 이름과 대상(파일 경로, 검색어 등)만 짧게 적는다.
export const describeOther = (tool: string, input: unknown): string => {
  const fields = (input ?? {}) as Record<string, unknown>
  const target = TARGET_FIELDS.map(key => fields[key]).find(value => typeof value === 'string')
  return typeof target === 'string' ? `${tool} ${clip(firstLine(target))}` : tool
}

export const register: Register = on => {
  // 셸 호출 줄을 요약 한 줄로 바꾼다. 클릭이나 ctrl+o로 펼치면 요약 줄 아래에 원래 줄(명령어 전체)을 붙인다.
  on('ui.render', { component: 'ToolUse' }, async ($, e, next) => {
    const { tool, input, isRunning, isErrored, isInterrupted, isExpanded } = e.props
    if (!SHELL_TOOLS.has(tool) || e.surface !== 'terminal') return next(e)

    const { Box, Text } = $.ui.resolve(e)
    const [mark, color] = statusMark(e.props)
    const state = isInterrupted ? ' 중단됨' : isRunning ? (isBackground(input) ? ' 백그라운드 실행 중' : ' 실행 중') : ''

    const title = (
      <Box>
        <Text color={color}>{mark} </Text>
        <Text>{summarize(input)}</Text>
        <Text dimColor>{state}</Text>
        <Text dimColor>{isExpanded === true ? ' ▾' : ' ▸'}</Text>
      </Box>
    )
    if (isExpanded !== true) return title

    // 펼친 호출끼리 구분되도록 위에 빈 줄을 두고, 엔진의 원래 줄이 위에 두는 빈 줄은 당겨서 제목에 붙인다.
    return (
      <Box flexDirection="column" marginTop={1}>
        {title}
        <Box marginTop={-1}>{await next(e)}</Box>
      </Box>
    )
  }).catch(($, e, next) => next(e))

  // 엔진은 끝난 읽기, 검색 명령을 'Ran 3 shell commands' 같은 한 줄로 접는다.
  // 셸 호출이 든 묶음은 접지 않고 호출마다 한 줄씩 남겨서, 이전에 한 작업을 계속 볼 수 있게 한다.
  on('ui.render', { component: 'ToolGroup' }, async ($, e, next) => {
    const { calls, isExpanded, isCallsOnly } = e.props
    const hasShell = calls.some(call => SHELL_TOOLS.has(call.tool))
    if (!hasShell || isExpanded || isCallsOnly !== true || e.surface !== 'terminal') return next(e)

    const { Box, Text } = $.ui.resolve(e)
    return (
      <Box flexDirection="column">
        <Box marginTop={1}>
          <Text bold dimColor>
            {GROUP_TITLE}
          </Text>
        </Box>
        {calls.map((call, index) => {
          const [mark, color] = statusMark(call)
          const isShell = SHELL_TOOLS.has(call.tool)
          return (
            <Box key={call.tool_use_id ?? String(index)}>
              <Text color={color}>{mark} </Text>
              {isShell ? <Text>{summarize(call.input)}</Text> : <Text dimColor>{describeOther(call.tool, call.input)}</Text>}
              {call.isRunning ? <Text dimColor> 실행 중</Text> : null}
            </Box>
          )
        })}
      </Box>
    )
  }).catch(($, e, next) => next(e))

  // 접힌 상태에서는 성공한 결과를 숨긴다. 실패한 결과는 바로 봐야 하므로 그대로 둔다.
  on('ui.render', { component: 'ToolResult' }, async ($, e, next) => {
    const { tool, isErrored, isExpanded } = e.props
    if (!SHELL_TOOLS.has(tool) || isExpanded === true || isErrored || e.surface !== 'terminal') return next(e)

    const { Box } = $.ui.resolve(e)
    return <Box />
  }).catch(($, e, next) => next(e))
}
