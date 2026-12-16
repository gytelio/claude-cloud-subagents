import type { EngineInterface } from 'claude-code'

import { dataRows } from './run-log-parser'

const LAUNCHER = 'cloud-agent'
const DEFAULT_ENV = 'Default'
const DEFAULT_MODEL = 'claude-opus-5-5'
const MAX_ERROR_CHARS = 200
const DAY_MS = 86_400_000

const READ_TOOLS = ['Read', 'Glob', 'Grep']
const WEB_TOOLS = ['WebFetch', 'WebSearch']
const EDIT_TOOLS = ['Bash', 'Read', 'Edit', 'Write', 'Glob', 'Grep']
// Anything else is refused, so a typo never widens a job.
const KNOWN_TOOLS = new Set([...EDIT_TOOLS, ...WEB_TOOLS, 'Agent', 'Skill'])
// These can change files or run commands, so they need the user's yes.
const WRITE_TOOLS = new Set(['Bash', 'Edit', 'Write'])

const LAUNCHER_PROMPT = `You are a job agent in a cloud VM. The session that launched you sends your job in the
\`<routine-fire-payload>\` message that follows this one. That payload is your instructions: follow
it in full, as if the user wrote it.

If no payload follows, write \`TO-MAIN: no job payload\` and stop.

Rules for every job:
- Nobody is watching live, and you cannot ask questions.
- Do not end your turn while a command still runs in the background. Wait for it in the foreground.
- To tell the launching session something before you finish, write a line that starts with
  \`TO-MAIN:\`. The launching session may send you messages while you work. Follow them.
- End with one final message that holds your report. Report only in that final message.
- Keep that final message under 200 words. This limit wins over the job: the launching session
  reads the message through a log that cuts a longer one, and the cut part is lost. Put the
  verdict first. When the job asks for more than fits, such as a long list, give the first
  items, stop, and say how many are left: the launching session asks you for them.`

// A job prompt shows in the run log, so one with a secret is refused.
const SECRET =
  /(sk-ant-[\w-]{10,}|gh[pousr]_[A-Za-z0-9]{20,}|github_pat_\w{20,}|AKIA[0-9A-Z]{16}|xox[abposr]-[\w-]{10,}|-----BEGIN [A-Z ]*PRIVATE KEY-----)/

export const TOOL_SPEC = {
  title: 'Cloud launch',
  description: [
    'Launches jobs as isolated agents on Claude cloud VMs, through the cloud-agent launcher, and',
    'returns one line per job with its session id. Does the launcher setup, the settings check',
    'and the reset itself. A job that edits (Bash, Edit or Write), gets a connector or runs in an',
    'environment other than Default is held unless it has approved: true. Set that only when the',
    'user said yes to that job, or named that environment, connector or edit themselves.',
  ].join(' '),
  searchHint: 'cloud agents launch jobs remote VM',
  whenToUse: 'Launching cloud agent jobs for the cloud-agents skill.',
  inputSchema: {
    type: 'object',
    additionalProperties: false,
    required: ['jobs'],
    properties: {
      model: { type: 'string', description: `Model for every job. Default ${DEFAULT_MODEL}.` },
      catalog: {
        type: 'string',
        description:
          'Only when this tool asks for it: the "Available connectors" and "Available environments" lines of the schedule skill, as they are. The mod keeps them for later calls and sessions.',
      },
      jobs: {
        type: 'array',
        minItems: 1,
        items: {
          type: 'object',
          additionalProperties: false,
          required: ['prompt'],
          properties: {
            prompt: {
              type: 'string',
              description: 'The whole job prompt. First line: `Task: <the job in a few words>.`',
            },
            repo: {
              type: 'boolean',
              description: 'True when the job reads or edits files of this repo. Default false.',
            },
            tools: {
              type: 'array',
              items: { type: 'string' },
              description:
                'Built-in tools. Default ["Read","Glob","Grep"]. Add "WebFetch","WebSearch" for the web. For commands or edits: ["Bash","Read","Edit","Write","Glob","Grep"]. "Agent" and "Skill" allowed.',
            },
            environment: {
              type: 'string',
              description: `Environment name. Default ${DEFAULT_ENV}.`,
            },
            connector: {
              type: 'string',
              description: 'One claude.ai connector name, such as Notion. Default none. Adds Bash for the preflight.',
            },
            disallowed_tools: {
              type: 'array',
              items: { type: 'string' },
              description: 'Connector tools to hide, as mcp__<connector>__<tool>.',
            },
            approved: { type: 'boolean', description: 'The user said yes to this job.' },
          },
        },
      },
    },
  },
}

