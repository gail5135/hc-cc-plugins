// Bash 명령에서 실제로 실행되는 git 호출을 찾는다. git-guard, commit-trailer처럼 git 명령을 다루는 mod가 같이 쓴다.
//
// 따옴표, heredoc 본문, 주석 안의 글자는 명령이 아니므로 건너뛴다. grep "git push"의 검색어나 커밋 메시지 속 글자가 여기에 든다.
// 반대로 $(…), `…`, <(…), bash -c '…', eval, 셸로 넘기는 heredoc, git rebase --exec의 글자는 실제로 실행되므로 안까지 찾는다.
// 그런 안쪽 호출은 글자를 끼워 넣으면 따옴표가 깨질 수 있어 edit을 주지 않는다.
// git 단어는 명령 자리가 아니어도 찾는다(sudo git push, xargs git push). 그래서 따옴표 없이 쓴 echo git push도 걸리지만 드물다.

export type GitCall = {
  // 전역 옵션(-C, -c, --no-pager…)을 건너뛴 하위 명령 단어. commit-tree는 commit이 아니다.
  subcommand: string
  // 하위 명령 뒤의 인자. 따옴표를 벗긴 값이다.
  args: string[]
  // -C로 준 경로. 여러 번이면 git처럼 앞 경로에 이어 붙인다.
  dir?: string
  // 명령 맨 바깥에서 실행되는 호출에만 있다. git 단어와 하위 명령 단어가 끝나는 위치로, 그 자리에 글자를 끼워 넣을 수 있다.
  edit?: { gitEnd: number; subcommandEnd: number }
}

// 따옴표를 벗긴 값과, 원래 명령에서 단어가 차지한 위치
type Word = { value: string; start: number; end: number }
// <<EOF로 연 heredoc. words는 그 heredoc을 받는 단순 명령의 단어들이다.
type Heredoc = { delimiter: string; stripsTabs: boolean; isQuoted: boolean; words: Word[] }
type Context = { isTop: boolean; calls: GitCall[] }

const SHELL = /^(?:.*\/)?(?:bash|sh|zsh|dash|ksh|ash)$/
// 셸이 다음 인자를 코드로 받는 옵션 묶음(-c, -lc, -ec…)
const SHELL_COMMAND_FLAG = /^-[a-z]*c[a-z]*$/i
const OPTION = /^[-+]/
// git 전역 옵션 중 값을 다음 단어로 받는 것
const VALUE_OPTIONS = new Set(['-C', '-c', '--git-dir', '--work-tree', '--namespace', '--super-prefix', '--config-env'])
// heredoc 구분자를 끝내는 글자
const DELIMITER_END = /[\s;&|<>()]/

const isGit = (value: string) => value === 'git' || value.endsWith('/git')

export const findGitCalls = (command: string): GitCall[] => {
  const calls: GitCall[] = []
  scan(command, 0, false, { isTop: true, calls })

  return calls
}

// 따로 떨어진 코드(bash -c의 인자, eval의 인자, 셸로 넘기는 heredoc 본문 등)에서 찾는다.
const scanCode = (code: string, context: Context) => {
  scan(code, 0, false, { ...context, isTop: false })
}

// git -C a -C b는 a/b에서 실행된다. 절대 경로가 오면 거기서 다시 시작한다.
const joinDirs = (dirs: string[]) => dirs.reduce((dir, next) => (dir === '' || next.startsWith('/') ? next : `${dir}/${next}`), '')

// git rebase -x/--exec의 명령은 git이 셸로 실행한다.
const execCommands = (args: string[]) =>
  args.flatMap((arg, index) => {
    const code = arg === '-x' || arg === '--exec' ? args[index + 1] : arg.startsWith('--exec=') ? arg.slice('--exec='.length) : undefined

    return code === undefined ? [] : [code]
  })

