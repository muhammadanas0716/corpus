import { Channel, isTauri } from '@tauri-apps/api/core'
import { getCurrentWindow } from '@tauri-apps/api/window'
import { confirm, open, save } from '@tauri-apps/plugin-dialog'
import { desktop } from './desktop'
import { count, defaults, initialQuery } from './model'
import type { ColumnChange, DatasetUpdate, ImportOptions, Preferences, Progress, Query, Selection, Session } from './model'
import { activeSession, focusDataset, setWorkspace, updateSession, workspace } from './workspace'
import type { EditorLayout } from './workspace'

const formats = [{ name: 'Delimited datasets', extensions: ['csv', 'tsv', 'txt'] }]
const outputs = [
  { name: 'Comma-separated values', extensions: ['csv'] },
  { name: 'Tab-separated values', extensions: ['tsv'] },
]
let savingPreferences = Promise.resolve()
let commitInFlight: Promise<boolean> | null = null
let choosingFile = false
let quitting = false

export function feedback(error: unknown) {
  const text = error instanceof Error ? error.message : String(error)
  if (!text.includes('Operation cancelled')) setWorkspace({ notice: { text, error: true } })
}

export async function hydratePreferences() {
  if (!isTauri()) return
  try {
    const persisted = await desktop.preferences()
    if (persisted) setWorkspace({ prefs: { ...defaults, ...persisted } })
  } catch (error) { feedback(error) }
}

export function patchPreferences(patch: Partial<Preferences>) {
  const prefs = { ...workspace().prefs, ...patch }
  setWorkspace({ prefs })
  if (isTauri()) {
    savingPreferences = savingPreferences.then(() => desktop.savePreferences(prefs)).catch(feedback)
  }
}

export function flushPreferences() {
  return savingPreferences
}

function remember(session: Session['data']) {
  patchPreferences({ recent: [
    { path: session.path, name: session.name, options: { headers: session.headers, delimiter: session.delimiter } },
    ...workspace().prefs.recent.filter((entry) => entry.path !== session.path),
  ].slice(0, 12) })
}

async function runJob<T>(label: string, run: (id: string, progress: Channel<Progress>) => Promise<T>) {
  const id = crypto.randomUUID()
  setWorkspace({ notice: null, job: { id, progress: { label, completed: null, total: null } } })
  const channel = new Channel<Progress>((progress) => {
    if (workspace().job?.id === id) setWorkspace({ job: { id, progress } })
  })
  try { return await run(id, channel) }
  finally {
    if (workspace().job?.id === id) setWorkspace({ job: null })
  }
}

export async function chooseFile(advanced = false) {
  if (workspace().job || workspace().writing || choosingFile) return
  if (!isTauri()) {
    feedback('Open the Corpus desktop app to access local files.')
    return
  }
  choosingFile = true
  try {
    const selection = await open({ title: advanced ? 'Open a dataset' : 'Open datasets', filters: formats, multiple: !advanced })
    if (advanced && typeof selection === 'string') setWorkspace({ modal: { importPath: selection } })
    else if (selection) await openPaths(typeof selection === 'string' ? [selection] : selection)
  } catch (error) { feedback(error) }
  finally { choosingFile = false }
}

export async function openPaths(paths: string[]) {
  const failures: string[] = []
  for (const path of new Set(paths)) {
    const message = await openPath(path)
    if (message?.includes('Operation cancelled')) break
    if (message) failures.push(message)
  }
  if (failures.length) feedback(failures.join(' · '))
}

export async function openPath(path: string, options: ImportOptions = { delimiter: null, headers: true }) {
  if (workspace().job || workspace().writing || !await commitDraft() || workspace().job || workspace().writing) return
  try {
    const data = await runJob('Opening dataset', (jobId, progress) => desktop.open(path, options, jobId, progress))
    setWorkspace((state) => ({
      ...focusDataset(state, data.id),
      sessions: state.sessions.some((item) => item.data.id === data.id) ? state.sessions : [...state.sessions, {
        data, query: initialQuery, view: { token: 0, count: data.rows }, selection: null,
        directions: {}, queryStale: false,
      }],
      modal: null,
    }))
    remember(data)
  } catch (error) {
    feedback(error)
    return error instanceof Error ? error.message : String(error)
  }
}

export function select(id: number, selection: Selection) {
  updateSession(id, (session) => ({ ...session, selection }))
}

export async function selectAfterEdit(id: number, selection: Selection) {
  if ((!workspace().draft || await commitDraft()) && await activate(id)) select(id, selection)
}