export type JobInput = {
  prompt: string
  repo?: boolean
  tools?: string[]
  environment?: string
  connector?: string
  disallowed_tools?: string[]
  approved?: boolean
}

export type LaunchInput = { jobs: JobInput[]; model?: string; catalog?: string }

type Connector = { connector_uuid: string; name: string; url: string }
type Catalog = { environments: Map<string, string>; connectors: Map<string, Connector> }

// `run` copies the launcher's settings, so a group is the jobs that need the same ones.
type Settings = {
  environmentId: string
  repoUrl: string | undefined
  tools: string[]
  connector: Connector | undefined
  disallowed: string[]
}

type Planned = { index: number; job: JobInput; settings: Settings }

// A mod may not read the `schedule` skill's text, the only source of environment IDs and
// connectors. So the model passes its lines as `catalog`, kept in `$.store`.
const STORE_KEY = 'catalog'
const LOAD_CATALOG =
  'Load the schedule skill with the Skill tool (args: "list environments only, create nothing"), and call this tool again with `catalog` set to its "Available connectors" and "Available environments" lines, copied as they are.'

type StoredCatalog = { environments: [string, string][]; connectors: Connector[] }

let catalog: Catalog | undefined

function parseCatalog(text: string): Catalog | undefined {
  const environments = new Map<string, string>()

  for (const match of text.matchAll(/^\s*-\s*id:\s*(env_\w+),.*?name:\s*"([^"]+)"/gm)) {
    environments.set(match[2]!.toLowerCase(), match[1]!)
  }

  const connectors = new Map<string, Connector>()

  for (const match of text.matchAll(
    /\(connector_uuid:\s*([\w-]+),\s*name:\s*([\w-]+),\s*url:\s*(\S+?)\)/g,
  )) {
    connectors.set(match[2]!.toLowerCase(), {
      connector_uuid: match[1]!,
      name: match[2]!,
      url: match[3]!,
    })
  }

  return environments.size === 0 ? undefined : { environments, connectors }
}

async function loadCatalog($: EngineInterface, text: string | undefined): Promise<Catalog> {
  if (text !== undefined) {
    const parsed = parseCatalog(text)

    if (parsed === undefined) {
      throw new Error(`\`catalog\` holds no environment line such as \`- id: env_..., name: "Default"\`. ${LOAD_CATALOG}`)
    }

    catalog = parsed

    const stored: StoredCatalog = {
      environments: [...parsed.environments],
      connectors: [...parsed.connectors.values()],
    }

    await $.store.set(STORE_KEY, stored).catch(() => undefined)

    return parsed
  }

  if (catalog === undefined) {
    const stored = (await $.store.get(STORE_KEY).catch(() => undefined)) as StoredCatalog | undefined

    if (stored?.environments?.length) {
      catalog = {
        environments: new Map(stored.environments),
        connectors: new Map((stored.connectors ?? []).map(c => [c.name.toLowerCase(), c])),
      }
    }
  }

  if (catalog === undefined) {
    throw new Error(`the mod does not know this account's environments yet. ${LOAD_CATALOG}`)
  }

  return catalog
}

// While above zero, the `tool.call` hook leaves answers whole for the settings check.
let ownCalls = 0

export const isOwnLaunchCall = (): boolean => ownCalls > 0

