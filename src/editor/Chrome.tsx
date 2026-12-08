import { useRef, useState } from 'react'
import type { PointerEvent, ReactNode } from 'react'
import {
  ArrowDownToLine, Braces, Check, ChevronDown, ChevronLeft, ChevronRight, CircleAlert, Columns2, Columns3, FilterIcon,
  FolderOpen, PanelLeftClose, PanelLeftOpen, PanelRight, Plus, Redo2, Rows2, Save, Search, Settings2, Square, Table2, Undo2, X,
} from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import corpusIcon from '../../src-tauri/icons/128x128@2x.png'
import { activate, applyQuery, changeHistory, chooseFile, closeSession, openPath, patchPreferences, setEditorLayout, writeDataset } from '../actions'
import { desktop } from '../desktop'
import { columnName, count, delimiters, filterNames, formatBytes } from '../model'
import type { Session } from '../model'
import { acceptWorkspaceDrag, dropWorkspaceItem, expandWorkspaceFolder, pathItem, placeWorkspaceItems, startWorkspaceItemDrag } from '../workspaceLibrary'
import { setWorkspace, useWorkspace } from '../workspace'
import { segmentSize } from './Grid'
import { FinderDrag, WorkspaceLibrary } from './WorkspaceLibrary'

export const FileIcon = Table2
const sidebarToggleId = 'workspace-sidebar-toggle'

export function ResizePanel({ side, width, onResize, onEnd, children }: {
  side: 'left' | 'right'; width: number; onResize: (width: number) => void; onEnd: (width: number) => void; children: ReactNode
}) {
  const start = useRef<{ pointer: number; width: number; next: number } | null>(null)
  const min = side === 'left' ? 165 : 255
  const max = side === 'left' ? 310 : 460
  const clamp = (value: number) => Math.max(min, Math.min(max, value))
  function resize(event: PointerEvent<HTMLDivElement>) {
    if (!start.current) return
    const delta = event.clientX - start.current.pointer
    start.current.next = clamp(start.current.width + delta * (side === 'left' ? 1 : -1))
    onResize(start.current.next)
  }
  function finish() {
    if (!start.current) return
    onEnd(start.current.next)
    start.current = null
  }
  return <div className={`pane-frame pane-${side}`} style={{ width, '--pane-min': `${min}px` } as React.CSSProperties}>
    {children}
    <div className="pane-handle" tabIndex={0} role="separator" aria-label={`Resize ${side === 'left' ? 'sidebar' : 'inspector'}`}
      aria-orientation="vertical" aria-valuemin={min} aria-valuemax={max} aria-valuenow={width}
      onPointerDown={(event) => {
        if (event.button !== 0) return
        event.preventDefault()
        event.currentTarget.setPointerCapture(event.pointerId)
        start.current = { pointer: event.clientX, width, next: width }
      }}
      onPointerMove={resize} onPointerUp={finish} onLostPointerCapture={finish}
      onKeyDown={(event) => {
        if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return
        event.preventDefault()
        const sign = (side === 'left' ? 1 : -1) * (event.key === 'ArrowRight' ? 1 : -1)
        const next = clamp(width + sign * 12)
        onResize(next)
        onEnd(next)
      }} />
  </div>
}

export function Sidebar({ dropTarget }: { dropTarget?: string | null }) {
  const recents = useWorkspace((state) => state.prefs.recent)
  const busy = useWorkspace((state) => Boolean(state.job) || state.writing)
  return <aside className="sidebar" aria-label="Workspace" data-workspace-drop-root
    onDragOver={acceptWorkspaceDrag} onDrop={(event) => dropWorkspaceItem(event, null)}>
    <div className="brand">
      <span>Corpus</span>
      <div className="brand-actions">
        <Button size="icon-sm" variant="outline" className="brand-open tool-button" title="Open dataset" aria-label="Open dataset"
          disabled={busy} onClick={() => void chooseFile()}><Plus /></Button>
        <Button size="icon-sm" variant="outline" className="tool-button" title="Collapse sidebar (⌘B)" aria-label="Collapse sidebar"
          onClick={() => {
            document.getElementById(sidebarToggleId)?.focus()
            patchPreferences({ sidebar: false })
          }}><PanelLeftClose /></Button>
      </div>
    </div>
    <div className="sidebar-scroll">
      <WorkspaceLibrary dropTarget={dropTarget} />
      <section>
        <h2>Recent files</h2>
        {recents.length === 0 && <p className="sidebar-empty">Files you open appear here.</p>}
        {recents.map(({ path, name, options }) => <div className="library-row" key={path}>
          <button className="file-entry" title={path} draggable={!busy} disabled={busy} onClick={() => void openPath(path, options)}
            onDragStart={(event) => startWorkspaceItemDrag(event, { ...pathItem({ path, name, directory: false }), options })}>
            <FileIcon /><span className="truncate">{name}</span>
          </button>
          {!busy && <FinderDrag name={name} item={() => ({ name, path, children: [] })} />}
        </div>)}
      </section>
    </div>
    <button className="settings-entry" title="Settings" onClick={() => setWorkspace({ modal: 'settings' })}><Settings2 />Settings</button>
  </aside>
}

