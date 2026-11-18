import { atom, read, update } from 'claude-code'
import type { Register } from 'claude-code'
import { findGitCalls } from '../../shared/git-command'

const lastPrompt = atom({ plugin: 'hc-cc-plugins', key: 'lastPrompt' } as const, '')

// 영어 단어 앞에 다른 영문자가 붙은 경우(repush, recommit 등)는 제외한다.
const PUSH_WORD = /푸시|푸쉬|(?<![a-z])push(?![a-z])/gi
const COMMIT_WORD = /커밋|(?<![a-z])commit(?![a-z])/gi

// 단어 바로 뒤에 붙는 조사('까지만'처럼 둘까지)와 '좀', '한 번', '다시'
const PARTICLE = String.raw`\s*(?:(?:을|를|도|까지|만|은|는)\s*){0,2}(?:(?:좀|한\s*번|다시)\s*)*`

// 단어 바로 뒤에 하/해/합이 오면 어미(합시다, 하죠, 하셈, 해주세요…)와 상관없이 지시로 본다. '할'은 할래·할게·할 것만 지시다.
// 언급에 쓰이는 형태(하는, 해서, 해야, 하기, 하려, 하다가, 한, 할 때, 할 파일, 했…)와 부정(하지 않고, 하지는 마)은 빠진다.
const ORDER_TAIL = new RegExp(
  `^${PARTICLE}(?:하(?!는|기|려|다|지)|해(?!서|야)|할(?=래|게|께|\\s*것(?!\\s*같))|합|ㄱ|고+(?![가-힣])|가자|쳐|남겨|날려|만들어|부탁|진행)` +
    String.raw`|^\s+(?:this|it|please|now)\b`,
  'i',
)

// 단어가 든 문장이 ?로 끝나면 질문이다. 단 '해줄래?', '해 줄 수 있어?' 같은 부탁은 지시로 본다.
const SENTENCE = /^[^.!?\n]*[.!?\n]?/
const REQUEST_QUESTION = /줄래|주실래|주시겠|줄\s*수|할래/

const isQuestion = (after: string) => {
  const sentence = after.match(SENTENCE)?.[0] ?? ''
  return sentence.endsWith('?') && !REQUEST_QUESTION.test(sentence)
}

