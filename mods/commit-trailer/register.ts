import type { EngineInterface, Register } from 'claude-code'
import { findGitCalls } from '../../shared/git-command'
import { modelLabel } from '../../shared/model'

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

// 커밋 인자에 --trailer로 이미 적은 키(소문자). 커밋 메시지 본문의 'Contact:' 같은 글자는 세지 않는다.
const writtenKeys = (args: readonly string[]) =>
  new Set(
    args.flatMap((arg, index) => {
      const trailer = arg === '--trailer' ? args[index + 1] : arg.startsWith('--trailer=') ? arg.slice('--trailer='.length) : undefined

      return trailer === undefined ? [] : [trailer.split(/[:=]/)[0]?.trim().toLowerCase() ?? '']
    }),
  )

type StepEvent = { agentId?: string; model: string; effort?: unknown }

// turn.step은 플러그인마다 한 번만 걸 수 있어 hooks/register.ts에서 부른다.
export const rememberStep = (e: StepEvent) => {
  steps.set(e.agentId ?? MAIN, { model: e.model, effort: e.effort === undefined ? undefined : String(e.effort) })
}

export const register: Register = on => {
  on('tool.call', { tool: 'Bash' }, async ($, e, next) => {
    // 따옴표나 다른 셸 안의 커밋(bash -c "git commit …")은 글자를 끼워 넣으면 따옴표가 깨질 수 있어 건드리지 않는다.
    const commits = findGitCalls(e.command).flatMap(call =>
      call.subcommand === 'commit' && call.edit !== undefined ? [{ ...call, edit: call.edit }] : [],
    )
    if (commits.length === 0) return next(e)

    const by = await coworker($, e.agentId)
    const inserts: { at: number; text: string }[] = []

    for (const commit of commits) {
      // 이 commit 명령에 --trailer로 이미 적은 키는 다시 붙이지 않는다. git은 바로 옆의 같은 trailer만 합치므로 두 번씩 남는다.
      const written = writtenKeys(commit.args)
      const who = await contact($, commit.dir)
      const trailers = [`Coworked-By: ${by}`, ...(who ? [`Contact: ${who}`] : [])].filter(
        trailer => !written.has(trailer.slice(0, trailer.indexOf(':')).toLowerCase()),
      )
      if (trailers.length === 0) continue

      inserts.push(
        { at: commit.edit.gitEnd, text: SKIP_EXISTING },
        { at: commit.edit.subcommandEnd, text: ` ${trailers.map(trailer => `--trailer ${quote(trailer)}`).join(' ')}` },
      )
    }

    // 뒤에서부터 끼워 넣어야 앞쪽 위치가 밀리지 않는다.
    const command = inserts
      .sort((a, b) => b.at - a.at)
      .reduce((text, insert) => `${text.slice(0, insert.at)}${insert.text}${text.slice(insert.at)}`, e.command)

    return next({ ...e, command })
  }).catch(($, e, next) => next(e))
}