export async function activate(id: number) {
  if (workspace().job || workspace().writing) return false
  if (workspace().active === id) return true
  if (workspace().draft && !await commitDraft()) return false
  const { job, writing, sessions } = workspace()
  if (job || writing || !sessions.some((session) => session.data.id === id)) return false
  setWorkspace((state) => focusDataset(state, id))
  return true
}

export function setEditorLayout(layout: EditorLayout) {
  const { active, panes, sessions, job, writing } = workspace()
  if (active === null || job || writing) return
  const second = sessions.find(({ data }) => data.id !== active)?.data.id ?? null
  setWorkspace({ layout, panes: layout === 'single' ? null : panes ?? [active, second] })
}

export async function closeSession(id: number) {
  if (workspace().job || workspace().writing) return
  const session = workspace().sessions.find((item) => item.data.id === id)
  if (!session) return
  const hasDraft = id === workspace().active && workspace().draft?.value !== workspace().draft?.initial
  try {
    if ((session.data.state.dirty || hasDraft) && !await confirm(
      `Discard unsaved changes to ${session.data.name}?`,
      { title: 'Close dataset', kind: 'warning', okLabel: 'Discard changes', cancelLabel: 'Keep editing' },
    )) return
    await desktop.close(id)
    setWorkspace(({ active, sessions, draft, panes, layout }) => {
      const next = sessions.filter((item) => item.data.id !== id)
      const index = sessions.findIndex((item) => item.data.id === id)
      let remaining = panes
      let nextActive = active
      if (panes?.includes(id)) {
        const other = panes[0] === id ? panes[1] : panes[0]
        const replacement = next.find(({ data }) => data.id !== other)?.data.id
        remaining = other !== null && replacement !== undefined
          ? (panes[0] === id ? [replacement, other] : [other, replacement]) : null
        if (active === id) nextActive = other ?? replacement ?? null
      } else if (active === id) nextActive = next[Math.min(index, next.length - 1)]?.data.id ?? null
      return {
        sessions: next, active: nextActive, panes: remaining, layout: remaining ? layout : 'single',
        draft: active === id ? null : draft,
      }
    })
  } catch (error) { feedback(error) }
}

export async function quit() {
  if (quitting || workspace().writing) return
  if (workspace().job) {
    feedback('Wait for the current operation or cancel it before closing Corpus.')
    return
  }
  quitting = true
  try {
    const { sessions, draft } = workspace()
    const dirty = sessions.some((session) => session.data.state.dirty) || (draft && draft.value !== draft.initial)
    if (dirty && !await confirm('Discard all unsaved changes?', {
      title: 'Quit Corpus', kind: 'warning', okLabel: 'Discard and quit', cancelLabel: 'Keep editing',
    })) return
    await flushPreferences()
    await getCurrentWindow().destroy()
  } catch (error) { feedback(error) }
  finally { quitting = false }
}

export async function applyQuery(query: Query, id = workspace().active) {
  if (id === null || workspace().job || workspace().writing || !await commitDraft() || workspace().job || workspace().writing) return
  if (!workspace().sessions.some(({ data }) => data.id === id)) return
  try {
    const view = await runJob('Updating view', (jobId, progress) => desktop.query(id, query, jobId, progress))
    updateSession(id, (item) => ({
      ...item, query, view, queryStale: false,
      selection: null,
    }))
  } catch (error) { feedback(error) }
}

function updateEdit(id: number, state: Session['data']['state']) {
  updateSession(id, (item) => ({
    ...item, data: { ...item.data, state },
    queryStale: item.queryStale || (item.data.state.revision !== state.revision && Boolean(item.query.search || item.query.filter || item.query.sort)),
  }))
}

export function commitDraft(): Promise<boolean> {
  if (commitInFlight) return commitInFlight
  const { draft, active, job } = workspace()
  if (!draft || draft.value === draft.initial) {
    if (draft) setWorkspace({ draft: null })
    return Promise.resolve(true)
  }
  if (active === null || active !== draft.datasetId || job) return Promise.resolve(false)

  commitInFlight = (async () => {
    try {
      const state = await desktop.edit(active, draft.row, draft.column, draft.value)
      updateEdit(active, state)
      if (workspace().draft === draft) setWorkspace({ draft: null })
      return true
    } catch (error) {
      feedback(error)
      return false
    }
  })().finally(() => { commitInFlight = null })
  return commitInFlight
}

