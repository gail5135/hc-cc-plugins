# hc-cc-plugins

어느 환경에서든 이 플러그인 하나만 설치하면 원하는 Claude Code 환경을 갖출 수 있게 만든 개인용 플러그인입니다. 채팅 옆에 필요한 정보를 띄우고, 실수하기 쉬운 작업을 막아 줍니다.

## 구조

```
.claude-plugin/
  plugin.json        플러그인 정보
  marketplace.json   이 저장소를 마켓플레이스로 등록할 때 쓰는 목록 (플러그인 1개)
hooks/
  hooks.json         hooks 모듈 지정
  register.ts        모든 mod를 등록하는 진입 모듈
mods/<이름>/         mod별 코드와 테스트
shared/              여러 mod가 같이 쓰는 코드와 테스트
types/index.d.ts     mod가 쓰는 상태($.state)의 타입
skills/  agents/  commands/   스킬, 서브에이전트, 슬래시 커맨드 (추가할 때 만듦)
```

- 플러그인 하나에는 hooks 모듈을 하나만 둘 수 있습니다. 그래서 각 mod는 `register`를 내보내고, `hooks/register.ts`가 이를 차례로 부릅니다.
- matcher 없는 같은 이벤트(`turn.step` 등)는 플러그인마다 한 번만 걸 수 있습니다. 여러 mod가 같은 이벤트를 써야 하면, 각 mod는 처리 함수를 `function` 선언으로 내보내고 `hooks/register.ts`에서 훅 하나로 묶습니다.
- `prompt.compose`도 같은 이유로 `hooks/register.ts`에서 한 번만 걸고, 시스템 프롬프트에 규칙을 붙이는 mod는 `section`을 내보내 그 목록에 넣습니다.
- 상태 키는 모두 `plugin: 'hc-cc-plugins'` 아래에 둡니다. mod끼리 키 이름이 겹치지 않게 하고, 새 키는 `types/index.d.ts`에 선언합니다.
- git 명령을 다루는 mod는 `shared/git-command.ts`의 `findGitCalls`로 실제로 실행되는 git 호출을 찾습니다. 명령 글자를 정규식으로 직접 훑으면 따옴표나 heredoc 안의 글자까지 명령으로 봅니다.
- 엔진은 mod가 어떤 상태를 읽고 쓰는지 소스에서 찾아냅니다. 그래서 `read`, `update`에는 atom을 직접 넘겨야 하고, atom을 인자로 받는 공용 함수를 만들면 모듈이 로드되지 않습니다.

## Mods

| Mod | 적용 범위 | 역할 |
|---|---|---|
| [`usage-panel`](mods/usage-panel) | 모든 프로젝트 | 사용량, subagent, 질문 로그를 패널에 표시 |
| [`git-guard`](mods/git-guard) | 모든 프로젝트 | 명시적인 지시가 없는 `git push` 차단 |
| [`commit-trailer`](mods/commit-trailer) | 모든 프로젝트 | Claude가 만드는 커밋에 모델, effort, 연락처 trailer 추가 |
| [`choice-table`](mods/choice-table) | 모든 프로젝트 | 선택지를 줄 때 의견, 위험도, 작업량을 담은 표로 답하게 함 |
| [`shell-summary`](mods/shell-summary) | 모든 프로젝트 | 셸 명령 호출을 무슨 작업인지 알려 주는 한 문장으로 접어서 표시 |

### usage-panel

세션이 시작되면 패널이 자동으로 열립니다. 닫은 뒤에는 `/usage-panel`로 다시 열 수 있습니다.

- 모델과 effort, 컨텍스트, 5시간·주간 한도, 비용
- Vite 개발 서버의 proxy preset(5173 포트)과 현재 브랜치. 브랜치는 주기적으로 읽지 않고, 세션 시작, `/usage-panel`, 메시지 입력, git이나 `gh pr checkout`을 실행한 뒤에만 다시 읽습니다.
- 실행 중이거나 끝난 subagent. 누르면 해당 화면으로 이동합니다.
- 질문 로그. 누르면 해당 질문 위치로 이동합니다.

#### 패널이 채팅 아래에 보일 때 (Windows 등)