export function Tabs() {
  const sessions = useWorkspace((state) => state.sessions)
  const active = useWorkspace((state) => state.active)
  const layout = useWorkspace((state) => state.layout)
  const panes = useWorkspace((state) => state.panes)
  const busy = useWorkspace((state) => Boolean(state.job) || state.writing)
  const gesture = useRef<{ x: number; y: number; moved: boolean } | null>(null)
  const suppressClick = useRef(false)
  return <div className="tab-strip">
    {sessions.length === 0 && <div className="welcome-tab"><Table2 /> Welcome</div>}
    <div className="tabs" role="tablist" aria-label="Open datasets">
      {sessions.map(({ data }) => <div key={data.id} className={`dataset-tab${data.id === active ? ' active-tab' : ''}`}
        data-dataset-tab={data.id}
        data-visible={panes?.includes(data.id) || undefined}
        >
        <button className="dataset-tab-name" type="button" role="tab" aria-selected={data.id === active}
          onPointerDown={(event) => {
            if (event.button !== 0) return
            gesture.current = { x: event.clientX, y: event.clientY, moved: false }
            suppressClick.current = false
            event.currentTarget.setPointerCapture(event.pointerId)
          }}
          onLostPointerCapture={() => { gesture.current = null }}
          onPointerMove={(event) => {
            const start = gesture.current
            if (start && Math.hypot(event.clientX - start.x, event.clientY - start.y) >= 5) start.moved = true
          }}
          onPointerUp={(event) => {
            if (!gesture.current?.moved || event.button !== 0) return
            suppressClick.current = true
            const hit = document.elementFromPoint(event.clientX, event.clientY)
            if (hit?.closest('[data-workspace-drop-root]')) {
              const parent = hit.closest<HTMLElement>('[data-workspace-folder]')?.dataset.workspaceFolder ?? null
              placeWorkspaceItems([{
                ...pathItem({ path: data.path, name: data.name, directory: false }),
                options: { delimiter: data.delimiter, headers: data.headers },
              }], parent)
              if (parent !== null) expandWorkspaceFolder(parent)
              return
            }
            const to = hit?.closest<HTMLElement>('[data-dataset-tab]')?.dataset.datasetTab
            if (!to || Number(to) === data.id) return
            setWorkspace(({ sessions: items }) => {
              const order = [...items]
              const start = order.findIndex((item) => item.data.id === data.id)
              const end = order.findIndex((item) => item.data.id === Number(to))
              if (start < 0 || end < 0) return {}
              order.splice(end, 0, ...order.splice(start, 1))
              return { sessions: order }
            })
          }}
          disabled={busy} title={data.path} onClick={(event) => { if (!suppressClick.current || event.detail === 0) void activate(data.id) }}>
          <FileIcon /><span className="truncate">{data.name}</span>
          {data.state.dirty && <i className="dirty-dot" aria-label="Unsaved changes" />}
        </button>
        <Button variant="ghost" size="icon-xs" className="tab-close" aria-label={`Close ${data.name}`}
          disabled={busy} onClick={() => void closeSession(data.id)}><X /></Button>
      </div>)}
    </div>
    {sessions.length > 0 && <div className="tab-layout" role="group" aria-label="Editor layout">
      <Button variant="outline" size="icon-xs" className="tool-button" disabled={busy || layout === 'single'}
        title="Single pane" aria-label="Single pane" aria-pressed={layout === 'single'} onClick={() => setEditorLayout('single')}><Square /></Button>
      <Button variant="outline" size="icon-xs" className="tool-button" disabled={busy}
        title="Split side by side" aria-label="Split side by side" aria-pressed={layout === 'side'} onClick={() => setEditorLayout('side')}><Columns2 /></Button>
      <Button variant="outline" size="icon-xs" className="tool-button" disabled={busy}
        title="Split top and bottom" aria-label="Split top and bottom" aria-pressed={layout === 'stack'} onClick={() => setEditorLayout('stack')}><Rows2 /></Button>
    </div>}
  </div>
}