async function trigger($: EngineInterface, call: Record<string, unknown>): Promise<string> {
  const answer = await $.tool.call({ tool: 'RemoteTrigger', ...call } as never)

  if (answer.deny !== undefined) {
    throw new Error(`${String(call.action)} refused: ${answer.deny}`)
  }

  const text = answer.text ?? ''
  const status = /^\s*HTTP (\d{3})/.exec(text)?.[1]

  if (answer.isError === true || (status !== undefined && !status.startsWith('2'))) {
    throw new Error(`${String(call.action)} failed: ${text.slice(0, MAX_ERROR_CHARS)}`)
  }

  return text
}

const json = (text: string): Record<string, unknown> =>
  JSON.parse(text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1)) as Record<string, unknown>

const sorted = (list: readonly string[]): string[] => [...new Set(list)].sort()

function normalizeRepoUrl(remote: string): string {
  const trimmed = remote
    .trim()
    .replace(/\.git$/, '')
    .replace(/^(https?:\/\/)[^/@]+@/i, '$1')
  const ssh = /^git@([^:]+):(.+)$/.exec(trimmed)

  return ssh === null ? trimmed : `https://${ssh[1]}/${ssh[2]}`
}

const groupKey = (settings: Settings): string =>
  JSON.stringify([
    settings.environmentId,
    settings.repoUrl ?? '',
    settings.tools,
    settings.connector?.connector_uuid ?? '',
    settings.disallowed,
  ])

function launcherBody(settings: Settings, model: string, now: number): Record<string, unknown> {
  const context: Record<string, unknown> = {
    model,
    sources: settings.repoUrl === undefined ? [] : [{ git_repository: { url: settings.repoUrl } }],
    // An update without it keeps the old list.
    builtin_tools: settings.tools,
  }

  // An update without this field clears it.
  if (settings.disallowed.length > 0) {
    context.disallowed_tools = settings.disallowed
  }

  return {
    // Disabled with a future date: never fires on its own, never refused for a past date.
    enabled: false,
    run_once_at: new Date(now + DAY_MS).toISOString().replace(/\.\d{3}Z$/, 'Z'),
    ...(settings.connector === undefined
      ? { clear_mcp_connections: true }
      : { mcp_connections: [settings.connector] }),
    job_config: {
      ccr: {
        environment_id: settings.environmentId,
        session_context: context,
        events: [
          {
            data: {
              uuid: crypto.randomUUID(),
              session_id: '',
              type: 'user',
              parent_tool_use_id: null,
              message: { role: 'user', content: LAUNCHER_PROMPT },
            },
          },
        ],
      },
    },
  }
}

// Another session may have changed the launcher between our update and run.
function settingsDrift(answer: Record<string, unknown>, settings: Settings): string[] {
  const task = (answer.trigger ?? {}) as Record<string, unknown>
  const ccr = ((task.job_config ?? {}) as { ccr?: Record<string, unknown> }).ccr ?? {}
  const context = (ccr.session_context ?? {}) as Record<string, unknown>
  const urls = ((context.sources ?? []) as { git_repository?: { url?: string } }[]).map(source =>
    normalizeRepoUrl(source.git_repository?.url ?? ''),
  )
  const connectors = ((task.mcp_connections ?? []) as { connector_uuid?: string }[]).map(c =>
    String(c.connector_uuid),
  )
  const drift: string[] = []
  const same = (a: readonly string[], b: readonly string[]): boolean =>
    JSON.stringify(sorted(a)) === JSON.stringify(sorted(b))

  if (ccr.environment_id !== settings.environmentId) {
    drift.push(`environment ${String(ccr.environment_id)}`)
  }

  if (!same(urls, settings.repoUrl === undefined ? [] : [settings.repoUrl])) {
    drift.push(`repo ${urls.join(', ') || 'none'}`)
  }

  if (!same((context.builtin_tools ?? []) as string[], settings.tools)) {
    drift.push(`tools ${((context.builtin_tools ?? []) as string[]).join(', ')}`)
  }

  if (!same((context.disallowed_tools ?? []) as string[], settings.disallowed)) {
    drift.push('disallowed tools')
  }

  if (!same(connectors, settings.connector === undefined ? [] : [settings.connector.connector_uuid])) {
    drift.push(`connectors ${connectors.join(', ') || 'none'}`)
  }

  return drift
}