패널은 Claude Code의 전체 화면 모드에서만 채팅 오른쪽에 붙습니다. 일반 화면 모드에서는 입력창 위, 대화 흐름 안에 표시됩니다. 여기서 전체 화면은 터미널 창을 최대화하는 것이 아니라 Claude Code가 화면을 그리는 방식을 말합니다. 맥에서는 대개 처음부터 켜져 있고, Windows에서는 꺼진 채로 시작하는 경우가 많습니다.

한 번만 실행하면 됩니다.

```
/tui fullscreen
```

Claude Code가 설정을 저장하고 전체 화면 모드로 다시 시작한 뒤 세션을 이어갑니다. 다음 세션부터도 계속 이 모드로 시작합니다. 오른쪽에 붙으려면 터미널 폭이 110칸 이상이어야 합니다.

- 일반 화면 모드로 처음 시작하면 패널이 이 내용을 토스트로 한 번 알려줍니다. 그 뒤로는 `/usage-panel`을 실행할 때만 응답에 한 줄로 다시 알려줍니다.
- 일반 화면을 직접 골랐다면 알리지 않습니다. 설정의 `"tui": "default"`, `CLAUDE_CODE_NO_FLICKER=0`, `CLAUDE_CODE_DISABLE_ALTERNATE_SCREEN=1` 중 하나가 있으면 직접 고른 것으로 봅니다.
- 일반 화면으로 되돌리려면 `/tui classic`을 실행합니다.

### git-guard

가장 최근에 직접 입력한 메시지에 "푸시해줘", "커밋하고 푸시해줘" 같은 지시가 있어야 `git push`를 허용합니다. `git commit`은 막지 않습니다.

- "커밋해줘"만으로는 푸시할 수 없습니다.
- `푸시`, `푸쉬`, `push` 바로 뒤에 하/해/합이 오면 어미와 상관없이 지시로 봅니다. 그래서 "합시다", "하죠", "하셈", "해주세요" 모두 통과합니다.
  - "할"은 "할래", "할게", "할 것"일 때만 지시로 봅니다. "푸시할 브랜치", "푸시할 때"는 언급입니다.
  - "하는", "해서", "해야", "하기", "하려", "하다가", "한", "했"처럼 언급에 쓰는 형태는 지시로 보지 않습니다.
  - 사이에 조사가 둘까지("푸시까지만 해줘") 오거나 "좀", "한 번", "다시"가 끼어도 됩니다.
- "ㄱ", "고", "가자", "쳐", "남겨", "날려", "만들어", "부탁", "진행"도 지시로 봅니다. 예: "푸시 ㄱ", "푸시 날려줘"
- 푸시가 든 문장이 `?`로 끝나면 질문으로 보고 차단합니다.
  - 단 "해줄래?", "해 줄 수 있어?", "해주시겠어요?" 같은 부탁은 지시로 봅니다.
- "하지 마", "하지 않고", "하지는 마", "말고", "할 필요 없어", "don't" 같은 부정이 붙으면 차단합니다. "커밋하고 푸시는 하지 마"는 푸시를 막습니다.
- "커밋하고 푸시", "commit and push"처럼 지시한 커밋 바로 뒤에 붙은 푸시도 지시로 봅니다. "커밋하고 푸시하는 법"처럼 뒤에 말이 이어지면 언급으로 봅니다.
- "올려줘"는 "커밋하고 올려줘"처럼 커밋 뒤에 이어질 때만 푸시 지시로 봅니다. "버전 올려줘"는 푸시가 아닙니다.
- 영어는 "please push"처럼 문장 맨 앞에 오는 명령문도 지시로 봅니다. 단 "push notifications", "push failed"처럼 명사로 쓰였으면 지시가 아닙니다.
- 알림, 예약 작업, 다른 에이전트의 메시지는 지시로 보지 않습니다.
  - 예약 작업이나 다른 세션의 메시지가 오면 직전에 입력한 지시도 지웁니다. 백그라운드 작업 완료 알림은 시킨 작업이 이어지는 것이라 지시를 그대로 둡니다.
