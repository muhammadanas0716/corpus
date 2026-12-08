import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { CSSProperties, KeyboardEvent } from 'react'
import { columnResizingFeature, columnSizingFeature, tableFeatures, useTable } from '@tanstack/react-table'
import { useVirtualizer } from '@tanstack/react-virtual'
import { ArrowDown, ArrowUp, ChevronsUpDown } from 'lucide-react'
import { readText, writeText } from '@tauri-apps/plugin-clipboard-manager'
import { Textarea } from '@/components/ui/textarea'
import { applyQuery, commitDraft, feedback, select, selectAfterEdit, startGridEdit } from '../actions'
import { desktop } from '../desktop'
import { columnName, count } from '../model'
import type { RecordData, Session } from '../model'
import { setWorkspace, useWorkspace, workspace } from '../workspace'

const features = tableFeatures({ columnSizingFeature, columnResizingFeature })
const noClientRows: RecordData[] = []
const gutter = 62
const headingHeight = 35
export const segmentSize = 50_000

function usePreview(session: Session, offset: number, end: number, startColumn: number, endColumn: number, enabled: boolean) {
  const [preview, setPreview] = useState<{ key: string; offset: number; column: number; rows: RecordData[] }>()
  const { id, state } = session.data
  const { token } = session.view
  const key = `${id}:${token}:${state.revision}`
  useEffect(() => {
    if (!enabled || end <= offset || endColumn <= startColumn) return
    let current = true
    const columns = Array.from({ length: endColumn - startColumn }, (_, index) => index + startColumn)
    void desktop.window(id, token, offset, end - offset, columns).then(
      (rows) => { if (current) setPreview({ key, offset, column: startColumn, rows }) },
      (error: unknown) => { if (current) feedback(error) },
    )
    return () => { current = false }
  }, [enabled, end, endColumn, id, key, offset, startColumn, token])
  return preview?.key === key ? preview : undefined
}

function InlineEditor({ direction }: { direction: 'auto' | 'ltr' | 'rtl' }) {
  const draft = useWorkspace((state) => state.draft)
  const input = useRef<HTMLTextAreaElement>(null)
  useLayoutEffect(() => { input.current?.focus(); input.current?.select() }, [])
  if (!draft) return null
  return <Textarea
    ref={input}
    aria-label="Edit selected cell"
    dir={direction}
    className="inline-editor data-text"
    value={draft.value}
    onChange={(event) => setWorkspace({ draft: { ...draft, value: event.target.value } })}
    onBlur={(event) => {
      if ((event.relatedTarget as HTMLElement | null)?.closest('[data-cancel-edit]')) return
      void commitDraft()
    }}
    onKeyDown={(event) => {
      if (event.nativeEvent.isComposing) return
      if (event.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
        const parent = input.current?.closest<HTMLElement>('[role=grid]')
        setWorkspace({ draft: null })
        parent?.focus()
      }
    }}
  />
}