function SearchField({ session, disabled }: { session?: Session; disabled: boolean }) {
  const [value, setValue] = useState(session?.query.search ?? '')
  return <form className="search-field" role="search" onSubmit={(event) => {
    event.preventDefault()
    if (session) void applyQuery({ ...session.query, search: value })
  }}>
    <Search size={15} />
    <Input id="dataset-search" placeholder="Search rows…" aria-label="Search rows" value={value} dir="auto"
      disabled={disabled || !session} onChange={(event) => setValue(event.target.value)} title="Press Enter to search" />
    {value ? <button className="search-clear" type="button" aria-label="Clear search" disabled={disabled} onClick={() => {
      setValue('')
      if (session?.query.search) void applyQuery({ ...session.query, search: '' })
    }}><X size={13} /></button> : <kbd aria-hidden="true">⌘ F</kbd>}
  </form>
}

export function Toolbar({ session }: { session?: Session }) {
  const busy = useWorkspace((state) => Boolean(state.job) || state.writing)
  const sidebar = useWorkspace((state) => state.prefs.sidebar)
  const inspector = useWorkspace((state) => state.prefs.inspector)
  const draftChanged = useWorkspace((state) => state.draft?.initial !== state.draft?.value)
  const state = session?.data.state
  const sidebarAction = sidebar ? 'Collapse sidebar' : 'Show sidebar'
  return <div className="toolbar" aria-label="Dataset actions">
    <Button id={sidebarToggleId} className="tool-button icon-button" variant="ghost" size="icon-sm"
      title={`${sidebarAction} (⌘B)`} aria-label={sidebarAction} aria-expanded={sidebar}
      onClick={() => patchPreferences({ sidebar: !sidebar })}>{sidebar ? <PanelLeftClose /> : <PanelLeftOpen />}</Button>
    <div className="toolbar-group">
      <Button className="tool-button labeled-tool" variant="outline" title="Open dataset (⌘O)" disabled={busy}
        onClick={() => void chooseFile()}><FolderOpen /><span>Open</span></Button>
      <Button className="tool-button import-button" variant="outline" size="icon-sm" title="Open with import options"
        aria-label="Open with import options" disabled={busy} onClick={() => void chooseFile(true)}><ChevronDown /></Button>
    </div>
    <div className="toolbar-group">
      <Button className="tool-button labeled-tool" variant="outline" title="Save (⌘S)" disabled={busy || !(state?.dirty || draftChanged)}
        onClick={() => void writeDataset('save')}><Save /><span>Save</span></Button>
      <Button className="tool-button import-button" variant="outline" size="icon-sm" title="Save As (⇧⌘S)"
        aria-label="Save As" disabled={busy || !session} onClick={() => void writeDataset('saveAs')}><ChevronDown /></Button>
    </div>
    <div className="toolbar-group history-buttons">
      <Button className="tool-button" variant="outline" size="icon-sm" aria-label="Undo" title="Undo"
        disabled={busy || !state?.canUndo} onClick={() => void changeHistory(false)}><Undo2 /></Button>
      <Button className="tool-button" variant="outline" size="icon-sm" aria-label="Redo" title="Redo"
        disabled={busy || !state?.canRedo} onClick={() => void changeHistory(true)}><Redo2 /></Button>
    </div>
    <SearchField key={`${session?.data.id}:${session?.query.search}`} session={session} disabled={busy} />
    <Button className={`tool-button labeled-tool${session?.query.filter ? ' active-tool' : ''}`} variant="outline"
      disabled={busy || !session} title="Filter rows" onClick={() => setWorkspace({ modal: 'filter' })}><FilterIcon /><span>Filter</span></Button>
    <Button className="tool-button labeled-tool" variant="outline" disabled={busy || !session} title="Add or delete columns"
      onClick={() => setWorkspace({ modal: 'columns' })}><Columns3 /><span>Columns</span></Button>
    <Button className="tool-button labeled-tool" variant="outline" disabled={busy || !session} title="Export current view"
      onClick={() => void writeDataset('export')}><ArrowDownToLine /><span>Export</span></Button>
    <Button className={`tool-button inspector-toggle${inspector && session ? ' active-tool' : ''}`} variant="outline" size="icon-sm"
      aria-pressed={inspector && Boolean(session)} aria-label="Toggle record inspector" title="Record inspector" disabled={!session}
      onClick={() => patchPreferences({ inspector: !inspector })}><PanelRight /></Button>
  </div>
}

