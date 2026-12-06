import { useEffect, useRef, useState } from 'react'
import { Plus, Trash2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { changeColumns } from '../actions'
import { desktop } from '../desktop'
import { columnName, count } from '../model'
import type { Session } from '../model'
import { useWorkspace } from '../workspace'

export function ColumnsDialog({ session, close }: { session: Session; close: () => void }) {
  const [name, setName] = useState('')
  const [deleting, setDeleting] = useState<number | null>(null)
  const input = useRef<HTMLInputElement>(null)
  const busy = useWorkspace((state) => Boolean(state.job) || state.writing)
  const notice = useWorkspace((state) => state.notice)
  const { data } = session
  const index = deleting === null ? -1 : data.columnIds.indexOf(deleting)

  if (index >= 0 && deleting !== null) return <DeleteColumn
    session={session} columnId={deleting} label={columnName(data.columns[index], index)}
    close={() => setDeleting(null)} />

  return <>
    <DialogHeader>
      <DialogTitle>Columns</DialogTitle>
      <DialogDescription>Add fields or remove them from this dataset.</DialogDescription>
    </DialogHeader>
    <form className="new-column-form" onSubmit={(event) => {
      event.preventDefault()
      if (!name.trim() || busy) return
      void changeColumns({ kind: 'add', name }).then((ok) => {
        if (ok) {
          setName('')
          input.current?.focus()
        }
      })
    }}>
      <Input ref={input} value={name} onChange={(event) => setName(event.target.value)}
        aria-label="New column name" placeholder="Column name" />
      <Button type="submit" disabled={busy || !name.trim()}><Plus />Add column</Button>
    </form>
    <ul className="column-manager-list" aria-label="Dataset columns">
      {data.columns.map((column, index) => {
        const id = data.columnIds[index]
        const label = columnName(column, index)
        return <li key={id}>
          <bdi title={label}>{label}</bdi>
          <Button variant="ghost" size="icon-sm" disabled={busy || data.columns.length === 1}
            className="remove-column" aria-label={`Delete column ${label}`}
            title={data.columns.length === 1 ? 'A dataset needs at least one column' : `Delete ${label}`}
            onClick={() => setDeleting(id)}><Trash2 /></Button>
        </li>
      })}
    </ul>
    {!data.headers && <p className="column-note">This file has no header row. Column names display in Corpus for this session.</p>}
    {notice?.error && <p className="dialog-error" role="alert">{notice.text}</p>}
    <DialogFooter><Button variant="outline" onClick={close}>Done</Button></DialogFooter>
  </>
}

function DeleteColumn({ session, columnId, label, close }: {
  session: Session; columnId: number; label: string; close: () => void
}) {
  const [preview, setPreview] = useState<string[]>()
  const [problem, setProblem] = useState<string>()
  const busy = useWorkspace((state) => Boolean(state.job) || state.writing)
  const notice = useWorkspace((state) => state.notice)
  const { id, rows } = session.data
  useEffect(() => {
    let current = true
    void desktop.previewColumn(id, columnId).then(
      (sample) => { if (current) setPreview(sample) },
      (error: unknown) => { if (current) setProblem(String(error)) },
    )
    return () => { current = false }
  }, [columnId, id])

  return <>
    <DialogHeader>
      <DialogTitle>Delete column?</DialogTitle>
      <DialogDescription>
        Remove <strong dir="auto">{label}</strong> from all {count.format(rows)} records. You can undo this change.
      </DialogDescription>
    </DialogHeader>
    {preview && preview.length > 0 && <div className="column-preview">
      <span>First {preview.length} {preview.length === 1 ? 'value' : 'values'}</span>
      <ul>{preview.map((value, index) => <li key={index}><bdi>{value || 'Empty cell'}</bdi></li>)}</ul>
    </div>}
    {!preview && !problem && <p role="status">Loading column preview…</p>}
    {(problem || notice?.error) && <p className="dialog-error" role="alert">{problem ?? notice?.text}</p>}
    <DialogFooter>
      <Button variant="outline" onClick={close} disabled={busy}>Cancel</Button>
      <Button variant="destructive" disabled={busy || !preview}
        onClick={() => { void changeColumns({ kind: 'delete', columnId }).then((ok) => { if (ok) close() }) }}>
        Delete column
      </Button>
    </DialogFooter>
  </>
}