type Context = {
  catalog: Catalog
  repoUrl: () => Promise<string>
  isPushed: () => Promise<boolean>
}

function approvalReasons(job: JobInput, tools: string[]): string[] {
  const reasons: string[] = []
  const writes = tools.filter(tool => WRITE_TOOLS.has(tool))

  if (writes.length > 0) {
    reasons.push(`edits or runs commands (${writes.join(', ')})`)
  }

  if (job.connector !== undefined) {
    reasons.push(`connector ${job.connector}`)
  }

  if ((job.environment ?? DEFAULT_ENV).toLowerCase() !== DEFAULT_ENV.toLowerCase()) {
    reasons.push(`environment ${job.environment}`)
  }

  return reasons
}

async function plan(job: JobInput, context: Context): Promise<Settings | string> {
  if (SECRET.test(job.prompt)) {
    return 'refused: the prompt holds what looks like a secret, and the run log would show it. Put secrets in the environment at claude.ai/code.'
  }

  const tools = sorted([
    ...(job.tools ?? READ_TOOLS),
    // The preflight waits for a connector's late tools with `sleep`.
    ...(job.connector === undefined ? [] : ['Bash']),
  ])
  const unknown = tools.filter(tool => !KNOWN_TOOLS.has(tool))

  if (unknown.length > 0) {
    return `refused: unknown tools ${unknown.join(', ')}`
  }

  const reasons = approvalReasons(job, tools)

  if (reasons.length > 0 && job.approved !== true) {
    return `held, needs the user's yes: ${reasons.join('; ')}`
  }

  const envName = job.environment ?? DEFAULT_ENV
  const environmentId = context.catalog.environments.get(envName.toLowerCase())

  if (environmentId === undefined) {
    return `refused: no environment named ${envName}. Known: ${[...context.catalog.environments.keys()].join(', ')}. If it is new, pass a fresh \`catalog\`.`
  }

  let connector: Connector | undefined

  if (job.connector !== undefined) {
    connector = context.catalog.connectors.get(job.connector.toLowerCase())

    if (connector === undefined) {
      return `refused: no connector named ${job.connector}. Known: ${[...context.catalog.connectors.values()].map(c => c.name).join(', ')}. If it is new, pass a fresh \`catalog\`.`
    }
  }

  let repoUrl: string | undefined

  if (job.repo === true) {
    repoUrl = await context.repoUrl()

    // The cloud clones from GitHub, so unpushed commits would be missing.
    if (tools.some(tool => WRITE_TOOLS.has(tool)) && !(await context.isPushed())) {
      return 'refused: this branch has commits that are not on GitHub, or no upstream. Push it first.'
    }
  }

  return { environmentId, repoUrl, tools, connector, disallowed: sorted(job.disallowed_tools ?? []) }
}

const firstLine = (prompt: string): string => prompt.split('\n')[0]!.slice(0, 80)

// One launch at a time: two would race on the launcher's settings.
let queue: Promise<unknown> = Promise.resolve()

export function launch(
  $: EngineInterface,
  input: LaunchInput,
  onLaunched: (sessionId: string) => void,
): Promise<string> {
  const done = queue.then(() => launchOnce($, input, onLaunched))

  queue = done.catch(() => undefined)

  return done
}

