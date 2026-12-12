import type { CloudRun } from '../types'

export const joined = (parts: string[]): string => parts.filter(part => part !== '').join(' · ')

// `95000` is `1m`, `4000000` is `1h 6m`.
const span = (ms: number): string => {
  const minutes = Math.floor(Math.max(0, ms) / 60_000)

  if (minutes < 1) {
    return `${Math.floor(Math.max(0, ms) / 1000)}s`
  }

  return minutes < 60 ? `${minutes}m` : `${Math.floor(minutes / 60)}h ${minutes % 60}m`
}

export const clock = (ms: number): string => `${new Date(ms).toISOString().slice(11, 16)} UTC`

export const count = (n: number, word: string): string => `${n} ${word}${n === 1 ? '' : 's'}`

export const clip = (text: string, max: number): string =>
  text.length > max ? `${text.slice(0, max - 1)}…` : text

export const runStyle = (run: CloudRun): { word: string; mark: string; color: string } => {
  if (!run.isDone) {
    return run.steps === 0
      ? { word: 'starting', mark: '○', color: 'warning' }
      : { word: 'running', mark: '●', color: 'claude' }
  }

  if (run.isFailed) {
    return { word: 'failed', mark: '✗', color: 'error' }
  }

  return run.result === ''
    ? { word: 'ended', mark: '◌', color: 'inactive' }
    : { word: 'done', mark: '✓', color: 'success' }
}

export const runSummary = (run: CloudRun, checkedAt: number): string => {
  const startedAt = Date.parse(run.createdAt)
  const until = run.isDone ? run.seenAt : checkedAt

  return joined([
    runStyle(run).word,
    until > startedAt ? span(until - startedAt) : '',
    run.steps > 0 ? count(run.steps, 'step') : '',
    run.errors > 0 ? count(run.errors, 'error') : '',
  ])
}
