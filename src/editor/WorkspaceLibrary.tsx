import { useMemo, useRef, useState } from 'react'
import type { PointerEvent } from 'react'
import { ArrowUpRight, ChevronDown, ChevronRight, Folder, FolderOpen, FolderPlus, Table2, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { activate, feedback, openPath } from '../actions'
import { desktop } from '../desktop'
import type { WorkspaceDrag, WorkspaceItem } from '../model'
import { acceptWorkspaceDrag, addWorkspaceFolder, dropWorkspaceItem, pathItem, placeWorkspaceItems, removeWorkspaceItem, workspaceItemMime } from '../workspaceLibrary'
import { useWorkspace } from '../workspace'

export function FinderDrag({ name, item }: { name: string; item: () => WorkspaceDrag }) {
  const start = useRef<{ x: number; y: number } | null>(null)
  function move(event: PointerEvent<HTMLButtonElement>) {
    if (!start.current || !(event.buttons & 1)) return
    if (Math.hypot(event.clientX - start.current.x, event.clientY - start.current.y) < 5) return
    start.current = null
    event.currentTarget.releasePointerCapture(event.pointerId)
    void desktop.startWorkspaceDrag(item()).catch(feedback)
  }
  return <button type="button" className="library-tool finder-drag" draggable={false}
    aria-label={`Drag ${name} to Finder`} title="Drag to Finder"
    onPointerDown={(event) => {
      if (event.button !== 0) return
      start.current = { x: event.clientX, y: event.clientY }
      event.currentTarget.setPointerCapture(event.pointerId)
    }}
    onPointerMove={move} onLostPointerCapture={() => { start.current = null }}><ArrowUpRight /></button>
}

export function WorkspaceLibrary({ dropTarget }: { dropTarget: string | null | undefined }) {
  const saved = useWorkspace((state) => state.prefs.workspaceItems)
  const sessions = useWorkspace((state) => state.sessions)
  const active = useWorkspace((state) => state.active)
  const busy = useWorkspace((state) => Boolean(state.job) || state.writing)
  const [expanded, setExpanded] = useState(() => new Set<string>())
  const [loading, setLoading] = useState(() => new Set<string>())
  const [creating, setCreating] = useState(false)
  const [name, setName] = useState('')
  const { tree, savedIds, sessionsByPath } = useMemo(() => {
    const tree = new Map<string | null, WorkspaceItem[]>()
    const savedIds = new Set(saved.map((item) => item.id))
    const sessionsByPath = new Map(sessions.map(({ data }) => [data.path, data]))
    const items = [...saved]
    for (const { data } of sessions) {
      const item = pathItem({ path: data.path, name: data.name, directory: false })
      if (!savedIds.has(item.id)) items.push({ ...item, options: { delimiter: data.delimiter, headers: data.headers } })
    }
    for (const item of items) {
      const siblings = tree.get(item.parent)
      if (siblings) siblings.push(item)
      else tree.set(item.parent, [item])
    }
    return { tree, savedIds, sessionsByPath }
  }, [saved, sessions])

  function openFolder(item: WorkspaceItem) {
    setExpanded((current) => new Set(current).add(item.id))
    if (item.kind !== 'folder' || !item.path || loading.has(item.id)) return
    setLoading((current) => new Set(current).add(item.id))
    void desktop.workspaceChildren(item.path).then((entries) => {
      placeWorkspaceItems(entries.map((entry) => pathItem(entry, item.id)), item.id, false)
    }).catch(feedback).finally(() => setLoading((current) => {
      const next = new Set(current)
      next.delete(item.id)
      return next
    }))
  }

  function dragItem(item: WorkspaceItem): WorkspaceDrag {
    return { name: item.name, path: item.path, children: item.path ? [] : (tree.get(item.id) ?? []).map(dragItem) }
  }

  function row(item: WorkspaceItem, depth: number) {
    const session = item.kind === 'file' ? sessionsByPath.get(item.path) : undefined
    const isActive = session !== undefined && active === session.id
    const folder = item.kind === 'folder'
    const open = folder && expanded.has(item.id)
    const Icon = folder ? (open ? FolderOpen : Folder) : Table2
    const Disclosure = open ? ChevronDown : ChevronRight
    const children = tree.get(item.id) ?? []
    return <div key={item.id} className="library-branch">
      <div className={`library-row${dropTarget === item.id ? ' library-drop-target' : ''}`}
        style={{ paddingInlineStart: Math.min(depth, 8) * 13 }}
        data-workspace-folder={folder ? item.id : undefined}
        onDragOver={folder ? (event) => { if (acceptWorkspaceDrag(event)) event.stopPropagation() } : undefined}
        onDrop={folder ? (event) => { if (dropWorkspaceItem(event, item.id)) openFolder(item) } : undefined}>
        <button type="button" className={`file-entry${isActive ? ' current' : ''}`}
          title={item.path ?? item.name} draggable={!busy}
          aria-expanded={folder ? open : undefined} aria-current={isActive ? 'page' : undefined}
          disabled={busy}
          onDragStart={(event) => {
            event.dataTransfer.effectAllowed = 'move'
            event.dataTransfer.setData(workspaceItemMime, JSON.stringify(item))
          }}
          onClick={() => {
            if (item.kind === 'file') {
              if (session) void activate(session.id)
              else void openPath(item.path, item.options)
            } else if (open) {
              setExpanded((current) => {
                const next = new Set(current)
                next.delete(item.id)
                return next
              })
            } else openFolder(item)
          }}>
          {folder && <Disclosure className="library-disclosure" />}<Icon /><span className="truncate">{item.name}</span>
          {session?.state.dirty && <i className="dirty-dot" aria-label="Unsaved" />}
        </button>
        {!busy && <FinderDrag name={item.name} item={() => dragItem(item)} />}
        {!busy && savedIds.has(item.id) && <button type="button" className="library-tool"
          aria-label={`Remove ${item.name} from workspace`} title="Remove from workspace" onClick={() => removeWorkspaceItem(item.id)}><X /></button>}
      </div>
      {open && (children.length
        ? children.map((child) => row(child, depth + 1))
        : <p className="sidebar-empty" style={{ paddingInlineStart: Math.min(depth + 1, 8) * 13 }}>{loading.has(item.id) ? 'Loading…' : 'Drop files or folders here.'}</p>)}
    </div>
  }

  const root = tree.get(null) ?? []
  return <section className={dropTarget === null ? 'library-drop-target' : undefined}>
    <div className="library-heading">
      <h2>Workspace</h2>
      <Button type="button" size="icon-xs" variant="outline" className="library-tool"
        title="New workspace folder" aria-label="New workspace folder" disabled={busy} onClick={() => { setName(''); setCreating(true) }}>
        <FolderPlus />
      </Button>
    </div>
    {creating && <form className="library-create" onSubmit={(event) => {
      event.preventDefault()
      if (addWorkspaceFolder(name.trim())) setCreating(false)
    }}>
      <Input autoFocus aria-label="Folder name" placeholder="Folder name" value={name} maxLength={80}
        onChange={(event) => setName(event.target.value)} onKeyDown={(event) => { if (event.key === 'Escape') { event.stopPropagation(); setCreating(false) } }} />
      <Button type="submit" variant="outline" size="xs" disabled={!name.trim()}>Add</Button>
    </form>}
    {root.length ? root.map((item) => row(item, 0)) : <p className="sidebar-empty">Drop files or folders here.</p>}
  </section>
}