export async function startGridEdit(session: Session, index: number, column: number, row: number) {
  if (workspace().job || workspace().writing || !await commitDraft()) return
  try {
    const value = await desktop.cell(session.data.id, row, column)
    const current = activeSession()
    if (current?.data.id !== session.data.id || current.selection?.index !== index ||
        current.selection.column !== column || workspace().draft) return
    setWorkspace({ draft: { datasetId: session.data.id, row, column, initial: value, value, origin: 'grid' } })
  } catch (error) { feedback(error) }
}

export async function changeHistory(redo: boolean) {
  return updateDataset((session) => {
    const { id, state } = session.data
    return (redo ? state.canRedo : state.canUndo) ? desktop.history(id, redo) : null
  })
}

export async function changeColumns(change: ColumnChange) {
  return updateDataset(({ data }) => desktop.columns(data.id, change))
}

async function updateDataset(run: (session: Session) => Promise<DatasetUpdate> | null) {
  const id = workspace().active
  if (workspace().job || workspace().writing || !await commitDraft() || workspace().job || workspace().writing) return false
  const session = workspace().sessions.find(({ data }) => data.id === id)
  if (!session) return false
  const request = run(session)
  if (!request) return false
  setWorkspace({ writing: true, notice: null })
  let refresh: Query | null = null
  const { data, query } = session
  try {
    const result = await request
    if (result.view.token === session.view.token) {
      updateEdit(data.id, result.document.state)
    } else {
      const remap = (index: number) => result.document.columnIds.indexOf(data.columnIds[index])
      const filterColumn = query.filter ? remap(query.filter.column) : -1
      const sortColumn = query.sort ? remap(query.sort.column) : -1
      refresh = {
        ...query,
        filter: query.filter && filterColumn >= 0 ? { ...query.filter, column: filterColumn } : null,
        sort: query.sort && sortColumn >= 0 ? { ...query.sort, column: sortColumn } : null,
      }
      updateSession(data.id, (item) => ({
        ...item,
        data: result.document, view: result.view, query: initialQuery, selection: null, queryStale: false,
      }))
    }
  } catch (error) {
    feedback(error)
    return false
  } finally {
    setWorkspace({ writing: false })
  }
  if (refresh && (refresh.search || refresh.filter || refresh.sort || refresh.caseSensitive)) await applyQuery(refresh, data.id)
  return true
}

export async function writeDataset(mode: 'save' | 'saveAs' | 'export') {
  const id = workspace().active
  if (workspace().job || workspace().writing || choosingFile || !await commitDraft() || workspace().job || workspace().writing) return
  const getSession = () => workspace().sessions.find(({ data }) => data.id === id)
  let session = getSession()
  if (!session) return
  if (mode === 'export' && session.queryStale) {
    await applyQuery(session.query, session.data.id)
    session = getSession()
    if (!session || session.queryStale) return
  }
  setWorkspace({ writing: true })
  try {
    const exporting = mode === 'export'
    const isTsv = /\.tsv$/i.test(session.data.name)
    const filters = isTsv && !exporting ? [...outputs].reverse() : outputs
    const base = session.data.name.replace(/\.[^.]+$/, '')
    const path = mode === 'save' ? null : await save({
      title: exporting ? 'Export current view' : 'Save dataset as',
      defaultPath: exporting ? `${base}-export.csv` : session.data.path,
      filters,
    })
    if (mode !== 'save' && !path) return
    const id = session.data.id
    const request = { path, token: exporting ? session.view.token : null, save: !exporting, acceptFormulas: false }
    const execute = () => runJob(exporting ? 'Exporting dataset' : 'Saving dataset', (jobId, progress) => (
      desktop.write(id, request, jobId, progress)
    ))
    let result = await execute()
    if (result.kind === 'formula') {
      const where = result.row === 0 ? 'a column header' : `source row ${count.format(result.row)}`
      const approved = await confirm(
        `A value in ${where} could be interpreted as a formula by spreadsheet software. Export the original cell values?`,
        { title: 'Spreadsheet formula warning', kind: 'warning', okLabel: 'Export original values', cancelLabel: 'Cancel' },
      )
      if (!approved) return
      request.acceptFormulas = true
      result = await execute()
    }
    if (result.kind === 'written') {
      if (exporting) setWorkspace({ notice: { text: `Exported ${count.format(result.rows)} rows` } })
      else {
        const { document } = result
        updateSession(id, (item) => ({ ...item, data: document }))
        remember(document)
        setWorkspace({ notice: { text: `Saved ${document.name}` } })
      }
    }
  } catch (error) { feedback(error) }
  finally { setWorkspace({ writing: false }) }
}
