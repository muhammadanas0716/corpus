import { useState } from 'react'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { applyQuery, openPath, patchPreferences, selectAfterEdit } from '../actions'
import { columnName, count, delimiters, filterNames } from '../model'
import type { Delimiter, Filter, Font, Session, Theme } from '../model'
import { setWorkspace, useWorkspace, workspace } from '../workspace'
import { ColumnsDialog } from './ColumnsDialog'
import { ExpandedField } from './ExpandedField'

function closeModal() {
  const { draft } = workspace()
  setWorkspace({ modal: null, draft: draft?.origin === 'expanded' ? null : draft })
}

export function WorkspaceDialogs({ session }: { session?: Session }) {
  const modal = useWorkspace((state) => state.modal)
  if (!modal) return null
  const expanded = typeof modal === 'object' && 'field' in modal ? modal.field : null
  return <Dialog open onOpenChange={(open) => { if (!open) closeModal() }}>
    <DialogContent className={expanded ? "workspace-dialog expanded-dialog" : "workspace-dialog"}>
      {modal === 'settings' && <Settings />}
      {modal === 'filter' && session && <Filters session={session} />}
      {modal === 'jump' && session && <JumpToRow session={session} />}
      {modal === 'shortcuts' && <Shortcuts />}
      {modal === 'columns' && session && <ColumnsDialog session={session} close={closeModal} />}
      {typeof modal === 'object' && 'importPath' in modal && <ImportOptions path={modal.importPath} />}
      {expanded && <ExpandedField field={expanded} close={closeModal} />}
    </DialogContent>
  </Dialog>
}

function Settings() {
  const prefs = useWorkspace((state) => state.prefs)
  return <>
    <DialogHeader><DialogTitle>Settings</DialogTitle>
      <DialogDescription>Customize the Corpus workspace on this Mac.</DialogDescription></DialogHeader>
    <div className="dialog-form">
      <label className="dialog-field">Appearance
        <select value={prefs.theme} onChange={(event) => patchPreferences({ theme: event.target.value as Theme })}>
          <option value="system">System</option><option value="light">Light</option><option value="dark">Dark</option>
        </select>
      </label>
      <label className="dialog-field">Urdu and Arabic font
        <select value={prefs.font} onChange={(event) => patchPreferences({ font: event.target.value as Font })}>
          <option value="naskh">Noto Naskh Arabic</option><option value="nastaliq">Noto Nastaliq Urdu</option><option value="system">System font</option>
        </select>
      </label>
      <label className="dialog-field">Row height
        <select value={prefs.rowHeight} onChange={(event) => patchPreferences({ rowHeight: Number(event.target.value) })}>
          <option value={28}>Compact</option><option value={34}>Standard</option><option value={46}>Comfortable</option>
        </select>
      </label>
      <label className="check"><input type="checkbox" checked={prefs.wrap} onChange={(event) => patchPreferences({ wrap: event.target.checked })} />Wrap text in grid cells</label>
    </div>
    <DialogFooter><Button onClick={closeModal}>Done</Button></DialogFooter>
  </>
}