// 단어 바로 뒤에 오면 그 단어를 금지하는 말
const NEGATED_TAIL = new RegExp(
  `^${PARTICLE}(?:하지\\s*(?:는|도)?\\s*(?:마|말|않)|말고|말아|금지|안\\s*해|하면\\s*안|할\\s*필요\\s*(?:는|도)?\\s*없)`,
  'i',
)
const NEGATED_HEAD = /(?:don't|do\s+not|never|no)\s+$/i

// 커밋 뒤에 이어지는 푸시 지시('커밋하고 푸시해줘', '커밋해서 올려줘', 'commit and push')
const COMMIT_THEN = String.raw`^\s*(?:하고|해서|한\s*(?:다음|뒤|후)에?|후에?|,|and)?\s*`
const COMMIT_THEN_UPLOAD = new RegExp(`${COMMIT_THEN}올려\\s*(?:줘|주세요|달라)`)
// 커밋과 그 뒤 푸시 사이에 이어 주는 말만 있다.
const COMMIT_THEN_GAP = new RegExp(`${COMMIT_THEN}$`, 'i')
const SENTENCE_END = /^\s*[.!]*\s*$/

const BARE = /^\s*(?:please\s+)?(?:푸시|푸쉬|push)\s*[.!]?\s*$/i
// 영어 문장은 맨 앞에 오면 명령문이다('please push'). 한국어가 섞인 문장은 제외한다.
const ENGLISH_LEAD = /^\s*(?:please\s+)?$/i
const ENGLISH_WORD = /^[a-z]/i
const HANGUL = /[가-힣ㄱ-ㅎ]/
// 'commit message', 'push notifications', 'push failed'처럼 명사로 쓰인 영어 단어는 명령문이 아니다.
const ENGLISH_NOUN_TAIL =
  /^\s+(?:messages?|msgs?|history|hash(?:es)?|logs?|notifications?|access|permissions?|rights|hooks?|events?|ids?|sha|is|are|was|were|isn't|aren't|wasn't|weren't|has|have|had|fails?|failed|failing|works?|worked|doesn't|didn't|seems?|looks?|keeps?)\b/i

const USER_ORIGINS = new Set(['composer', 'bridge', 'sdk'])

// end는 단어가 끝나는 위치(before.length + word.length)
type Occurrence = { word: string; end: number; before: string; after: string }

const occurrences = (pattern: RegExp, prompt: string): Occurrence[] =>
  [...prompt.matchAll(pattern)].map(match => {
    const start = match.index ?? 0
    const end = start + match[0].length
    return { word: match[0], end, before: prompt.slice(0, start), after: prompt.slice(end) }
  })

const isNegated = ({ before, after }: Occurrence) =>
  NEGATED_TAIL.test(after) || NEGATED_HEAD.test(before)

// 단어에 지시가 바로 붙었는지 본다: '푸시해줘', '푸시 ㄱ', 'please push'
const hasOwnOrder = ({ word, before, after }: Occurrence) =>
  ORDER_TAIL.test(after) ||
  (ENGLISH_WORD.test(word) && ENGLISH_LEAD.test(before) && !HANGUL.test(after) && !ENGLISH_NOUN_TAIL.test(after))

// 'commit and push', '커밋하고 푸시'처럼 지시한 커밋 바로 뒤에 붙은 푸시도 지시다.
// 푸시 뒤에 말이 이어지면('커밋하고 푸시하는 법') 언급일 수 있으므로 문장이 끝나거나 영어 명령문이 이어질 때만 본다.
const followsOrderedCommit = ({ word, before, after }: Occurrence) => {
  const prompt = before + word + after
  const commit = occurrences(COMMIT_WORD, prompt)
    .filter(one => one.end <= before.length)
    .at(-1)
  if (commit === undefined || !COMMIT_THEN_GAP.test(prompt.slice(commit.end, before.length)) || !hasOwnOrder(commit)) {
    return false
  }

  return SENTENCE_END.test(after) || (ENGLISH_WORD.test(word) && !HANGUL.test(after) && !ENGLISH_NOUN_TAIL.test(after))
}

const isOrderedAt = (at: Occurrence): boolean => !isQuestion(at.after) && (hasOwnOrder(at) || followsOrderedCommit(at))

const isPushOrdered = (prompt: string): boolean => {
  if (BARE.test(prompt)) return true

  // 푸시를 지시하거나 금지한 곳 중 마지막 것을 따른다.
  // '푸시해줘. 아 잠깐 푸시는 하지 마'는 금지이고, '푸시하지 마. 아니 그냥 푸시해줘'는 지시다.
  const decided = occurrences(PUSH_WORD, prompt).filter(at => isNegated(at) || isOrderedAt(at)).at(-1)
  if (decided !== undefined) return !isNegated(decided)

  return occurrences(COMMIT_WORD, prompt).some(({ after }) => COMMIT_THEN_UPLOAD.test(after) && !isQuestion(after))
}

export const register: Register = on => {
  on('prompt.submit', async ($, e, next) => {
    // 백그라운드 작업 완료 알림은 사용자가 시킨 작업이 이어지는 것이므로 직전 지시를 그대로 둔다.
    if (e.origin.kind === 'task-notification') return next(e)

    // 사용자가 직접 입력한 메시지만 지시로 인정한다. 예약 작업, 다른 세션이나 에이전트의 메시지는 직전 지시를 지운다.
    const isTyped = !e.isMeta && !e.command && USER_ORIGINS.has(e.origin.kind)
    await update($, lastPrompt, () => (isTyped ? e.text : ''))

    return next(e)
  }).catch(($, e, next) => next(e))

  on('tool.call', { tool: 'Bash' }, async ($, e, next) => {
    // 실제로 실행되는 git push만 본다. grep "git push"나 커밋 메시지 속 글자는 명령이 아니다.
    const isPush = findGitCalls(e.command).some(call => call.subcommand === 'push')
    if (!isPush || isPushOrdered(await read($, lastPrompt))) return next(e)

    return {
      deny: 'git-guard: 가장 최근 사용자 메시지에 명시적인 푸시 지시가 없어서 git push를 차단했습니다. 사용자에게 "푸시해줘"처럼 직접 지시해 달라고 요청하세요.',
    }
  }).catch(($, e, next) => (next.called ? next(e) : { deny: `${$.plugin.name}: 가드 실행에 실패했습니다.` }))
}