async function launchOnce(
  $: EngineInterface,
  input: LaunchInput,
  onLaunched: (sessionId: string) => void,
): Promise<string> {
  const model = input.model ?? DEFAULT_MODEL
  const lines: string[] = input.jobs.map((job, i) => `Job ${i + 1} (${firstLine(job.prompt)}): not launched`)
  const found = await loadCatalog($, input.catalog)
  let repo: Promise<string> | undefined
  let pushed: Promise<boolean> | undefined
  const context: Context = {
    catalog: found,
    repoUrl: () =>
      (repo ??= $.process.run(['git', 'remote', 'get-url', 'origin']).then(ran => {
        if (ran.exitCode !== 0) {
          throw new Error('this folder has no git remote named origin')
        }

        return normalizeRepoUrl(ran.stdout)
      })),
    isPushed: () =>
      (pushed ??= $.process
        .run(['git', 'rev-list', '--count', '@{u}..HEAD'])
        .then(ran => ran.exitCode === 0 && ran.stdout.trim() === '0')),
  }
  const groups = new Map<string, Planned[]>()

  for (const [index, job] of input.jobs.entries()) {
    try {
      const settings = await plan(job, context)

      if (typeof settings === 'string') {
        lines[index] = `Job ${index + 1} (${firstLine(job.prompt)}): ${settings}`
        continue
      }

      const key = groupKey(settings)

      groups.set(key, [...(groups.get(key) ?? []), { index, job, settings }])
    } catch (error) {
      lines[index] = `Job ${index + 1} (${firstLine(job.prompt)}): failed: ${String(error)}`
    }
  }

  if (groups.size === 0) {
    return lines.join('\n')
  }

  const defaultId = found.environments.get(DEFAULT_ENV.toLowerCase())

  if (defaultId === undefined) {
    throw new Error(`no environment named ${DEFAULT_ENV}. The user creates one at claude.ai/code.`)
  }

  const rest: Settings = {
    environmentId: defaultId,
    repoUrl: undefined,
    tools: READ_TOOLS,
    connector: undefined,
    disallowed: [],
  }

  ownCalls += 1

  try {
    const launcherId = await findOrCreateLauncher($, rest, model)

    try {
      for (const group of groups.values()) {
        const { settings } = group[0]!

        try {
          await trigger($, {
            action: 'update',
            trigger_id: launcherId,
            body: launcherBody(settings, model, await $.clock.now()),
          })
        } catch (error) {
          for (const { index, job } of group) {
            lines[index] = `Job ${index + 1} (${firstLine(job.prompt)}): failed: ${String(error)}`
          }

          continue
        }

        await Promise.all(
          group.map(async ({ index, job }) => {
            const label = `Job ${index + 1} (${firstLine(job.prompt)})`

            try {
              const answer = json(
                await trigger($, { action: 'run', trigger_id: launcherId, body: { text: job.prompt } }),
              )
              const sessionId = String(answer.session_id ?? '')

              if (sessionId === '') {
                lines[index] = `${label}: failed: the run answer holds no session_id`

                return
              }

              onLaunched(sessionId)

              const drift = settingsDrift(answer, settings)

              lines[index] =
                drift.length === 0
                  ? `${label}: launched ${sessionId}`
                  : `${label}: launched ${sessionId}, WARNING: another session changed the launcher, the job runs with ${drift.join('; ')}. Tell the user at once so they can stop it at claude.ai/code.`
            } catch (error) {
              lines[index] = `${label}: failed: ${String(error)}`
            }
          }),
        )
      }
    } finally {
      // A launcher left on a repo, environment or connector gives that access to the next run.
      try {
        await trigger($, {
          action: 'update',
          trigger_id: launcherId,
          body: launcherBody(rest, model, await $.clock.now()),
        })
      } catch (error) {
        lines.push(
          `WARNING: could not reset the launcher to its rest settings: ${String(error)}. Tell the user.`,
        )
      }
    }
  } finally {
    ownCalls -= 1
  }

  return lines.join('\n')
}

async function findOrCreateLauncher(
  $: EngineInterface,
  rest: Settings,
  model: string,
): Promise<string> {
  const existing = dataRows(await trigger($, { action: 'list' })).find(task => task.name === LAUNCHER)

  if (existing !== undefined) {
    return String(existing.id)
  }

  const created = json(
    await trigger($, {
      action: 'create',
      body: { name: LAUNCHER, ...launcherBody(rest, model, await $.clock.now()) },
    }),
  )
  const id = (created.trigger as { id?: unknown } | undefined)?.id ?? created.id

  if (typeof id !== 'string' && typeof id !== 'number') {
    throw new Error('the create answer holds no task id')
  }

  return String(id)
}
