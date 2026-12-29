import { LIMITS, each, say, type Fields } from './shape.js'

// The model is asked for JSON and asked to mean it. Both are unreliable, so what comes back is read strictly:
// anything that is not a note is answered with nothing written, rather than a note guessed at.

// A model that answers as asked may still wrap it, and a model that did not answer as asked has nothing here
// to read either way.
const unwrap = (raw: string): string => raw.replace(/```(?:json)?/gi, '').replace(/```/g, '').replace(/<think>[\s\S]*?<\/think>/gi, '')

function object(raw: string): Record<string, unknown> | null {
  const start = raw.indexOf('{')
  const end = raw.lastIndexOf('}')
  if (start < 0 || end <= start) return null
  try {
    const parsed: unknown = JSON.parse(raw.slice(start, end + 1))
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null
    return parsed as Record<string, unknown>
  } catch {
    return null
  }
}

// What the model said it had nothing to write about is as much an answer as a note, and both mean the same
// thing here: write nothing.
function skipped(value: unknown): boolean {
  if (value === true) return true
  return typeof value === 'string' && ['true', 'yes', 'y', 'skip'].includes(value.trim().toLowerCase())
}

// A turn whose answer was empty, unreadable, or not a note at all has no note. So does a turn whose every
// field came back empty, which is the model having nothing to say.
export function answer(raw: string): Fields | null {
  const parsed = object(unwrap(raw))
  if (!parsed || skipped(parsed.skip)) return null
  const fields: Fields = {
    title: say(parsed.title, LIMITS.title),
    scenario: say(parsed.scenario, LIMITS.scenario),
    problems: each(parsed.problems, LIMITS.items, LIMITS.item),
    solution: say(parsed.solution, LIMITS.body),
    result: say(parsed.result, LIMITS.result),
    evidence: each(parsed.evidence, LIMITS.items, LIMITS.item)
  }
  const said = [fields.title, fields.scenario, fields.result, fields.solution].some((field) => field)
  return said || fields.problems.length || fields.evidence.length ? fields : null
}