// words[gitIndex]가 git일 때 전역 옵션을 건너뛰어 하위 명령을 찾아 기록하고, 하위 명령의 자리를 돌려준다.
const readGitCall = (words: Word[], gitIndex: number, context: Context, isEditable: boolean) => {
  const dirs: string[] = []
  let index = gitIndex + 1
  while (index < words.length) {
    const value = words[index]?.value ?? ''
    if (!value.startsWith('-')) break

    const optionValue = words[index + 1]?.value
    if (value === '-C' && optionValue !== undefined) dirs.push(optionValue)
    index += VALUE_OPTIONS.has(value) ? 2 : 1
  }

  const git = words[gitIndex]
  const subcommand = words[index]
  if (git === undefined || subcommand === undefined) return undefined

  const args = words.slice(index + 1).map(one => one.value)
  context.calls.push({
    subcommand: subcommand.value,
    args,
    ...(dirs.length > 0 ? { dir: joinDirs(dirs) } : {}),
    ...(isEditable ? { edit: { gitEnd: git.end, subcommandEnd: subcommand.end } } : {}),
  })
  if (subcommand.value === 'rebase') {
    for (const code of execCommands(args)) scanCode(code, context)
  }

  return index
}

// bash -c '…', sh -lc "…"처럼 c가 든 짧은 옵션 뒤의 첫 인자가 셸이 실행할 코드다.
const shellCommand = (words: Word[], shellIndex: number) => {
  const flag = words.findIndex((one, index) => index > shellIndex && SHELL_COMMAND_FLAG.test(one.value))

  return flag === -1 ? undefined : words.slice(flag + 1).find(one => !OPTION.test(one.value))?.value
}

// 단순 명령 하나에서 git 호출과, 셸이 실행하는 문자열(bash -c, eval, 셸로 넘기는 here-string)을 찾는다.
// 글자를 끼워 넣어도 되는 것은 맨 바깥 명령의 첫 git뿐이다. 그 뒤의 git은 앞 명령의 인자일 수 있다(git submodule foreach git push).
const analyze = (words: Word[], hereStrings: Word[], context: Context) => {
  let isFirstGit = true
  for (let index = 0; index < words.length; index += 1) {
    const value = words[index]?.value ?? ''
    if (isGit(value)) {
      const subcommandIndex = readGitCall(words, index, context, context.isTop && isFirstGit)
      isFirstGit = false
      if (subcommandIndex !== undefined) index = subcommandIndex
    } else if (SHELL.test(value)) {
      const code = shellCommand(words, index)
      if (code !== undefined) scanCode(code, context)
      for (const one of hereStrings) scanCode(one.value, context)
    } else if (value === 'eval') {
      scanCode(
        words
          .slice(index + 1)
          .map(one => one.value)
          .join(' '),
        context,
      )
    }
  }
}

// `…`의 닫는 ` 위치. 없으면 글자 끝
const findBacktick = (text: string, from: number) => {
  let i = from
  while (i < text.length && text.charAt(i) !== '`') i += text.charAt(i) === '\\' ? 2 : 1

  return Math.min(i, text.length)
}

// ${…}의 닫는 } 위치. 없으면 글자 끝
const findBrace = (text: string, from: number) => {
  let depth = 1
  let i = from
  while (i < text.length) {
    const char = text.charAt(i)
    if (char === '\\') {
      i += 2
      continue
    }
    if (char === '{') depth += 1
    if (char === '}') depth -= 1
    if (depth === 0) return i
    i += 1
  }

  return text.length
}

// (( … ))의 마지막 ) 위치. 없으면 글자 끝
const findArithmeticEnd = (text: string, from: number) => {
  let depth = 0
  for (let i = from; i < text.length; i += 1) {
    if (text.charAt(i) === '(') depth += 1
    if (text.charAt(i) === ')') depth -= 1
    if (depth === 0) return i
  }

  return text.length
}

// $'…' 안을 읽어 add에 넘기고, 닫는 따옴표 다음 위치를 돌려준다.
const readAnsiC = (text: string, from: number, add: (chars: string) => void) => {
  let i = from
  while (i < text.length && text.charAt(i) !== "'") {
    if (text.charAt(i) === '\\') {
      add(text.charAt(i + 1))
      i += 2
    } else {
      add(text.charAt(i))
      i += 1
    }
  }

  return i + 1
}

