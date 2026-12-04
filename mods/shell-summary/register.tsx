import { atom, read, update } from 'claude-code'
import type { PromptComposeSection, Register } from 'claude-code'

// 묶음 안에서 사용자가 펼친 셸 호출의 tool_use_id
const expandedCalls = atom({ plugin: 'hc-cc-plugins', key: 'shellExpanded' } as const, [] as string[])

const SHELL_TOOLS = new Set(['Bash', 'PowerShell'])
const MAX_SUMMARY = 80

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

const LINK_BASE = 'https://shell-summary.invalid/'
const MAX_OUTPUT_LINES = 30

export const linkFor = (id: string) => `${LINK_BASE}${encodeURIComponent(id)}`

const escapeLinkText = (text: string) => text.replace(/[\\[\]`*_<>]/g, char => `\\${char}`)

export const toggled = (ids: readonly string[], id: string) =>
  ids.includes(id) ? ids.filter(one => one !== id) : [...ids, id]

// 펼친 호출 아래에 보여 줄 명령어와 출력. 출력이 길면 끝부분만 남긴다.
export const detailOf = (input: unknown, output: unknown): string[] => {
  const { command } = (input ?? {}) as ShellInput
  const lines = typeof command === 'string' ? command.trim().split('\n').map((line, index) => `${index === 0 ? '$' : '>'} ${line}`) : []

  const result = (output ?? {}) as { stdout?: unknown; stderr?: unknown }
  const text =
    typeof output === 'string'
      ? output
      : [result.stdout, result.stderr]
          .filter((part): part is string => typeof part === 'string')
          .map(part => part.replace(/\s+$/, ''))
          .filter(part => part !== '')
          .join('\n')
  const body = text.replace(/\s+$/, '').split('\n').filter((line, index, all) => all.length > 1 || line !== '')
  const shown = body.length > MAX_OUTPUT_LINES ? [`… 앞의 ${body.length - MAX_OUTPUT_LINES}줄 생략`, ...body.slice(-MAX_OUTPUT_LINES)] : body
  return [...lines, ...shown]
}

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

    return (
      <Box flexDirection="column">
        {title}
        {await next(e)}
      </Box>
    )
  }).catch(($, e, next) => next(e))

  // 엔진은 끝난 읽기, 검색 명령을 'Ran 3 shell commands' 같은 한 줄로 접는다.
  // 셸 호출이 든 묶음은 접지 않고 호출마다 한 줄씩 남겨서, 이전에 한 작업을 계속 볼 수 있게 한다.
  // 엔진은 묶음을 클릭하면 모든 호출을 한꺼번에 펼치므로(isExpanded), 그 값은 보지 않고 호출마다 따로 펼친다.
  // fullscreen의 ctrl+o 화면은 묶음 없이 호출마다 ToolUse 줄로 그리므로, 거기서는 원래 줄을 모두 볼 수 있다.
  on('ui.render', { component: 'ToolGroup' }, async ($, e, next) => {
    const { calls, isCallsOnly } = e.props
    const hasShell = calls.some(call => SHELL_TOOLS.has(call.tool))
    if (!hasShell || isCallsOnly !== true || e.surface !== 'terminal') return next(e)

    const { Box, Markdown, Text } = $.ui.resolve(e)
    const expanded = await read($, expandedCalls)

    return (
      <Box flexDirection="column">
        {calls.map((call, index) => {
          const [mark, color] = statusMark(call)
          const id = call.tool_use_id ?? String(index)
          const state = call.isRunning ? ' 실행 중' : ''

          if (!SHELL_TOOLS.has(call.tool) || call.tool_use_id === undefined) {
            const label = SHELL_TOOLS.has(call.tool) ? summarize(call.input) : describeOther(call.tool, call.input)
            return (
              <Box key={id}>
                <Text color={color}>{mark} </Text>
                <Text dimColor={!SHELL_TOOLS.has(call.tool)}>{label}</Text>
                <Text dimColor>{state}</Text>
              </Box>
            )
          }

          // 요약 문장을 링크로 그려서, 클릭하면 이 호출만 펼치고 접는다.
          const isOpen = expanded.includes(id)
          const href = linkFor(id)
          return (
            <Box key={id} flexDirection="column">
              <Box>
                <Text color={color}>{mark} </Text>
                <Markdown
                  key={`call:${id}`}
                  text={`[${escapeLinkText(summarize(call.input))}](${href})${state} ${isOpen ? '▾' : '▸'}`}
                  pressableLinks={[href]}
                  onLinkPress={() => update($, expandedCalls, ids => toggled(ids, id))}
                />
              </Box>
              {isOpen ? (
                <Box flexDirection="column" paddingLeft={2}>
                  {detailOf(call.input, call.output).map((line, row) => (
                    <Text key={String(row)} dimColor={row === 0}>
                      {line}
                    </Text>
                  ))}
                </Box>
              ) : null}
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