- `?` 없이 쓴 질문("푸시하면 어떻게 돼")은 통과합니다.
- 명령에서 실제로 실행되는 `git push`만 봅니다.
  - 따옴표, heredoc, 주석 안의 글자는 명령이 아닙니다. `grep "git push"`, 커밋 메시지, PR 본문에 그 글자가 있어도 막지 않습니다.
  - `$(…)`, `` `…` ``, `bash -c '…'`, `eval`, 셸로 넘기는 heredoc, `git rebase -x`처럼 실제로 실행되는 글자는 안까지 봅니다.
  - `-C "공백 든 경로"`처럼 따옴표로 감싼 옵션 값도 읽습니다.
  - 하위 명령이 정확히 `push`일 때만 봅니다. `git stash push`는 아닙니다.

### commit-trailer

Claude가 Bash로 실행하는 `git commit`에 `--trailer`를 붙여 커밋 메시지 끝에 다음 두 줄을 남깁니다.

```
Coworked-By: Claude Opus 5.5 (high)
Contact: 홍길동 (gildong@example.com)
```

- 모델과 effort는 커밋을 실행한 루프의 마지막 모델 요청에서 읽습니다. subagent가 커밋하면 그 subagent의 값이 들어갑니다.
  - 모델을 아직 요청하지 않았다면 세션 모델과 `CLAUDE_EFFORT`를 씁니다. effort를 알 수 없으면 괄호를 생략합니다.
- 연락처는 커밋할 저장소의 `git config user.name`, `user.email`입니다. `git -C <경로> commit`이면 그 경로에서 읽고, 둘 다 비어 있으면 `Contact` 줄을 생략합니다.
- 명령에 같은 키의 `--trailer`를 이미 적었으면 그 줄은 붙이지 않습니다. 메시지 파일(`-F`)이나 amend로 이미 들어 있는 같은 줄은 git이 건너뜁니다.
- 사용자가 터미널에서 직접 하는 커밋에는 붙지 않습니다.
- 맨 바깥에서 실행되는 커밋에만 붙입니다. 따옴표나 heredoc 안의 `git commit` 글자는 그대로 둡니다. `bash -c '…'`처럼 다른 셸 안에서 하는 커밋은 글자를 끼워 넣으면 따옴표가 깨질 수 있어 건드리지 않습니다.
- Claude Code가 기본으로 붙이는 `Co-Authored-By` 줄을 없애려면 `~/.claude/settings.json`에 다음 설정을 넣습니다.

  ```json
  { "attribution": { "commit": "" } }
  ```

### choice-table

시스템 프롬프트 끝에 규칙을 하나 덧붙입니다. Claude가 고를 선택지를 줄 때 `1.`, `1)` 같은 목록 대신 항상 표로 답하게 하는 규칙입니다.

기본 열 (항상 넣음)

| 열 | 내용 |
|---|---|
| 선택지 | 짧은 이름. 추천하는 선택지에 ⭐ |
| 의견 | 그 선택지에 대한 Claude의 판단과 이유 |
| 위험도 | 낮음/중간/높음과 짧은 이유 |
| 작업량 | 작음/중간/큼과 무엇이 드는지 |

추가 열 (해당할 때만 넣음)

| 열 | 넣는 경우 |
|---|---|
| 되돌리기 | 쉬움/보통/어려움. 되돌리기 어려운 선택지(데이터 삭제, 배포, 외부 공개, 마이그레이션 등)가 섞여 있을 때 |
| 영향 범위 | 선택지마다 건드리는 파일, 모듈, 사용자가 다를 때 |
| 장점 / 단점 | 선택지가 비슷해서 의견 한 칸으로는 차이가 안 보일 때. 의견 열을 둘로 나눔 |
| 선행 조건 | 고르기 전에 필요한 라이브러리, 권한, 다른 작업이 있을 때 |
| 유지보수 부담 | 만든 뒤에도 계속 관리해야 하는 선택지가 섞여 있을 때 |