// 큰따옴표 안을 읽어 add에 넘기고 closing 다음 위치를 돌려준다. closing이 없으면 끝까지 읽는다(따옴표 없는 구분자의 heredoc 본문).
// 그 안의 $(…)와 `…`는 실행되므로 안을 코드로 찾는다.
const readDouble = (text: string, from: number, context: Context, add: (chars: string) => void, closing?: string) => {
  let i = from
  while (i < text.length) {
    const char = text.charAt(i)
    const next = text.charAt(i + 1)
    if (char === closing) return i + 1

    if (char === '\\') {
      // 큰따옴표 안에서 \는 $ ` " \ 줄바꿈 앞에서만 이스케이프다.
      if (next !== '\n') add('$`"\\'.includes(next) ? next : char + next)
      i += 2
    } else if (char === '$' && next === '(') {
      const close = scan(text, i + 2, true, { ...context, isTop: false })
      add(text.slice(i, close + 1))
      i = close + 1
    } else if (char === '`') {
      const close = findBacktick(text, i + 1)
      scanCode(text.slice(i + 1, close), context)
      add(text.slice(i, close + 1))
      i = close + 1
    } else {
      add(char)
      i += 1
    }
  }

  return text.length
}

// << 뒤의 구분자를 읽는다. 일부라도 따옴표나 \로 감쌌으면 본문을 글자 그대로 둔다.
const readDelimiter = (text: string, from: number) => {
  let i = from
  while (text.charAt(i) === ' ' || text.charAt(i) === '\t') i += 1

  let delimiter = ''
  let isQuoted = false
  while (i < text.length && !DELIMITER_END.test(text.charAt(i))) {
    const char = text.charAt(i)
    if (char === "'" || char === '"') {
      const close = text.indexOf(char, i + 1)
      const end = close === -1 ? text.length : close
      delimiter += text.slice(i + 1, end)
      isQuoted = true
      i = end + 1
    } else if (char === '\\') {
      delimiter += text.charAt(i + 1)
      isQuoted = true
      i += 2
    } else {
      delimiter += char
      i += 1
    }
  }

  return delimiter === '' ? undefined : { delimiter, isQuoted, end: i }
}

// 줄이 끝난 뒤에 오는 heredoc 본문들을 차례로 읽고, 마지막 구분자 줄 다음 위치를 돌려준다.
const readHeredocs = (text: string, from: number, heredocs: Heredoc[], context: Context) => {
  let i = from
  for (const heredoc of heredocs) {
    const start = i
    let end = text.length
    while (i < text.length) {
      const newline = text.indexOf('\n', i)
      const line = text.slice(i, newline === -1 ? text.length : newline)
      const isDelimiter = (heredoc.stripsTabs ? line.replace(/^\t+/, '') : line) === heredoc.delimiter
      if (isDelimiter) end = i
      i = newline === -1 ? text.length : newline + 1
      if (isDelimiter) break
    }

    const body = text.slice(start, end)
    // 셸에 넘기는 본문은 코드다. 그 밖의 본문도 구분자에 따옴표가 없으면 $(…)와 `…`는 실행된다.
    if (heredoc.words.some(one => SHELL.test(one.value))) scanCode(body, context)
    else if (!heredoc.isQuoted) readDouble(body, 0, context, () => undefined)
  }

  return i
}

