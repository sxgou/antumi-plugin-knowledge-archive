// The shape of both ends of a note: how much of a conversation may be asked about at once, and what a note is
// made of. A note is read later by someone who was not in the conversation, so a token pasted into a command
// line must not survive into it, and nothing in it may run to a page.

export type Fields = {
  title: string
  scenario: string
  problems: string[]
  solution: string
  result: string
  evidence: string[]
}

const HIDDEN = '[已隐藏]'

// What a key looks like, wherever it was pasted from.
const SECRETS = [
  /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g,
  /\bsk-[A-Za-z0-9_-]{20,}/g,
  /\bgh[pousr]_[A-Za-z0-9]{20,}/g,
  /\bgithub_pat_[A-Za-z0-9_]{20,}/g,
  /\bxox[abeoprs]-[A-Za-z0-9-]{10,}/g,
  /\bxapp-[A-Za-z0-9-]{10,}/g,
  /\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/g,
  /\bAIza[A-Za-z0-9_-]{30,}/g,
  /\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g
]

// A field is one line, so a control character or a stray newline would break that, and a run of whitespace is
// never meaningful in a summary.
const oneLine = (text: string): string => text.replace(/[\p{Cc}\p{Cf}]+/gu, ' ').replace(/\s+/g, ' ').trim()

// The end of a message is where its point is: a pasted log ends in its error, a question in its ask. So when a
// line runs too long the beginning goes, and what is left says so rather than looking whole.
export const clip = (text: string, max: number): string => (text.length > max ? `…${text.slice(-max)}` : text)

// A key is hidden before a field is clipped, so it is gone whole rather than cut in half and left behind.
export function redact(text: string): string {
  let out = text
  for (const pattern of SECRETS) out = out.replace(pattern, HIDDEN)
  return out
}

// A field is one line and so long: what the user pasted is hidden, then what is left is kept to its end.
function hide(text: string, max: number): string {
  return clip(oneLine(redact(text)), max)
}

// How much of a conversation may be asked about at once. The host caps a plugin's prompt, and the transcript is
// the only part of it that grows, so the longest messages are the ones that give way.
export const ASKED = {
  message: 1_200,
  tool: 200,
  transcript: 4_000
} as const

// How long a note may run: a note is read later by someone who was not in the conversation, and a page of
// transcript pasted back at them would be no note at all.
export const LIMITS = {
  title: 40,
  scenario: 80,
  item: 60,
  items: 5,
  body: 200,
  result: 120
} as const

export function say(value: unknown, max: number): string {
  return hide(typeof value === 'string' ? value : '', max)
}

export function each(value: unknown, max: number, per: number): string[] {
  if (!Array.isArray(value)) return []
  const out: string[] = []
  for (const item of value) {
    const line = say(item, per)
    // A line that says nothing, or repeats one already said, is no line at all.
    if (!line || out.includes(line)) continue
    out.push(line)
    if (out.length >= max) break
  }
  return out
}

// Local time, the way the day a turn belongs to is read.
export function stamp(at: number): string {
  const date = new Date(at)
  const pad = (value: number): string => String(value).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`
}

// Which note a turn's words are filed under, by the month they were said.
export function month(at: number): string {
  const date = new Date(at)
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}`
}