- 표 아래에는 무엇을 추천하는지 한두 줄로 씁니다.
- 차례대로 할 작업 단계나 답이 하나뿐인 설명은 평소처럼 씁니다.
- `AskUserQuestion` 대화창으로 물을 때는 본문이 가려질 수 있어서, 각 선택지 설명에 의견, 위험도, 작업량을 짧게 넣습니다.
- 규칙은 고정된 문구라 프롬프트 캐시를 깨지 않습니다. 열을 바꾸려면 `mods/choice-table/register.ts`의 `RULE`을 고칩니다.

### shell-summary

터미널에서 Bash, PowerShell 호출 줄을 명령어 대신 그 명령이 하는 작업을 설명하는 한 문장으로 보여 줍니다.

```
● 작업 트리에서 바뀐 파일을 확인합니다 실행 중 ▸
✓ 단위 테스트를 실행합니다 ▸
✗ 패키지 의존성을 설치합니다 ▸
```

- 문장은 Claude가 셸 도구를 부를 때 쓰는 `description`입니다. 시스템 프롬프트에 규칙을 붙여서, 이 문장을 명령어나 플래그가 아닌 작업의 목적을 담은 한국어 한 문장으로 쓰게 합니다.
- `description`이 없으면 `npm 명령을 실행합니다`처럼 명령의 첫 단어로 문장을 만듭니다.
- 성공한 결과는 접어서 숨기고, 실패한 결과는 바로 보이게 둡니다.
- 엔진은 끝난 읽기, 검색 명령을 `Ran 3 shell commands` 같은 한 줄로 접습니다. 셸 호출이 든 묶음은 접지 않고 호출마다 한 줄씩 남겨서, 이전에 한 작업을 계속 볼 수 있게 합니다. 묶음 안의 셸이 아닌 호출은 `Read /repo/a.ts`처럼 도구 이름과 대상만 흐리게 적습니다.
- 묶음 안의 요약 문장은 링크로 그려집니다. fullscreen 터미널에서 링크를 클릭하면 그 호출만 펼쳐서 명령어와 출력(끝의 30줄)을 보여 주고, 다시 클릭하면 접습니다. 엔진은 원래 묶음 전체를 한꺼번에 펼치기 때문에, 이 mod는 엔진의 묶음 펼침을 따르지 않습니다. 링크 주소(`https://shell-summary.invalid/…`)는 클릭을 받기 위한 가짜 주소입니다.
- 요약 줄을 클릭하거나 ctrl+o(전체 기록 보기)를 누르면 펼쳐집니다. 펼쳐도 요약 줄은 제목으로 남고, 그 아래에 명령어 전체와 출력이 붙습니다. 접힌 줄에는 `▸`, 펼친 줄에는 `▾`가 붙습니다.

## 설치

GitHub 저장소를 마켓플레이스로 등록한 뒤 플러그인을 설치합니다.

```sh
claude plugin marketplace add gail5135/hc-cc-plugins
claude plugin install hc-cc-plugins@hc-cc-plugins
```

설치한 뒤 Claude Code를 재시작하거나 `/reload-plugins`를 실행합니다.

### 갱신

`.claude-plugin/plugin.json`의 `version`을 올린 커밋이 원격에 push되어 있어야 새 버전으로 받습니다. `/plugin` 화면에서 업데이트하거나 다음 명령을 실행한 뒤, 재시작하거나 `/reload-plugins`를 실행합니다.

```sh
claude plugin marketplace update hc-cc-plugins
claude plugin update hc-cc-plugins@hc-cc-plugins
```

### 로컬 폴더로 등록했던 경우

예전 안내대로 `~/.claude/hc-cc-plugins` 폴더를 마켓플레이스로 등록했다면, 마켓플레이스를 갱신해도 원격의 변경을 받아 오지 않습니다. 지우고 GitHub 저장소로 다시 등록합니다.

```sh
claude plugin uninstall hc-cc-plugins@hc-cc-plugins
claude plugin marketplace remove hc-cc-plugins
claude plugin marketplace add gail5135/hc-cc-plugins
claude plugin install hc-cc-plugins@hc-cc-plugins
```

## 개발

```sh
claude plugin validate .      # 플러그인과 마켓플레이스 검증
claude plugin test .          # 모든 mod 테스트 (mod를 모두 올린 상태로 실행)
npx -p typescript tsc -p .    # 타입 검사 (테스트 파일 포함)
```
