import { describe, expect, it } from 'vitest'
import { LIMITS, each, month, say, stamp } from './shape.js'

const at = new Date(2026, 11, 29, 14, 5).getTime()

describe('say', () => {
  it('hides a key wherever it was pasted from', () => {
    expect(say('export AKIAIOSFODNN7EXAMPLE and sk-abcdefghijklmnopqrstuvwxyz', LIMITS.item)).toBe(
      'export [已隐藏] and [已隐藏]'
    )
  })

  it('hides a private key whole, and not a half of one', () => {
    const held = '-----BEGIN OPENSSH PRIVATE KEY-----\nblob\n-----END OPENSSH PRIVATE KEY-----'
    expect(say(held, LIMITS.body)).toBe('[已隐藏]')
  })

  it('takes one line and clips what is too long', () => {
    expect(say('  a\n\nb  ', LIMITS.item)).toBe('a b')
    // The end of a message is where its point is, so what is cut is the beginning, and it says so.
    expect(say('x'.repeat(LIMITS.item + 5), LIMITS.item)).toBe(`…${'x'.repeat(LIMITS.item)}`)
  })

  it('turns anything that is not text into nothing', () => {
    for (const value of [undefined, null, 1, true, {}, []]) expect(say(value, LIMITS.item)).toBe('')
  })
})

describe('each', () => {
  it('keeps the lines that say something, in order, once each', () => {
    expect(each(['a', ' a ', '', 'b', 'a'], LIMITS.items, LIMITS.item)).toEqual(['a', 'b'])
  })

  it('stops at the limit', () => {
    const many = Array.from({ length: LIMITS.items + 3 }, (_, index) => `line ${index}`)
    expect(each(many, LIMITS.items, LIMITS.item)).toHaveLength(LIMITS.items)
  })

  it('turns anything that is not a list into nothing', () => {
    for (const value of [undefined, null, 'a', 1, {}]) expect(each(value, LIMITS.items, LIMITS.item)).toEqual([])
  })
})

describe('stamp and month', () => {
  it('reads the day and the month in local time', () => {
    expect(stamp(at)).toBe('2026-12-29 14:05')
    expect(month(at)).toBe('2026-12')
  })
})