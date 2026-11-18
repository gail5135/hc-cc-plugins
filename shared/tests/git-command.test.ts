import { describe, expect, test } from 'claude-code/testing'
import { findGitCalls } from '../git-command'

const subcommands = (command: string) => findGitCalls(command).map(call => call.subcommand)

const FOUND: [command: string, subcommands: string[]][] = [
  // 기본
  ['git commit -m x', ['commit']],
  ['git add . && git commit -m a && git push', ['add', 'commit', 'push']],
  ['git status; git log --grep commit', ['status', 'log']],
  ['git commit-tree HEAD^{tree}', ['commit-tree']],
  ['git stash push', ['stash']],

  // 전역 옵션과 값
  ['git -C /repo -c user.name=x --no-pager commit -m x', ['commit']],
  ['git --git-dir .git --work-tree . push', ['push']],
  ['git -C "/tmp/My Repo" commit -m x', ['commit']],
  ["git -C '/tmp/My Repo' push", ['push']],

  // git 단어의 여러 모양과 자리
  ['/usr/bin/git push', ['push']],
  ['"git" push', ['push']],
  ['sudo git push', ['push']],
  ['FOO=1 git push', ['push']],
  ['xargs git push', ['push']],
  ['git \\\n  commit -m x', ['commit']],
  ['(cd repo && git push)', ['push']],
  ['{ git push; }', ['push']],
  ['if git diff --quiet; then git commit -m x; fi', ['diff', 'commit']],
  ['git submodule foreach git push', ['submodule', 'push']],
  ["find . -name '*.md' -exec git add {} \\;", ['add']],

  // 따옴표, heredoc, 주석 안의 글자는 명령이 아니다
  ['grep -rn "git push" docs', []],
  ["echo 'git commit -m x'", []],
  ['echo "a \\"git push\\" b"', []],
  ["echo $'git push'", []],
  ['git commit -m "docs: git push 설명"', ['commit']],
  ["git commit -F - <<'EOF'\nfix: git push 설명\nEOF", ['commit']],
  ["git commit -m \"$(cat <<'EOF'\nfix: git push 설명\nEOF\n)\"", ['commit']],
  ["gh pr create --body \"$(cat <<'EOF'\n- git commit 감지 수정\nEOF\n)\"", []],
  ["cat <<'EOF' > notes.md\ngit push\nEOF\ngit status", ['status']],
  ['git add . # git push는 나중에', ['add']],
  ['(( x = 1 << 2 ))\ngit push', ['push']],

  // 실제로 실행되는 글자는 안까지 찾는다
  ['bash -c "git push"', ['push']],
  ["sh -lc 'git commit -m x'", ['commit']],
  ['bash -o pipefail -c "git push"', ['push']],
  ['echo "$(git push)"', ['push']],
  ['echo `git push`', ['push']],
  ['diff <(git show HEAD:a) a', ['show']],
  ['eval "git push origin main"', ['push']],
  ["bash <<'EOF'\ngit push\nEOF", ['push']],
  ['bash <<< "git push"', ['push']],
  ['cat <<EOF\n$(git push)\nEOF', ['push']],
  ['git rebase -x "git commit --amend --no-edit" main', ['rebase', 'commit']],
]

describe('실제로 실행되는 git 호출만 찾는다', () => {
  for (const [command, expected] of FOUND) {
    test(JSON.stringify(command), () => {
      expect(subcommands(command)).toEqual(expected)
    })
  }
})

test('맨 바깥 명령의 git에는 글자를 끼워 넣을 자리와 경로, 인자를 준다', () => {
  const command = 'cd repo && git -C "/tmp/My Repo" commit -m x'
  const [, call] = findGitCalls(`git status; ${command}`)

  expect(call?.dir).toBe('/tmp/My Repo')
  expect(call?.args).toEqual(['-m', 'x'])
  expect(`git status; ${command}`.slice(0, call?.edit?.gitEnd)).toBe('git status; cd repo && git')
  expect(`git status; ${command}`.slice(0, call?.edit?.subcommandEnd)).toBe(
    'git status; cd repo && git -C "/tmp/My Repo" commit',
  )
})

test('다른 셸이나 $(…) 안, 다른 git의 인자인 호출에는 끼워 넣을 자리를 주지 않는다', () => {
  for (const command of ['bash -c "git commit -m x"', 'echo "$(git commit -m x)"', 'git submodule foreach git commit -m x']) {
    const commit = findGitCalls(command).find(call => call.subcommand === 'commit')

    expect(commit).toBeDefined()
    expect(commit?.edit).toBeUndefined()
  }
})

test('-C를 여러 번 주면 git처럼 경로를 이어 붙인다', () => {
  expect(findGitCalls('git -C a -C b commit')[0]?.dir).toBe('a/b')
  expect(findGitCalls('git -C a -C /abs commit')[0]?.dir).toBe('/abs')
})

test('인자는 따옴표를 벗긴 값이고, 빈 따옴표도 인자 하나다', () => {
  expect(findGitCalls(`git commit --trailer 'Contact: x' -m "a b" -m ""`)[0]?.args).toEqual([
    '--trailer',
    'Contact: x',
    '-m',
    'a b',
    '-m',
    '',
  ])
})
