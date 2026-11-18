// 모델 id를 사람이 읽는 이름으로 바꾼다. 형식을 모르면 undefined.
//   claude-opus-5-5[1m] → Opus 5.5
//   claude-sonnet-4-20250514 → Sonnet 4 (날짜를 부 버전으로 읽지 않는다)
//   us.anthropic.claude-opus-4-1-20250805-v1:0, claude-opus-4-1@20250805 → Opus 4.1
export const modelLabel = (model: string) => {
  const match = /(?:^|\.)claude-([a-z]+)-(\d+)(?:-(\d{1,2}))?(?=$|[-@:[])/.exec(model)
  if (!match) return undefined

  const [, family = '', major = '', minor] = match
  const name = `${family.charAt(0).toUpperCase()}${family.slice(1)} ${major}`

  return minor === undefined ? name : `${name}.${minor}`
}