// text[from..]를 셸 코드로 읽어 git 호출을 context.calls에 모은다.
// untilParen이면 $(…) 안이라 짝이 없는 )에서 멈추고 그 위치를 돌려준다. 그 밖에는 글자 끝을 돌려준다.
const scan = (text: string, from: number, untilParen: boolean, context: Context): number => {
  let words: Word[] = []
  let hereStrings: Word[] = []
  let heredocs: Heredoc[] = []
  let word: Word | undefined
  let isHereStringNext = false
  let depth = 0
  let i = from

  const add = (chars: string, at: number) => {
    word ??= { value: '', start: at, end: at }
    word.value += chars
  }
  const endWord = () => {
    if (word === undefined) return

    word.end = Math.min(i, text.length)
    if (isHereStringNext) hereStrings.push(word)
    else words.push(word)
    isHereStringNext = false
    word = undefined
  }
  const endCommand = () => {
    endWord()
    analyze(words, hereStrings, context)
    words = []
    hereStrings = []
  }
  // $(…), <(…), >(…) 안을 코드로 읽고, 그 글자는 지금 단어에 붙인다.
  const substitute = () => {
    const close = scan(text, i + 2, true, { ...context, isTop: false })
    add(text.slice(i, close + 1), i)
    i = close + 1
  }

  while (i < text.length) {
    const char = text.charAt(i)
    const next = text.charAt(i + 1)

    if (char === '#' && word === undefined) {
      // 단어가 # 로 시작하면 줄 끝까지 주석이다.
      const newline = text.indexOf('\n', i)
      i = newline === -1 ? text.length : newline
    } else if (char === ' ' || char === '\t') {
      endWord()
      i += 1
    } else if (char === '\n') {
      endCommand()
      i = readHeredocs(text, i + 1, heredocs, context)
      heredocs = []
    } else if (char === '\\') {
      // 줄 이음은 지우고, 그 밖에는 다음 글자를 그대로 쓴다.
      if (next !== '\n') add(next, i)
      i += 2
    } else if (char === "'") {
      const close = text.indexOf("'", i + 1)
      const end = close === -1 ? text.length : close
      add(text.slice(i + 1, end), i)
      i = end + 1
    } else if (char === '"' || (char === '$' && next === '"')) {
      // 빈 따옴표("")도 인자 하나다.
      const start = i
      add('', start)
      i = readDouble(text, i + (char === '"' ? 1 : 2), context, chars => add(chars, start), '"')
    } else if (char === '$' && next === "'") {
      const start = i
      add('', start)
      i = readAnsiC(text, i + 2, chars => add(chars, start))
    } else if (char === '(' && next === '(' && word === undefined) {
      // (( … )) 산술식. 안의 <<는 heredoc이 아니라 시프트 연산이다.
      const close = findArithmeticEnd(text, i)
      add(text.slice(i, close + 1), i)
      i = close + 1
    } else if (char === '`') {
      const close = findBacktick(text, i + 1)
      scanCode(text.slice(i + 1, close), context)
      add(text.slice(i, close + 1), i)
      i = close + 1
    } else if ((char === '$' || char === '<' || char === '>') && next === '(') {
      substitute()
    } else if (char === '$' && next === '{') {
      const close = findBrace(text, i + 2)
      add(text.slice(i, close + 1), i)
      i = close + 1
    } else if (text.startsWith('<<<', i)) {
      // here-string. 셸에 넘기면 코드다(analyze).
      endWord()
      isHereStringNext = true
      i += 3
    } else if (text.startsWith('<<', i)) {
      endWord()
      const stripsTabs = text.charAt(i + 2) === '-'
      const read = readDelimiter(text, i + (stripsTabs ? 3 : 2))
      if (read !== undefined) {
        heredocs.push({ delimiter: read.delimiter, isQuoted: read.isQuoted, stripsTabs, words })
      }
      i = read?.end ?? i + 2
    } else if (((char === '<' || char === '>') && next === '&') || (char === '&' && next === '>')) {
      // >&2, &>file 같은 리디렉션은 명령을 끊지 않는다.
      endWord()
      i += 2
    } else if (char === '<' || char === '>') {
      endWord()
      i += 1
    } else if (char === ';' || char === '&' || char === '|') {
      endCommand()
      i += 1
    } else if (char === '(') {
      endCommand()
      depth += 1
      i += 1
    } else if (char === ')') {
      endCommand()
      if (untilParen && depth === 0) return i
      depth = Math.max(0, depth - 1)
      i += 1
    } else {
      add(char, i)
      i += 1
    }
  }

  endCommand()

  return text.length
}
