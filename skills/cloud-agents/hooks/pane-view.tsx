import type { EngineInterface, RenderElement } from 'claude-code'

import type { CloudRun, CloudView } from '../types'
import { clip, clock, count, joined, runStyle, runSummary } from './pane-text'

type Ui = ReturnType<EngineInterface['ui']['resolve']>

const MAX_HISTORY = 5
const MAX_CARDS = 5
const CARD_TITLE_CHARS = 44
const CARD_LAST_CHARS = 44
const ROUTINES_URL = 'https://claude.ai/code/routines'

export type PaneModel = {
  live: CloudRun[]
  history: CloudRun[]
  running: number
  summary: string
  note: string
  checkedAt: number
  historyUrl: string
}

export const paneModel = ({
  runs,
  note,
  checkedAt,
  launcherId,
}: CloudView): PaneModel => {
  const live = runs.filter(run => !run.isHistory)
  const history = runs.filter(run => run.isHistory)
  const running = live.filter(run => !run.isDone).length
  const finished = live.length - running

  return {
    live,
    history,
    running,
    summary: joined([
      running > 0 ? `${running} running` : '',
      finished > 0 ? `${finished} finished` : '',
      history.length > 0 ? `${history.length} earlier` : '',
    ]),
    note,
    checkedAt,
    historyUrl: launcherId === '' ? ROUTINES_URL : `${ROUTINES_URL}/${launcherId}`,
  }
}

export const widget = ({ Text }: Ui, { running, summary }: PaneModel): RenderElement => (
  <Text color={running > 0 ? 'claude' : undefined} wrap="truncate-end">
    {running > 0 ? '●' : '◆'} {summary === '' ? 'no cloud agents' : summary}
  </Text>
)

const sessionCard = ({ Box, Text }: Ui, running: number): RenderElement => (
  <Box flexDirection="column" flexShrink={0} borderStyle="round" borderDimColor paddingX={1}>
    <Box flexDirection="row" flexWrap="nowrap">
      <Text color={running > 0 ? 'claude' : 'inactive'}>● </Text>
      <Text weight="semibold">This session</Text>
    </Box>
    <Text dimColor>local · {running > 0 ? `${running} running` : 'idle'}</Text>
  </Box>
)

const agentCard = (
  { Box, Link, Text }: Ui,
  run: CloudRun,
  checkedAt: number,
  hasStraightLink: boolean,
): RenderElement => {
  const last = run.isDone ? run.result : run.doing
  const subtitle = joined(['cloud', runSummary(run, checkedAt), clip(last, CARD_LAST_CHARS)])

  return (
    <Box key={run.id} flexDirection="row" flexWrap="nowrap" alignItems="center">
      {hasStraightLink && (
        <Box flexShrink={0}>
          <Text dimColor>───</Text>
        </Box>
      )}
      <Box
        flexDirection="column"
        flexGrow={1}
        flexShrink={1}
        minWidth={0}
        borderStyle="round"
        borderDimColor
        paddingX={1}
      >
        <Box flexDirection="row" flexWrap="nowrap">
          <Box flexShrink={0}>
            <Text color={runStyle(run).color}>● </Text>
          </Box>
          <Box flexGrow={1} flexShrink={1} minWidth={0}>
            <Text weight="semibold" wrap="truncate-end">
              <Link href={run.url} label={clip(run.title, CARD_TITLE_CHARS)} />
            </Text>
          </Box>
        </Box>
        <Text dimColor wrap="truncate-end">
          {subtitle}
        </Text>
      </Box>
    </Box>
  )
}

// The size of one agent card and the gap between two, as VS Code draws them.
const CARD_PX = 37
const CARD_GAP_PX = 19
const LINK_PX = 36
const LINK_COLOR = '#8a8a8a'

const linkCurves = (cards: number): { source: string; height: number } => {
  const height = cards * CARD_PX + (cards - 1) * CARD_GAP_PX
  const from = height / 2
  const half = LINK_PX / 2
  const paths = Array.from({ length: cards }, (_, index) => {
    const to = index * (CARD_PX + CARD_GAP_PX) + CARD_PX / 2

    return `<path d="M0 ${from} C${half} ${from} ${half} ${to} ${LINK_PX} ${to}"/>`
  }).join('')

  return {
    height,
    source:
      `<svg xmlns="http://www.w3.org/2000/svg" width="${LINK_PX}" height="${height}" ` +
      `viewBox="0 0 ${LINK_PX} ${height}" fill="none" stroke="${LINK_COLOR}" ` +
      `stroke-opacity="0.7" stroke-width="1">${paths}</svg>`,
  }
}

