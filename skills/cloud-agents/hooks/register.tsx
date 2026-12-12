import type { EngineInterface, Register } from 'claude-code'

import {
  isLauncher,
  isOwnRead,
  isRetryOwed,
  logForModel,
  noteMessage,
  noteRead,
  readView,
  refresh,
} from './run-watcher'
import { TOOL_SPEC, isOwnLaunchCall, launch } from './launch-tool'
import type { LaunchInput } from './launch-tool'
import { agentMap, agentTree, paneModel, widget } from './pane-view'

const PANE = 'cloud-agents'
const PANE_TITLE = 'Cloud agents'
const POLL_MS = 15_000
// The calls that start the launcher or change what its next run gets.
const GUARDED = new Set(['run', 'update', 'create_webhook_trigger'])
const LAUNCHER_ONLY =
  'refused: the cloud-agent launcher starts jobs only through mcp__cloud-agents__launch, which holds a job that needs the user\'s yes. Use that tool.'

async function showLaunch($: EngineInterface, sessionId: string | undefined): Promise<void> {
  void $.ui.open({ id: PANE, title: PANE_TITLE })

  await refresh($, false, sessionId)
}

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    await $.command.register({
      name: 'cloud-pane',
      description: 'Show the cloud agent sessions and their state in a pane',
    })
    await $.tool.register({ ...TOOL_SPEC, name: 'launch' })

    // Poll only while a run is in progress, lines wait or a retry is owed.
    $.clock.every(POLL_MS, () => {
      void readView($).then(now =>
        now.runs.some(run => !run.isDone) || now.pending.length > 0 || isRetryOwed()
          ? refresh($, true)
          : undefined,
      )
    })

    return next(e)
  })

  on('command.run', { command: 'cloud-pane' }, async $ => {
    await $.ui.open({ id: PANE, title: PANE_TITLE })
    await refresh($, false)

    return { text: 'Cloud agents pane opened and refreshed.' }
  })

  on('tool.run', { tool: 'mcp__cloud-agents__launch' }, async ($, e) => {
    const input = e as unknown as Partial<LaunchInput>

    if (!Array.isArray(input.jobs) || input.jobs.length === 0) {
      return { deny: 'jobs must be a non-empty list' }
    }

    try {
      const launchInput = { jobs: input.jobs, model: input.model, catalog: input.catalog }
      const text = await launch($, launchInput, sessionId => {
        void showLaunch($, sessionId).catch(() => undefined)
      })

      return { result: text }
    } catch (error) {
      return { deny: `launch failed: ${String(error)}` }
    }
  }).catch(() => ({ deny: 'launch failed: the cloud-agents mod hook broke' }))

  on('tool.call', { tool: 'RemoteTrigger' }, async ($, e, next) => {
    // The launch tool's own calls pass: it holds a job that lacks the user's yes itself.
    if (isOwnLaunchCall()) {
      return next(e)
    }

    // Any other call that starts or changes the launcher is refused, as is a failed check.
    const webhookTarget = (e.body as { routine_trigger_id?: unknown } | undefined)?.routine_trigger_id
    const guarded = GUARDED.has(e.action)
      ? String(e.action === 'create_webhook_trigger' ? webhookTarget : e.trigger_id)
      : undefined

    if (guarded !== undefined) {
      try {
        if (await isLauncher($, guarded)) {
          return { deny: LAUNCHER_ONLY }
        }
      } catch (error) {
        return { deny: `could not check whether this task is the cloud-agent launcher: ${String(error)}` }
      }
    }

    const answer = await next(e)

    // The tool has run. A throw from here would reach `.catch`, which runs the tool again and
    // launches a second job, so every failure answers as the tool did.
    try {
      if (answer.deny !== undefined || answer.isError === true) {
        return answer
      }

      if (e.action === 'get_run_log') {
        const id = String(e.session_id)

        if (isOwnRead(id)) {
          return answer
        }

        noteRead(id, answer.text ?? '')

        // An older page, read with a cursor, stays whole.
        if (e.cursor !== undefined) {
          return answer
        }

        // The log lines are in `summary`. `json` holds only the counts and the cursor.
        const summary = logForModel(id, answer.result.summary ?? '')

        return summary === undefined ? answer : { result: { ...answer.result, summary } }
      }

      return answer
    } catch {
      return answer
    }
  }).catch(($, e, next) => next(e))

  on('session.send', async ($, e, next) => {
    const sent = await next(e)

    if (sent.isDelivered) {
      void noteMessage($, e.to).catch(() => undefined)
    }

    return sent
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const ui = $.ui.resolve(e)
    const model = paneModel(await readView($))

    if (e.props.placement === 'widget') {
      return widget(ui, model)
    }

    return e.surface === 'terminal' ? agentTree(ui, model) : agentMap(ui, model, e.surface)
  })
}
