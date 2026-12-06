import type { DragEvent } from 'react'
import { feedback, openPath, patchPreferences } from './actions'
import { desktop } from './desktop'
import type { WorkspaceItem, WorkspacePath } from './model'
import { workspace } from './workspace'

export const workspaceItemMime = 'application/x-corpus-workspace-item'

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
  patchPreferences({ workspaceItems: [...workspaceItems, { id: 'group:' + crypto.randomUUID(), parent: null, name, kind: 'folder' }] })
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
}

export async function dropWorkspacePaths(paths: string[], target?: string | null) {
  try {
    const entries = await desktop.workspacePaths(paths)
    if (!entries.length) {
      feedback('Drop a folder or a CSV, TSV, or delimited text file.')
      return
    }
    if (target !== undefined) {
      placeWorkspaceItems(entries.map((entry) => pathItem(entry)), target)
      return
    }
    placeWorkspaceItems(entries.filter((entry) => entry.directory).map((entry) => pathItem(entry)), null, false)
    for (const entry of entries) if (!entry.directory) await openPath(entry.path)
  } catch (error) { feedback(error) }
}
