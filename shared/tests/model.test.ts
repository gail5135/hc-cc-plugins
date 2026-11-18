import { expect, test } from 'claude-code/testing'
import { modelLabel } from '../model'

const MODELS: [model: string, label: string | undefined][] = [
  ['claude-opus-5-5', 'Opus 5.5'],
  ['claude-opus-5-5[1m]', 'Opus 5.5'],
  ['claude-fable-5-2', 'Fable 5.2'],
  ['claude-sonnet-4-20250514', 'Sonnet 4'],
  ['claude-opus-4-1-20250805', 'Opus 4.1'],
  ['claude-haiku-4-5-20251001', 'Haiku 4.5'],
  ['us.anthropic.claude-opus-4-1-20250805-v1:0', 'Opus 4.1'],
  ['claude-opus-4-1@20250805', 'Opus 4.1'],
  ['opus', undefined],
  ['gpt-5', undefined],
]

test('모델 id를 이름과 버전으로 바꾼다', () => {
  for (const [model, label] of MODELS) {
    expect(modelLabel(model)).toBe(label)
  }
})