export const agentMap = (ui: Ui, model: PaneModel, surface: string): RenderElement => {
  const { Box, Link, Svg, Text } = ui
  const { live, history, running, note, checkedAt, historyUrl } = model
  const cards = [...live.filter(run => !run.isDone), ...live.filter(run => run.isDone)].slice(
    0,
    MAX_CARDS,
  )
  const notShown = live.length - cards.length
  // The curves are measured for VS Code only. Other surfaces get a straight line.
  const curves = surface === 'vscode' && cards.length > 0 ? linkCurves(cards.length) : undefined
  const head = (
    <Box flexDirection="column">
      <Text dimColor wrap="truncate-end">
        {joined([
          cards.length > 0
            ? `${count(live.length, 'agent')} · click an agent to open its session`
            : note === ''
              ? 'no cloud agents running'
              : note,
          notShown > 0 ? `${notShown} more not shown` : '',
          checkedAt > 0 ? `checked ${clock(checkedAt)}` : '',
        ])}
      </Text>
    </Box>
  )

  const earlier = history.length > 0 && (
    <Box flexDirection="row" flexWrap="nowrap">
      <Text dimColor>{history.length} earlier · </Text>
      <Link href={historyUrl} label="open history" />
    </Box>
  )

  if (cards.length === 0) {
    return (
      <Box flexDirection="column" rowGap={1}>
        {head}
        {earlier}
      </Box>
    )
  }

  return (
    <Box flexDirection="column" rowGap={1}>
      {head}
      <Box flexDirection="row" flexWrap="nowrap" alignItems="center">
        {sessionCard(ui, running)}
        {curves !== undefined && (
          <Box flexShrink={0}>
            <Svg
              source={curves.source}
              alt={`This session is joined to ${count(cards.length, 'agent')}`}
              width={LINK_PX}
              height={curves.height}
            />
          </Box>
        )}
        <Box flexDirection="column" flexGrow={1} flexShrink={1} minWidth={0} rowGap={1}>
          {cards.map(run => agentCard(ui, run, checkedAt, curves === undefined))}
        </Box>
      </Box>
      {earlier}
    </Box>
  )
}

const historyRow = ({ Box, Link, Text }: Ui, run: CloudRun, isLast: boolean): RenderElement => (
  <Box flexDirection="row">
    <Text dimColor>{isLast ? '└─ ' : '├─ '}✓ </Text>
    <Box flexGrow={1} flexShrink={1}>
      <Text dimColor wrap="truncate-end">
        {run.title} · {run.createdAt.slice(5, 16).replace('T', ' ')}
      </Text>
    </Box>
    <Text> </Text>
    <Link href={run.url} label="open" />
  </Box>
)

const detailRow = (
  { Box, Text }: Ui,
  rail: string,
  mark: string,
  color: string | undefined,
  text: string,
): RenderElement => (
  <Box flexDirection="row">
    <Text dimColor>{rail}   </Text>
    <Text color={color} dimColor={color === undefined}>
      {mark}{' '}
    </Text>
    <Box flexGrow={1} flexShrink={1}>
      <Text dimColor wrap="truncate-end">
        {text}
      </Text>
    </Box>
  </Box>
)

const runRows = (ui: Ui, run: CloudRun, isLast: boolean, checkedAt: number): RenderElement => {
  const { Box, Link, Text } = ui
  const rail = isLast ? ' ' : '│'
  const { mark, color } = runStyle(run)
  const toMain = run.toMainCount > 1 ? `${run.toMain}  (${run.toMainCount} messages)` : run.toMain

  return (
    <Box flexDirection="column">
      <Text dimColor>│</Text>
      <Box flexDirection="row">
        <Text dimColor>{isLast ? '└─ ' : '├─ '}</Text>
        <Text color={color}>{mark} </Text>
        <Box flexGrow={1} flexShrink={1}>
          <Text weight="semibold" wrap="truncate-end">
            {run.title}
          </Text>
        </Box>
        <Text> </Text>
        <Link href={run.url} label="open" />
      </Box>
      <Box flexDirection="row">
        <Text dimColor>{rail}   </Text>
        <Text color={color} wrap="truncate-end">
          {runSummary(run, checkedAt)}
        </Text>
      </Box>
      {!run.isDone && run.doing !== '' && detailRow(ui, rail, '⚙', undefined, run.doing)}
      {run.toMain !== '' && detailRow(ui, rail, '▲', 'claude', toMain)}
      {run.fromMain !== '' && detailRow(ui, rail, '▼', 'suggestion', run.fromMain)}
      {run.result !== '' && detailRow(ui, rail, '=', color, run.result)}
    </Box>
  )
}

export const agentTree = (ui: Ui, model: PaneModel): RenderElement => {
  const { Box, Text } = ui
  const { live, history, note, summary, checkedAt } = model
  const shown = [...live, ...history.slice(0, MAX_HISTORY)]
  const hidden = history.length - Math.min(history.length, MAX_HISTORY)

  return (
    <Box flexDirection="column">
      <Box flexDirection="row">
        <Text color="claude">◆ </Text>
        <Text weight="semibold">This session</Text>
      </Box>
      <Text dimColor wrap="truncate-end">
        {shown.length === 0 ? '  ' : '│ '}
        {note !== '' ? note : summary}
        {checkedAt > 0 ? ` · checked ${clock(checkedAt)}` : ''}
      </Text>
      {shown.map((run, index) => {
        const isLast = index === shown.length - 1 && hidden === 0

        return run.isHistory ? historyRow(ui, run, isLast) : runRows(ui, run, isLast, checkedAt)
      })}
      {hidden > 0 && <Text dimColor>└─ {count(hidden, 'older run')}</Text>}
      {live.length > 0 && (
        <Box flexDirection="column">
          <Text> </Text>
          <Text dimColor wrap="truncate-end">
            ⚙ last tool call   ▲ agent to this session   ▼ this session to agent   = result
          </Text>
        </Box>
      )}
    </Box>
  )
}
