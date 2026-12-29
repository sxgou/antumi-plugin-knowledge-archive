import { describe, expect, it } from 'vitest'
import { answer } from './answer.js'

describe('what the model said is read as a note', () => {
  it('reads the fields it was asked for', () => {
    const fields = answer(JSON.stringify({
      title: '修登录',
      scenario: '调试一个代理接口。',
      problems: ['响应时快时慢。'],
      solution: '把上游调用改成串行。',
      result: '稳定了。',
      evidence: ['命令行里搜 calls 的正则。']
    }))
    expect(fields).toEqual({
      title: '修登录',
      scenario: '调试一个代理接口。',
      problems: ['响应时快时慢。'],
      solution: '把上游调用改成串行。',
      result: '稳定了。',
      evidence: ['命令行里搜 calls 的正则。']
    })
  })

  it('reads a note a model wrapped in a code block, or in a thought', () => {
    const wrapped = '```json\n{"title":"修登录","result":"稳定了。"}\n```'
    const thought = '<think>先想想</think>\n{"title":"修登录","result":"稳定了。"}'
    for (const raw of [wrapped, thought]) expect(answer(raw)?.result).toBe('稳定了。')
  })

  it('takes one line and clips what is too long, so a note stays a note', () => {
    const fields = answer(JSON.stringify({ title: '标'.repeat(80), result: '果'.repeat(300) }))
    expect(fields?.title).toHaveLength(40 + 1)
    expect(fields?.result?.length).toBe(120 + 1)
  })

  it('hides a key the model was told not to write, if it wrote one anyway', () => {
    const fields = answer(JSON.stringify({ title: 'sk-abcdefghijklmnopqrstuvwxyz', result: '好' }))
    expect(fields?.title).toBe('[已隐藏]')
  })
})

describe('what the model said is not a note', () => {
  it('writes nothing when it had nothing to say', () => {
    const quiet = answer(JSON.stringify({ skip: true, reason: '只是打了个招呼' }))
    const empty = answer(JSON.stringify({ title: '', scenario: '', problems: [], solution: '', result: '', evidence: [] }))
    expect(quiet).toBe(null)
    expect(empty).toBe(null)
  })

  it('writes nothing when what came back is not a note at all', () => {
    for (const raw of ['', '抱歉，我无法完成。', 'not json', '[]', '{"title":']) {
      expect(answer(raw), raw).toBe(null)
    }
  })

  it('writes nothing when a field said nothing worth reading', () => {
    expect(answer(JSON.stringify({ title: '   ', scenario: '', problems: [], solution: '', result: '', evidence: [] }))).toBe(null)
  })

  it('takes a skip in the many words a model may use to mean it', () => {
    for (const value of ['true', 'TRUE', 'yes', 'y', 'skip']) {
      expect(answer(JSON.stringify({ skip: value, reason: '没什么可记' })), value).toBe(null)
    }
  })
})