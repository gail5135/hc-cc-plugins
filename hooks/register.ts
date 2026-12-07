import type { Register } from 'claude-code'
import { section as choiceTableRule } from '../mods/choice-table/register'
import { register as commitTrailer, rememberStep } from '../mods/commit-trailer/register'
import { register as draftPreview, section as draftPreviewRule } from '../mods/draft-preview/register'
import { register as gitGuard } from '../mods/git-guard/register'
import { register as shellSummary, section as shellSummaryRule } from '../mods/shell-summary/register'
import { recordEffort, register as usagePanel } from '../mods/usage-panel/register'

// 플러그인 하나에는 hooks 모듈이 하나뿐이라, 여기서 각 mod를 차례로 등록한다.
export const register: Register = (on, options) => {
  usagePanel(on, options)
  gitGuard(on, options)
  commitTrailer(on, options)
  shellSummary(on, options)
  draftPreview(on, options)

  // matcher 없는 prompt.compose도 한 번만 걸 수 있어, 각 mod의 규칙을 여기서 함께 붙인다.
  on('prompt.compose', async ($, e, next) => {
    const { sections } = await next(e)

    return { sections: [...sections, choiceTableRule, shellSummaryRule, draftPreviewRule] }
  })

  // matcher 없는 turn.step은 플러그인마다 한 번만 걸 수 있어 여러 mod의 처리를 여기서 묶는다.
  on('turn.step', async function* ($, e, next) {
    rememberStep(e)
    await recordEffort($, e)

    return yield* next(e)
  })
}
