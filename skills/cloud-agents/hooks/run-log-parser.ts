import type { CloudRun } from '../types'

const MARK = 'TO-MAIN:'
const FROM_MAIN = 'cross-session-message'
// A job sent with `run {text}` arrives in this tag.
const PAYLOAD = '<routine-fire-payload>'
const MAX_ROW_CHARS = 300
const MAX_TITLE_CHARS = 80

export type LogLine = { at: number; kind: string; text: string }

export type LogDigest = Pick<
  CloudRun,
  | 'steps'
  | 'errors'
  | 'doing'
  | 'toMain'
  | 'toMainCount'
  | 'fromMain'
  | 'result'
  | 'isFailed'
  | 'hasBackground'
> & { job: string }

// The tool answers `HTTP 200`, then one JSON object.
const parseAnswer = (text: string): unknown =>
  JSON.parse(text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1))

// Throws on an answer with no `data` list: read as empty, it would wipe every followed run.
export const dataRows = (answer: string): Record<string, unknown>[] => {
  const data = (parseAnswer(answer) as { data?: unknown } | null)?.data

  if (!Array.isArray(data)) {
    throw new Error('the answer holds no `data` list')
  }

  return data as Record<string, unknown>[]
}

const LOG_LINE = /^\[([^\]]+)\] ([^:]+): (.*)$/

export const logLines = (text: string): LogLine[] =>
  text.split('\n').flatMap(raw => {
    const match = LOG_LINE.exec(raw)
    const at = match === null ? Number.NaN : Date.parse(match[1] ?? '')

    return match === null || Number.isNaN(at)
      ? []
      : [{ at, kind: match[2] ?? '', text: match[3] ?? '' }]
  })

// Only the agent's own text counts: the job prompt and the files it reads also hold the mark.
const isMarked = (line: LogLine): boolean =>
  line.kind === 'assistant' && line.text.includes(MARK)

export const isForMain = (line: LogLine): boolean => line.kind === 'result' || isMarked(line)

const isFailure = (result: LogLine): boolean =>
  result.text.includes('is_error=true') || !result.text.startsWith('success')

// The log of a job that ended well, cut to what the model needs: it pays for every line.
// Undefined for a running or failed job, whose log the model reads whole.
export const shortLog = (text: string): string | undefined => {
  const rows = text.split('\n').map(raw => ({ raw, line: logLines(raw)[0] }))
  const result = rows.findLast(row => row.line?.kind === 'result')?.line
  const report = rows.findLast(row => row.line?.kind === 'assistant')

  // A user line after the last result is a follow-up: the job is at work again.
  const isAtWork = rows.findLast(row => ['result', 'user'].includes(row.line?.kind ?? ''))?.line !== result

  if (result === undefined || isFailure(result) || isAtWork) {
    return undefined
  }

  const kept = rows.flatMap(row => {
    if (row.line === undefined || row === report || isMarked(row.line) || isFromMain(row.line)) {
      return [row.raw]
    }

    if (row.line.kind === 'tool_result ERROR') {
      return [row.raw]
    }

    if (row.line.kind !== 'result') {
      return []
    }

    // The last result line repeats the final message, so only its status stays.
    return row.line === result ? [row.raw.split(' — ')[0] ?? row.raw] : [row.raw]
  })
  const dropped = rows.length - kept.length

  return dropped === 0
    ? undefined
    : [
        ...kept,
        `(cloud-agents left out ${dropped} lines of the job's own work. Read this log again for every line.)`,
      ].join('\n')
}

const isFromMain = (line: LogLine): boolean =>
  line.kind.includes(FROM_MAIN) || (line.kind === 'user' && line.text.includes(FROM_MAIN))

const oneLine = (text: string): string =>
  text.replace(/\s+/g, ' ').trim().slice(0, MAX_ROW_CHARS)

const TOOL_ARGS = [
  /"description":"((?:[^"\\]|\\.)*)/,
  /"(?:command|path|file_path|query|pattern|url|skill)":"((?:[^"\\]|\\.)*)/,
]

const toolCallLabel = (tool: string, input: string): string => {
  const name = tool.replace(/^mcp__/, '').split('__').join(' ')
  const raw = TOOL_ARGS.map(pattern => pattern.exec(input)?.[1]).find(arg => arg !== undefined)
  const arg = (raw ?? '').replace(/\\n/g, ' ').replace(/\\(.)/g, '$1')

  return oneLine(arg === '' ? name : `${name}: ${arg}`)
}

// Every run's title is the launcher's name, so the prompt is the only name a job has.
const jobName = (prompt: string): string => {
  const at = prompt.indexOf('Task:')
  const text = (at === -1 ? prompt : prompt.slice(at + 'Task:'.length)).trim()
  const end = text.search(/[.!?](\s|$)/)
  const sentence = oneLine(end === -1 ? text : text.slice(0, end))

  return sentence.slice(0, 1).toUpperCase() + sentence.slice(1, MAX_TITLE_CHARS)
}

const BACKGROUND = /"run_in_background":\s*true/

export const digestLog = (lines: LogLine[]): LogDigest => {
  const digest: LogDigest = {
    steps: 0,
    errors: 0,
    doing: '',
    toMain: '',
    toMainCount: 0,
    fromMain: '',
    result: '',
    isFailed: false,
    hasBackground: false,
    job: '',
  }

  for (const line of lines) {
    if (line.kind === 'user' && !isFromMain(line)) {
      const isNamed = line.text.includes(PAYLOAD) && line.text.includes('Task:')

      digest.job = isNamed || digest.job === '' ? jobName(line.text) : digest.job
    } else if (line.kind.startsWith('tool_use ')) {
      digest.steps += 1
      digest.doing = toolCallLabel(line.kind.slice('tool_use '.length), line.text)
      digest.hasBackground ||= BACKGROUND.test(line.text)
    } else if (line.kind === 'tool_result ERROR') {
      digest.errors += 1
    } else if (isMarked(line)) {
      digest.toMainCount += 1
      digest.toMain = oneLine(line.text.slice(line.text.indexOf(MARK) + MARK.length))
    } else if (isFromMain(line)) {
      digest.fromMain = oneLine(line.text.replace(/<[^>]*>/g, ' '))
    } else if (line.kind === 'result') {
      const cut = line.text.indexOf(' — ')

      digest.result = oneLine(cut === -1 ? line.text : line.text.slice(cut + 3))
      digest.isFailed = isFailure(line)
    }
  }

  return digest
}