function Filters({ session }: { session: Session }) {
  const { query, data } = session
  const [filter, setFilter] = useState<Filter>(query.filter ?? { column: session.selection?.column ?? 0, operator: 'contains', value: '' })
  const [caseSensitive, setCaseSensitive] = useState(query.caseSensitive)
  return <form className="dialog-content" onSubmit={(event) => {
    event.preventDefault()
    closeModal()
    void applyQuery({ ...query, caseSensitive, filter })
  }}>
    <DialogHeader><DialogTitle>Filter rows</DialogTitle>
      <DialogDescription>Match values in a column. You can combine a filter with a global search.</DialogDescription></DialogHeader>
    <div className="dialog-form">
      <label className="dialog-field">Column
        <select value={filter.column} onChange={(event) => setFilter({ ...filter, column: Number(event.target.value) })}>
          {data.columns.map((name, index) => <option key={index} value={index}>{columnName(name, index)}</option>)}
        </select>
      </label>
      <label className="dialog-field">Condition
        <select value={filter.operator} onChange={(event) => setFilter({ ...filter, operator: event.target.value as Filter['operator'] })}>
          {Object.entries(filterNames).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
        </select>
      </label>
      {(filter.operator === 'contains' || filter.operator === 'equals') && <label className="dialog-field">Value
        <Input dir="auto" value={filter.value} onChange={(event) => setFilter({ ...filter, value: event.target.value })} />
      </label>}
      <label className="check"><input type="checkbox" checked={caseSensitive} onChange={(event) => setCaseSensitive(event.target.checked)} />Match case in search and filters</label>
    </div>
    <DialogFooter>
      {query.filter && <Button variant="outline" type="button" onClick={() => {
        closeModal()
        void applyQuery({ ...query, filter: null })
      }}>Clear filter</Button>}
      <Button type="submit">Apply filter</Button>
    </DialogFooter>
  </form>
}

function JumpToRow({ session }: { session: Session }) {
  const [row, setRow] = useState(String((session.selection?.index ?? 0) + 1))
  return <form className="dialog-content" onSubmit={(event) => {
    event.preventDefault()
    const index = Number(row) - 1
    if (!Number.isInteger(index) || index < 0 || index >= session.view.count) return
    closeModal()
    void selectAfterEdit(session.data.id, { index, column: session.selection?.column ?? 0 })
  }}>
    <DialogHeader><DialogTitle>Go to record</DialogTitle>
      <DialogDescription>Enter a position from 1 to {count.format(session.view.count)} in the current view.</DialogDescription></DialogHeader>
    <label className="dialog-field">Record position
      <Input type="number" min={1} max={session.view.count} step={1} required value={row} onChange={(event) => setRow(event.target.value)} />
    </label>
    <DialogFooter><Button type="submit">Go to record</Button></DialogFooter>
  </form>
}

function ImportOptions({ path }: { path: string }) {
  const [delimiter, setDelimiter] = useState<Delimiter | ''>('')
  const [headers, setHeaders] = useState(true)
  const working = useWorkspace((state) => Boolean(state.job))
  const notice = useWorkspace((state) => state.notice)
  const name = path.split(/[\\/]/).at(-1)
  return <form className="dialog-content" onSubmit={(event) => {
    event.preventDefault()
    void openPath(path, { delimiter: delimiter || null, headers })
  }}>
    <DialogHeader><DialogTitle>Import options</DialogTitle><DialogDescription>{name}</DialogDescription></DialogHeader>
    <div className="dialog-form">
      <label className="dialog-field">Delimiter
        <select value={delimiter} onChange={(event) => setDelimiter(event.target.value as Delimiter | '')}>
          <option value="">Detect automatically</option>
          {Object.entries(delimiters).map(([value, label]) => <option value={value} key={value}>{label}</option>)}
        </select>
      </label>
      <label className="check"><input type="checkbox" checked={headers} onChange={(event) => setHeaders(event.target.checked)} />First row contains column names</label>
      {notice?.error && <p className="dialog-error" role="alert">{notice.text}</p>}
    </div>
    <DialogFooter><Button type="submit" disabled={working}>{working ? 'Opening…' : 'Open dataset'}</Button></DialogFooter>
  </form>
}

const shortcuts = [
  ['Open dataset', '⌘O'], ['Save', '⌘S'], ['Save As', '⇧⌘S'],
  ['Find rows', '⌘F'], ['Filter rows', '⇧⌘F'], ['Go to record', '⌘G'],
  ['Undo', '⌘Z'], ['Redo', '⇧⌘Z'], ['Edit a cell', 'Return'],
  ['Move between cells', 'Tab or arrow keys'], ['Zoom field text', '⌘+ / ⌘−'], ['Close dataset', '⌘W'],
]

function Shortcuts() {
  return <>
    <DialogHeader>
      <DialogTitle>Keyboard shortcuts</DialogTitle>
      <DialogDescription>Common shortcuts in the Corpus workspace.</DialogDescription>
    </DialogHeader>
    <dl className="shortcut-list">
      {shortcuts.map(([action, keys]) => <div key={action}><dt>{action}</dt><dd><kbd>{keys}</kbd></dd></div>)}
    </dl>
    <DialogFooter><Button onClick={closeModal}>Done</Button></DialogFooter>
  </>
}
