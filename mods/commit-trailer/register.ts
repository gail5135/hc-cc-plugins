import type { EngineInterface, Register } from 'claude-code'
import { modelLabel } from '../../shared/model'

// git 뒤의 전역 옵션(-C path, -c k=v 등)을 건너뛰어 commit 하위 명령을 찾는다. commit-tree 같은 다른 명령은 제외한다.
const GIT_COMMIT = /\bgit\b((?:\s+-\S+(?:\s+(?!commit\b)[^\s-]\S*)?)*)\s+commit(?![\w-])/g
const GIT_DIR = /(?:^|\s)-C\s+(?:'([^']*)'|"([^"]*)"|(\S+))/

const MAIN = 'main'
// -F 파일이나 --amend처럼 명령에 보이지 않는 메시지에 이미 있는 trailer는 git이 건너뛰게 한다.
// 기본값(addIfDifferentNeighbor)은 바로 위 줄만 비교해서 Coworked-By, Contact가 두 번씩 붙는다.
const SKIP_EXISTING = ' -c trailer.ifexists=addIfDifferent'

type Step = { model: string; effort?: string }

// 루프(메인, subagent)마다 마지막 모델 요청의 모델과 effort. 커밋한 루프의 값을 쓴다.
const steps = new Map<string, Step>()

// claude-opus-5-5 → Claude Opus 5.5. 모르는 형식이면 id를 그대로 쓴다.
const formatModel = (model: string) => {
  const label = modelLabel(model)

  return label === undefined ? model : `Claude ${label}`
}

const quote = (text: string) => `'${text.replaceAll("'", `'\\''`)}'`

const gitConfig = async ($: EngineInterface, key: string, cwd: string | undefined) => {
  const ran = await $.process.run(['git', 'config', key], cwd === undefined ? {} : { cwd }).catch(() => undefined)

  return ran?.exitCode === 0 ? ran.stdout.trim() : ''
}

// 모델 요청 전이면 세션 모델과 엔진이 넘기는 CLAUDE_EFFORT를 쓴다.
const coworker = async ($: EngineInterface, agentId: string | undefined) => {
  const step = steps.get(agentId ?? MAIN)
  const model = step?.model ?? (await $.session.model().catch(() => ''))
  const effort = step ? step.effort : await $.env.get('CLAUDE_EFFORT').catch(() => undefined)

  return effort ? `${formatModel(model)} (${effort})` : formatModel(model)
}

const contact = async ($: EngineInterface, cwd: string | undefined) => {
  const [name, email] = await Promise.all([gitConfig($, 'user.name', cwd), gitConfig($, 'user.email', cwd)])
  if (!name && !email) return undefined

  return email ? `${name} (${email})`.trim() : name
}

// 명령에 --trailer로 이미 적은 키(소문자). 커밋 메시지 본문의 'Contact:' 같은 글자는 세지 않는다.
const TRAILER_ARG = /--trailer(?:=|\s+)(?:'([^']*)'|"([^"]*)"|(\S+))/g

const writtenKeys = (text: string) =>
  new Set(
    [...text.matchAll(TRAILER_ARG)].map(match =>
      (match[1] ?? match[2] ?? match[3] ?? '').split(/[:=]/)[0]?.trim().toLowerCase(),
    ),
  )

type StepEvent = { agentId?: string; model: string; effort?: unknown }

// turn.step은 플러그인마다 한 번만 걸 수 있어 hooks/register.ts에서 부른다.
export const rememberStep = (e: StepEvent) => {
  steps.set(e.agentId ?? MAIN, { model: e.model, effort: e.effort === undefined ? undefined : String(e.effort) })
}

export const register: Register = on => {
  on('tool.call', { tool: 'Bash' }, async ($, e, next) => {
    const commits = [...e.command.matchAll(GIT_COMMIT)]
    if (commits.length === 0) return next(e)

    const by = await coworker($, e.agentId)
    let command = e.command

    // 뒤에서부터 끼워 넣어야 앞쪽 위치가 밀리지 않는다.
    for (const [index, match] of [...commits.entries()].reverse()) {
      const dir = GIT_DIR.exec(match[1] ?? '')
      const cwd = dir ? (dir[1] ?? dir[2] ?? dir[3]) : undefined
      const end = (match.index ?? 0) + match[0].length
      // 이 commit 명령에 --trailer로 이미 적은 키는 다시 붙이지 않는다. git은 바로 옆의 같은 trailer만 합치므로 두 번씩 남는다.
      const written = writtenKeys(command.slice(end, commits[index + 1]?.index ?? command.length))
      const who = await contact($, cwd)
      const trailers = [`Coworked-By: ${by}`, ...(who ? [`Contact: ${who}`] : [])].filter(
        trailer => !written.has(trailer.slice(0, trailer.indexOf(':')).toLowerCase()),
      )
      if (trailers.length === 0) continue

      const start = (match.index ?? 0) + 'git'.length
      command = [
        command.slice(0, start),
        SKIP_EXISTING,
        command.slice(start, end),
        ` ${trailers.map(t => `--trailer ${quote(t)}`).join(' ')}`,
        command.slice(end),
      ].join('')
    }

    return next({ ...e, command })
  }).catch(($, e, next) => next(e))
}
