import { memo, useEffect, useState } from 'react'
import type { CSSProperties } from 'react'
import { ChevronLeft, ChevronRight, Maximize2, PanelRightClose, Rows3 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Textarea } from '@/components/ui/textarea'
import { commitDraft, feedback, patchPreferences, selectAfterEdit } from '../actions'
import { desktop } from '../desktop'
import { columnName, count } from '../model'
import type { Direction, RecordData, Session } from '../model'
import { setWorkspace, updateSession, useWorkspace, workspace } from '../workspace'
import { handleFieldZoom } from './fieldZoom'
import { ZoomControls } from './ZoomControls'

export const Inspector = memo(function Inspector({ session }: { session: Session }) {
  const { data, view, selection, directions } = session
  const index = selection?.index
  const zoom = useWorkspace((state) => state.prefs.inspectorZoom)
  const paused = useWorkspace((state) => Boolean(state.job) || state.writing)
  const [loaded, setLoaded] = useState<{ key: string; row: RecordData }>()
  const key = `${data.id}:${view.token}:${data.state.revision}:${index}`
  const record = loaded?.key === key ? loaded.row : undefined
  const { id } = data
  const { token } = view
  const setZoom = (inspectorZoom: number) => patchPreferences({ inspectorZoom })
  useEffect(() => {
    if (index === undefined || paused) return
    let active = true
    void desktop.row(id, token, index).then(
      (row) => { if (active) setLoaded({ key, row }) },
      (error: unknown) => { if (active) feedback(error) },
    )
    return () => { active = false }
  }, [id, index, key, paused, token])

  function navigate(change: number) {
    if (index === undefined) return
    const next = index + change
    if (next >= 0 && next < view.count) void selectAfterEdit(id, { index: next, column: selection?.column ?? 0 })
  }

  return <aside className="inspector" aria-label="Record inspector" style={{ '--field-zoom': zoom / 100 } as CSSProperties}
    onKeyDown={(event) => handleFieldZoom(event, zoom, setZoom)}>
    <header className="inspector-header">
      <h2>Record inspector</h2>
      <Button size="icon-sm" variant="ghost" className="icon-button" aria-label="Close inspector" title="Close inspector"
        onClick={() => { void commitDraft().then((ok) => { if (ok) patchPreferences({ inspector: false }) }) }}>
        <PanelRightClose />
      </Button>
    </header>
    <div className="record-navigation">
      <Button variant="outline" size="icon-sm" className="tool-button" disabled={paused || index === undefined || index === 0}
        aria-label="Previous record" onClick={() => navigate(-1)}><ChevronLeft /></Button>
      <button className="record-jump" title="Jump to record" disabled={!view.count || paused}
        onClick={() => setWorkspace({ modal: 'jump' })}>{index === undefined ? 'Select a record' : `Record ${count.format(index + 1)}`}</button>
      <Button variant="outline" size="icon-sm" className="tool-button" disabled={paused || index === undefined || index >= view.count - 1}
        aria-label="Next record" onClick={() => navigate(1)}><ChevronRight /></Button>
    </div>
    <div className="inspector-zoom">
      <span>Text size</span><ZoomControls value={zoom} setValue={setZoom} />
    </div>
    <div className="inspector-fields" key={`${data.id}:${token}:${index}`}>
      {index === undefined && <div className="inspector-empty">
        <Rows3 size={21} />
        <p>Select a row to read and edit its fields.</p>
        {view.count > 0 && <button className="text-button" onClick={() => void selectAfterEdit(id, { index: 0, column: 0 })}>Open first record</button>}
      </div>}
      {index !== undefined && !record && <p className="inspector-empty" role="status">Loading record…</p>}
      {record?.cells.map((value, column) => {
        const label = columnName(data.columns[column], column)
        const columnId = data.columnIds[column]
        return <InspectorField key={columnId} id={id} label={label} row={record.id} column={column}
          value={value} direction={directions[columnId] ?? 'auto'} paused={paused}
          setDirection={(direction) => updateSession(id, (item) => ({ ...item, directions: { ...item.directions, [columnId]: direction } }))} />
      })}
    </div>
  </aside>
})

const InspectorField = memo(function InspectorField({ id, label, row, column, value, direction, paused, setDirection }: {
  id: number; label: string; row: number; column: number; value: string; direction: Direction; paused: boolean; setDirection: (value: Direction) => void
}) {
  const draft = useWorkspace((state) => state.draft?.origin === 'inspector' && state.draft.row === row && state.draft.column === column ? state.draft : null)
  const expanded = value.length > 45 || value.includes('\n') || /text|prompt|translation|response|notes/i.test(label)
  const field = `inspector-field-${column}`

  function onChange(next: string) {
    if (workspace().draft && !draft) return
    setWorkspace({ draft: { datasetId: id, row, column, value: next, initial: value, origin: 'inspector' } })
  }

  return <div className={`inspector-field${expanded ? ' field-expanded' : ''}`}>
    <div className="field-heading">
      <label htmlFor={field} title={label}>{label}</label>
      <div className="field-tools">
      <select className="direction-select" aria-label={`Text direction for ${label}`} title="Text direction"
        value={direction} onChange={(event) => setDirection(event.target.value as Direction)}>
        <option value="auto">Auto</option><option value="ltr">LTR</option><option value="rtl">RTL</option>
      </select>
        <Button variant="ghost" size="icon-xs" className="expand-field" aria-label={`Expand ${label}`} title="Expand field"
          disabled={paused} onClick={() => {
            void commitDraft().then(async (ok) => {
              if (!ok) return
              const current = await desktop.cell(id, row, column)
              if (workspace().active === id) setWorkspace({ modal: { field: { id, row, column, label, value: current, direction } } })
            }).catch(feedback)
          }}><Maximize2 /></Button>
      </div>
    </div>
    <Textarea id={field} className="field-editor data-text" value={draft?.value ?? value} dir={direction} rows={expanded ? 3 : 1}
      disabled={paused} spellCheck={false}
      onChange={(event) => onChange(event.target.value)}
      onBlur={(event) => {
        if (!(event.relatedTarget as HTMLElement | null)?.closest('[data-cancel-edit]')) void commitDraft()
      }}
      onKeyDown={(event) => {
        if (event.nativeEvent.isComposing) return
        if (event.key === 'Escape' && draft) {
          event.stopPropagation()
          setWorkspace({ draft: null })
        }
        if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
          event.preventDefault()
          void commitDraft()
        }
      }}
    />
    {draft && draft.value !== draft.initial && <div className="field-actions">
      <Button data-cancel-edit variant="ghost" size="xs" onClick={() => setWorkspace({ draft: null })}>Cancel</Button>
      <Button size="xs" onClick={() => void commitDraft()}>Apply</Button>
    </div>}
  </div>
})
