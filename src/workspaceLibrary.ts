import type { DragEvent } from 'react'
import { open } from '@tauri-apps/plugin-dialog'
import { feedback, openPaths, patchPreferences } from './actions'
import { desktop } from './desktop'
import type { WorkspaceItem, WorkspacePath } from './model'
import { setWorkspace, workspace } from './workspace'

export const workspaceItemMime = 'application/x-corpus-workspace-item'

export function startWorkspaceItemDrag(event: DragEvent, item: WorkspaceItem) {
  event.dataTransfer.effectAllowed = 'move'
  event.dataTransfer.setData(workspaceItemMime, JSON.stringify(item))
}

export function acceptWorkspaceDrag(event: DragEvent) {
  if (!event.dataTransfer.types.includes(workspaceItemMime)) return false
  event.preventDefault()
  event.dataTransfer.dropEffect = 'move'
  return true
}

export function dropWorkspaceItem(event: DragEvent, parent: string | null) {
  if (!acceptWorkspaceDrag(event)) return false
  event.stopPropagation()
  try {
    const item = JSON.parse(event.dataTransfer.getData(workspaceItemMime)) as WorkspaceItem
    placeWorkspaceItems([item], parent)
    if (parent !== null) expandWorkspaceFolder(parent)
  } catch (error) { feedback(error) }
  return true
}

export function pathItem(entry: WorkspacePath & { directory: false }, parent?: string | null): Extract<WorkspaceItem, { kind: 'file' }>
export function pathItem(entry: WorkspacePath, parent?: string | null): WorkspaceItem
export function pathItem({ path, name, directory }: WorkspacePath, parent: string | null = null): WorkspaceItem {
  const base = { id: 'path:' + path, parent, name, path }
  return directory ? { ...base, kind: 'folder' } : { ...base, kind: 'file' }
}

export function addWorkspaceFolder(name: string) {
  if (!name || name === '.' || name === '..' || /[/\\:]/.test(name) || [...name].some((char) => char.charCodeAt(0) < 32)) {
    feedback('Enter a folder name without slashes, colons, or control characters.')
    return false
  }
  const { workspaceItems } = workspace().prefs
  const id = 'group:' + crypto.randomUUID()
  patchPreferences({ workspaceItems: [...workspaceItems, { id, parent: null, name, kind: 'folder' }] })
  expandWorkspaceFolder(id)
  return true
}

export function placeWorkspaceItems(incoming: WorkspaceItem[], parent: string | null, move = true) {
  const original = workspace().prefs.workspaceItems
  const items = new Map(original.map((item) => [item.id, item]))
  if (parent !== null && items.get(parent)?.kind !== 'folder') return
  const ancestors = new Set<string>()
  for (let id = parent; id !== null && !ancestors.has(id); id = items.get(id)?.parent ?? null) ancestors.add(id)
  let changed = false
  for (const entry of incoming) {
    const existing = items.get(entry.id)
    if (ancestors.has(entry.id) || (existing && (!move || existing.parent === parent))) continue
    items.set(entry.id, { ...(existing ?? entry), parent })
    changed = true
  }
  if (changed) patchPreferences({ workspaceItems: [...items.values()] })
}

export function removeWorkspaceItem(id: string) {
  const { workspaceItems } = workspace().prefs
  const removed = workspaceItems.find((item) => item.id === id)
  if (!removed) return
  patchPreferences({ workspaceItems: workspaceItems.filter((item) => item.id !== id)
    .map((item) => item.parent === id ? { ...item, parent: removed.parent } : item) })
  collapseWorkspaceFolder(id)
}

export function collapseWorkspaceFolder(id: string) {
  setWorkspace(({ openFolders }) => {
    const copy = { ...openFolders }
    delete copy[id]
    return { openFolders: copy }
  })
}

export function expandWorkspaceFolder(id: string) {
  if (workspace().openFolders[id]) return
  const folder = workspace().prefs.workspaceItems.find((item) => item.id === id)
  if (folder?.kind !== 'folder') return
  const { path } = folder
  setWorkspace(({ openFolders }) => ({ openFolders: { ...openFolders, [id]: path ? 'loading' : 'open' } }))
  if (!path) return
  void desktop.workspaceChildren(path).then((entries) => {
    const items = workspace().prefs.workspaceItems
    const saved = new Map(items.map((item) => [item.id, item]))
    const linked = new Set(items.filter((item) => item.parent === id).map((item) => item.path))
    const children = entries.filter((entry) => !linked.has(entry.path)).map((entry) => {
      const item = pathItem(entry, id)
      // A file already organized elsewhere should still appear in its Finder folder.
      const existing = saved.get(item.id)
      return existing ? { ...item, id: 'link:' + JSON.stringify([id, entry.path]) } : item
    })
    placeWorkspaceItems(children, id, false)
  }).catch((error: unknown) => feedback(`Could not read ${folder.name}. ${error}`)).finally(() => {
    setWorkspace(({ openFolders }) => openFolders[id] === 'loading' ? { openFolders: { ...openFolders, [id]: 'open' } } : {})
  })
}

export async function chooseWorkspaceItems(parent: string | null, directory = false) {
  try {
    const selection = await open({
      title: directory ? 'Link Finder folders' : 'Add files to workspace folder',
      directory,
      multiple: true,
      filters: directory ? undefined : [{ name: 'Delimited datasets', extensions: ['csv', 'tsv', 'txt'] }],
    })
    if (selection?.length) await dropWorkspacePaths(selection, parent)
  } catch (error) { feedback(error) }
}

export async function dropWorkspacePaths(paths: string[], target?: string | null) {
  try {
    const entries = await desktop.workspacePaths(paths)
    if (!entries.length) {
      feedback('Drop a folder or a CSV, TSV, or delimited text file.')
      return
    }
    if (target !== undefined) {
      const items = entries.map((entry) => pathItem(entry))
      placeWorkspaceItems(items, target)
      if (target !== null) expandWorkspaceFolder(target)
      if (items.length === 1 && items[0].kind === 'folder') expandWorkspaceFolder(items[0].id)
      return
    }
    const folders = entries.filter((entry) => entry.directory).map((entry) => pathItem(entry))
    placeWorkspaceItems(folders, null, false)
    if (folders.length === 1) expandWorkspaceFolder(folders[0].id)
    if (folders.length && !workspace().prefs.sidebar) patchPreferences({ sidebar: true })
    await openPaths(entries.filter((entry) => !entry.directory).map((entry) => entry.path))
  } catch (error) { feedback(error) }
}
