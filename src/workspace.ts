import { create } from 'zustand'
import { defaults } from './model'
import type { Draft, ExpandedField, Preferences, Progress, Session } from './model'

export type Modal = 'settings' | 'filter' | 'jump' | 'columns' | 'shortcuts' | { importPath: string } | { field: ExpandedField } | null
export type Notice = { text: string; error?: boolean }
export type EditorLayout = 'single' | 'side' | 'stack'

type Workspace = {
  sessions: Session[]
  active: number | null
  layout: EditorLayout
  panes: [number, number | null] | null
  openFolders: Record<string, 'open' | 'loading' | undefined>
  prefs: Preferences
  modal: Modal
  draft: Draft | null
  job: { id: string; progress: Progress } | null
  notice: Notice | null
  writing: boolean
}

export const useWorkspace = create<Workspace>(() => ({
  sessions: [], active: null, layout: 'single', panes: null, openFolders: {}, prefs: defaults, modal: null, draft: null,
  job: null, notice: null, writing: false,
}))

export const workspace = useWorkspace.getState
export const setWorkspace = useWorkspace.setState
export const activeSession = () => {
  const { sessions, active } = workspace()
  return sessions.find((session) => session.data.id === active)
}

export function focusDataset({ active, panes }: Workspace, id: number) {
  if (!panes || panes.includes(id)) return { active: id }
  const next: typeof panes = panes[1] === null || panes[1] === active ? [panes[0], id] : [id, panes[1]]
  return { active: id, panes: next }
}

export function updateSession(id: number, update: (session: Session) => Session) {
  setWorkspace(({ sessions }) => ({
    sessions: sessions.map((session) => session.data.id === id ? update(session) : session),
  }))
}