type GridProps = { session: Session; segment: number }
export const DatasetGrid = memo(function DatasetGrid({ session, segment }: GridProps) {
  const scroll = useRef<HTMLDivElement>(null)
  const jobActive = useWorkspace((state) => Boolean(state.job) || state.writing)
  const rowHeight = useWorkspace((state) => state.prefs.wrap ? Math.max(64, state.prefs.rowHeight) : state.prefs.rowHeight)
  const wrap = useWorkspace((state) => state.prefs.wrap)
  // Subscribe to the edit location only. Typing re-renders InlineEditor, not the grid.
  const editingRow = useWorkspace((state) => state.draft?.origin === 'grid' && state.draft.datasetId === session.data.id ? state.draft.row : undefined)
  const editingColumn = useWorkspace((state) => state.draft?.origin === 'grid' && state.draft.datasetId === session.data.id ? state.draft.column : undefined)
  const { data, view, selection, directions, query } = session
  const columnDefs = useMemo(() => data.columns.map((name, index) => ({
    id: String(data.columnIds[index]), header: columnName(name, index),
    size: /^(id|index|no)$/i.test(name) ? 84
      : /text|prompt|translation|response|notes|content/i.test(name) ? 221
      : /^(status|reviewer|label)$/i.test(name) ? 120 : 148,
    minSize: 75, maxSize: 680,
    identifier: /^(id|index|no)$/i.test(name),
  })), [data.columns, data.columnIds])
  const table = useTable({
    features, columns: columnDefs, data: noClientRows, columnResizeMode: 'onChange',
  }, (state) => state.columnSizing)
  const sizing = table.state
  const estimateWidth = useCallback((index: number) => sizing[columnDefs[index].id] ?? columnDefs[index].size, [sizing, columnDefs])
  const headers = table.getFlatHeaders()
  const rowStart = segment * segmentSize
  const localCount = Math.min(segmentSize, view.count - rowStart)
  // The virtualizer instances stay local to the grid.
  // oxlint-disable-next-line react/incompatible-library
  const rows = useVirtualizer({
    count: localCount, getScrollElement: () => scroll.current, estimateSize: () => rowHeight,
    overscan: 6, scrollMargin: headingHeight, scrollPaddingStart: headingHeight,
  })
  // oxlint-disable-next-line react/incompatible-library
  const columns = useVirtualizer({
    count: headers.length, getScrollElement: () => scroll.current, estimateSize: estimateWidth,
    horizontal: true, overscan: 2, scrollMargin: gutter, scrollPaddingStart: gutter,
  })
  useLayoutEffect(() => { rows.measure() }, [rows, rowHeight])
  useLayoutEffect(() => { columns.measure() }, [columns, estimateWidth])
  useLayoutEffect(() => {
    if (scroll.current) scroll.current.scrollTop = 0
  }, [segment, view.token])
  useLayoutEffect(() => {
    if (!selection) return
    rows.scrollToIndex(selection.index - rowStart, { align: 'auto' })
    columns.scrollToIndex(selection.column, { align: 'auto' })
  }, [columns, rows, rowStart, selection])
  const visibleRows = rows.getVirtualItems()
  const visibleColumns = columns.getVirtualItems()
  const first = visibleRows[0]?.index ?? 0
  const last = (visibleRows.at(-1)?.index ?? -1) + 1
  const firstColumn = visibleColumns[0]?.index ?? 0
  const lastColumn = (visibleColumns.at(-1)?.index ?? -1) + 1
  const offset = rowStart + Math.floor(first / 24) * 24
  const end = rowStart + Math.min(localCount, Math.ceil(last / 24) * 24)
  const columnOffset = Math.floor(firstColumn / 8) * 8
  const columnEnd = Math.min(headers.length, Math.ceil(lastColumn / 8) * 8)
  const preview = usePreview(session, offset, end, columnOffset, columnEnd, !jobActive && last > 0 && lastColumn > 0)

  function recordAt(index: number) {
    return preview?.rows[index - preview.offset]
  }

  function sort(index: number) {
    const current = query.sort?.column === index ? query.sort : null
    const next = current?.descending ? null : { column: index, descending: Boolean(current) }
    void applyQuery({ ...query, sort: next }, data.id)
  }

  function move(index: number, column: number) {
    const next = {
      index: Math.max(0, Math.min(view.count - 1, index)),
      column: Math.max(0, Math.min(headers.length - 1, column)),
    }
    if (next.index !== selection?.index || next.column !== selection?.column) void selectAfterEdit(data.id, next)
  }

  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (event.nativeEvent.isComposing || !view.count || !headers.length || workspace().active !== data.id) return
    const editing = workspace().draft?.origin === 'grid'
    if (!editing && event.target !== scroll.current) return
    const { index = rowStart, column = 0 } = selection ?? {}
    const row = recordAt(index)
    const meta = event.metaKey || event.ctrlKey
    if (!editing && jobActive) return
    if (editing && !['Enter', 'Tab'].includes(event.key)) return
    if (editing && event.key === 'Enter' && event.shiftKey) return
    if (event.key === 'Enter' || event.key === 'Tab') {
      if (!editing && event.key === 'Tab' && ((event.shiftKey && column === 0) || (!event.shiftKey && column === headers.length - 1))) return
      event.preventDefault()
      if (editing) {
        void commitDraft().then((ok) => {
          if (!ok) return
          scroll.current?.focus()
          if (event.key === 'Tab') move(index, column + (event.shiftKey ? -1 : 1))
        })
      } else if (event.key === 'Tab') {
        move(index, column + (event.shiftKey ? -1 : 1))
      } else if (row) {
        select(data.id, { index, column })
        void startGridEdit(session, index, column, row.id)
      }
      return
    }
    if (meta && row && event.key.toLowerCase() === 'c') {
      event.preventDefault()
      void desktop.cell(data.id, row.id, column).then(writeText).catch(feedback)
      return
    }
    if (meta && row && event.key.toLowerCase() === 'v') {
      event.preventDefault()
      void Promise.all([readText(), desktop.cell(data.id, row.id, column)]).then(([value, initial]) => {
        if (value === null || workspace().active !== data.id || workspace().job || workspace().draft) return
        setWorkspace({ draft: { datasetId: data.id, row: row.id, column, value, initial, origin: 'grid' } })
        void commitDraft()
      }).catch(feedback)
      return
    }
    const movement: Record<string, [number, number]> = {
      ArrowUp: [index - 1, column], ArrowDown: [index + 1, column],
      ArrowLeft: [index, column - 1], ArrowRight: [index, column + 1],
      PageUp: [index - 15, column], PageDown: [index + 15, column],
      Home: [meta ? 0 : index, 0], End: [meta ? view.count - 1 : index, headers.length - 1],
    }
    if (movement[event.key]) {
      event.preventDefault()
      move(...movement[event.key])
    }
  }

  if (!view.count) return <div className="empty-grid">
    <strong>{data.rows ? 'No matching records' : 'This dataset has no records'}</strong>
    {data.rows > 0 && <button className="text-button" onClick={() => void applyQuery({ ...query, search: '', filter: null }, data.id)}>Clear search and filter</button>}
  </div>

  return <div
    className={`grid-scroll${wrap ? ' wrap-cells' : ''}`}
    ref={scroll} tabIndex={0} role="grid" aria-label={data.name}
    aria-rowcount={view.count + 1} aria-colcount={headers.length + 1}
    aria-activedescendant={selection ? `cell-${data.id}-${selection.index}-${selection.column}` : undefined}
    onKeyDown={onKeyDown}
    onFocus={(event) => { if (event.target === scroll.current && !selection) select(data.id, { index: rowStart, column: 0 }) }}
  >
    <div className="grid-canvas" style={{ width: gutter + columns.getTotalSize(), '--gutter': `${gutter}px` } as CSSProperties}>
      <div className="grid-header" role="row" aria-rowindex={1} style={{ height: headingHeight }}>
        <div className="row-number row-number-head" role="columnheader" aria-label="Row number">#</div>
        {visibleColumns.map((col) => {
          const header = headers[col.index]
          const sorted = query.sort?.column === col.index ? query.sort : null
          const label = columnName(data.columns[col.index], col.index)
          return <div key={col.key} className="column-head" role="columnheader" aria-colindex={col.index + 2}
            aria-sort={sorted ? (sorted.descending ? 'descending' : 'ascending') : 'none'}
            style={{ left: col.start, width: col.size }}
          >
            <button className="column-label" title={`Sort by ${label}`} onClick={() => sort(col.index)} disabled={jobActive}>
              <span className="truncate">{label}</span>
              {sorted ? (sorted.descending ? <ArrowDown /> : <ArrowUp />) : <ChevronsUpDown className="sort-icon" />}
            </button>
            <span className="column-resize" title={`Resize ${label}`} onMouseDown={header.getResizeHandler()} onTouchStart={header.getResizeHandler()} />
          </div>
        })}
      </div>
      <div className="grid-body" role="rowgroup" style={{ height: rows.getTotalSize() }}>
        {visibleRows.map((virtualRow) => {
          const index = rowStart + virtualRow.index
          const record = recordAt(index)
          const active = selection?.index === index
          return <div key={virtualRow.key} role="row" aria-rowindex={index + 2}
            className={`grid-row${active ? ' row-selected' : ''}`}
            style={{ top: virtualRow.start - headingHeight, height: virtualRow.size }}
          >
            <div role="rowheader" aria-colindex={1} className="row-number" onClick={() => void selectAfterEdit(data.id, { index, column: selection?.column ?? 0 })}>
              {count.format(record?.id ?? index + 1)}
            </div>
            {visibleColumns.map((col) => {
              const value = record?.cells[col.index - (preview?.column ?? 0)]
              const selected = active && selection.column === col.index
              const isEditing = selected && record && editingRow === record.id && editingColumn === col.index
              const direction = directions[data.columnIds[col.index]] ?? 'auto'
              return <div key={col.key} id={`cell-${data.id}-${index}-${col.index}`}
                role="gridcell" aria-colindex={col.index + 2} aria-selected={selected} data-identifier={columnDefs[col.index].identifier || undefined}
                className={`grid-cell${selected ? ' cell-selected' : ''}${isEditing ? ' cell-editing' : ''}`}
                style={{ left: col.start, width: col.size }}
                onMouseDown={(event) => { if (!isEditing && event.button === 0) event.preventDefault() }}
                onClick={() => {
                  if (jobActive || isEditing) return
                  scroll.current?.focus({ preventScroll: true })
                  void selectAfterEdit(data.id, { index, column: col.index })
                }}
                onDoubleClick={() => {
                  if (!jobActive && record && !isEditing) void startGridEdit(session, index, col.index, record.id)
                }}
              >
                {isEditing ? <InlineEditor direction={direction} /> : (
                  <bdi className="cell-text data-text" dir={direction}>{value === '' ? <span className="empty-value" aria-label="Empty cell">·</span> : (wrap ? value : value?.replace(/\r\n|[\r\n]/g, " ↵ "))}</bdi>
                )}
              </div>
            })}
          </div>
        })}
      </div>
    </div>
  </div>
})
