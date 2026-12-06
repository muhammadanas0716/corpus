import { create } from 'zustand'
import { defaults } from './model'
import type { Draft, ExpandedField, Preferences, Progress, Session } from './model'

export type Modal = 'settings' | 'filter' | 'jump' | 'columns' | 'shortcuts' | { importPath: string } | { field: ExpandedField } | null
export type Notice = { text: string; error?: boolean }

type Workspace = {
  sessions: Session[]
  active: number | null
  prefs: Preferences
  modal: Modal
  draft: Draft | null
  job: { id: string; progress: Progress } | null
  notice: Notice | null
  writing: boolean
}

export const useWorkspace = create<Workspace>(() => ({
  sessions: [], active: null, prefs: defaults, modal: null, draft: null,
  job: null, notice: null, writing: false,
}))

export const workspace = useWorkspace.getState
export const setWorkspace = useWorkspace.setState
export const activeSession = () => {
  const { sessions, active } = workspace()
  return sessions.find((session) => session.data.id === active)
}

export function updateSession(id: number, update: (session: Session) => Session) {
  setWorkspace(({ sessions }) => ({
    sessions: sessions.map((session) => session.data.id === id ? update(session) : session),
  }))
}
