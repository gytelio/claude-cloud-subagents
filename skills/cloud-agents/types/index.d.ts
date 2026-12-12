export type CloudRun = {
  id: string
  title: string
  // True once its log holds a final result, or for a run that ended before the mod saw it.
  isDone: boolean
  isFailed: boolean
  // True for a run that ended before the mod saw it. The pane draws it as one dim row.
  isHistory: boolean
  createdAt: string
  url: string
  // Time, in milliseconds since the epoch, of the last log line already handed on.
  seenAt: number
  steps: number
  errors: number
  doing: string
  toMain: string
  toMainCount: number
  fromMain: string
  result: string
  // True once the job started a background command: it can end a turn, then wake again.
  hasBackground: boolean
  // True for a run launched from this session. Only such a run is told to the model.
  isOurs: boolean
}

export type CloudView = {
  runs: CloudRun[]
  note: string
  // Lines for the model that wait for the next timer tick, where a turn can start.
  pending: string[]
  // False until the first refresh, which marks the runs already ended as history.
  isLoaded: boolean
  checkedAt: number
  launcherId: string
}

declare module 'claude-code' {
  interface PluginState {
    'cloud-agents': { view: Shaped<CloudView> }
  }
}