export function DatasetHeading({ session }: { session: Session }) {
  const { data, query, queryStale } = session
  const busy = useWorkspace((state) => Boolean(state.job) || state.writing)
  return <header className="dataset-heading">
    <div className="heading-name"><h1 title={data.path}>{data.name}</h1>
      <p>{data.delimiter === 'tab' ? 'TSV' : 'CSV'} <span>·</span> UTF-8{data.bom ? ' BOM' : ''}</p>
    </div>
    <div className="view-filters">
      {query.search && <button className="view-filter" disabled={busy} title="Clear search" onClick={() => void applyQuery({ ...query, search: '' }, data.id)}>
        <Search /><bdi>{query.search}</bdi><X />
      </button>}
      {query.filter && <button className="view-filter" disabled={busy} title="Clear filter" onClick={() => void applyQuery({ ...query, filter: null }, data.id)}>
        <FilterIcon /><bdi>{columnName(data.columns[query.filter.column], query.filter.column)} {filterNames[query.filter.operator].toLowerCase()} {query.filter.value}</bdi><X />
      </button>}
      {queryStale && <button className="view-filter stale-filter" title="Reapply search, filter and sort" disabled={busy} onClick={() => void applyQuery(query, data.id)}>
        Refresh view
      </button>}
    </div>
  </header>
}

export function Welcome() {
  const busy = useWorkspace((state) => Boolean(state.job))
  return <section className="welcome">
    <img className="welcome-icon" src={corpusIcon} alt="" width={80} height={80} />
    <h1>Open a dataset</h1>
    <p>Drop a CSV or TSV file here, or choose one from your Mac.</p>
    <div className="welcome-actions">
      <Button disabled={busy} onClick={() => void chooseFile()}><FolderOpen /> Open dataset <kbd>⌘ O</kbd></Button>
      <Button disabled={busy} variant="ghost" onClick={() => void chooseFile(true)}>Import options</Button>
    </div>
  </section>
}

export function StatusBar({ session, segment, setSegment, active = true }: { session?: Session; segment: number; setSegment: (value: number) => void; active?: boolean }) {
  const job = useWorkspace((state) => active ? state.job : null)
  const notice = useWorkspace((state) => active ? state.notice : null)
  const writing = useWorkspace((state) => state.writing)
  const draft = useWorkspace((state) => state.draft?.datasetId === session?.data.id && state.draft?.value !== state.draft?.initial)
  const data = session?.data
  const dirty = data?.state.dirty || draft
  const viewCount = session?.view.count ?? 0
  const segmented = viewCount > segmentSize
  const percent = job && job.progress.completed !== null && job.progress.total ? job.progress.completed / job.progress.total * 100 : undefined
  return <>
    {notice?.error && <div className="status-alert" role="alert">
      <CircleAlert size={16} /><span>{notice.text}</span>
      <Button variant="ghost" size="icon-xs" aria-label="Dismiss message" onClick={() => setWorkspace({ notice: null })}><X /></Button>
    </div>}
    <footer className="status-bar">
      {data && <>
        <span>{count.format(data.rows)} rows</span>
        {viewCount !== data.rows && <span>{count.format(viewCount)} matching</span>}
        <span>{count.format(data.columns.length)} columns</span>
        {session.selection && <span>1 selected</span>}
        <span className="status-detail">{formatBytes(data.bytes)}</span>
        <span className="status-detail">UTF-8{data.bom ? ' BOM' : ''}</span>
        <span className="status-detail">{delimiters[data.delimiter]}</span>
      </>}
      {segmented && <div className="status-pages">
        <button aria-label="Previous row range" disabled={segment === 0 || Boolean(job) || writing} onClick={() => setSegment(segment - 1)}><ChevronLeft /></button>
        <button title="Go to record" disabled={Boolean(job)} onClick={() => {
          if (data) void activate(data.id).then((ok) => { if (ok) setWorkspace({ modal: 'jump' }) })
        }}>
          {count.format(segment * segmentSize + 1)}–{count.format(Math.min((segment + 1) * segmentSize, viewCount))}
        </button>
        <button aria-label="Next row range" disabled={(segment + 1) * segmentSize >= viewCount || Boolean(job) || writing} onClick={() => setSegment(segment + 1)}><ChevronRight /></button>
      </div>}
      {job ? <div className="operation" role="status">
        <progress max={100} value={percent} aria-label={job.progress.label} /><span>{job.progress.label}{percent === undefined ? '…' : ` ${Math.floor(percent)}%`}</span>
        <button className="text-button" onClick={() => void desktop.cancel(job.id)}>Cancel</button>
      </div> : <div className="status-message" role="status">
        {notice && !notice.error ? <><Check />{notice.text}</> : data ? (
          dirty ? <><i className="dirty-dot" />Unsaved changes</> : <><Check />All changes saved</>
        ) : <><Braces /> CSV and TSV</>}
      </div>}
    </footer>
  </>
}
