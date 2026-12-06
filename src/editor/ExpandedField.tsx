import { useState } from 'react'
import type { CSSProperties } from 'react'
import { Button } from '@/components/ui/button'
import { DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Textarea } from '@/components/ui/textarea'
import { commitDraft } from '../actions'
import type { ExpandedField as Field } from '../model'
import { setWorkspace, useWorkspace } from '../workspace'
import { handleFieldZoom } from './fieldZoom'
import { ZoomControls } from './ZoomControls'

export function ExpandedField({ field, close }: { field: Field; close: () => void }) {
  const zoomPreference = useWorkspace((state) => state.prefs.inspectorZoom)
  const draft = useWorkspace((state) => state.draft?.origin === 'expanded' ? state.draft : null)
  const [value, setValue] = useState(field.value)
  const [zoom, setZoom] = useState(() => Math.max(150, zoomPreference))
  const [applying, setApplying] = useState(false)

  async function apply() {
    setApplying(true)
    if (await commitDraft()) close()
    else setApplying(false)
  }

  return <form className="expanded-field" style={{ '--field-zoom': zoom / 100 } as CSSProperties}
    onKeyDown={(event) => handleFieldZoom(event, zoom, setZoom)}
    onSubmit={(event) => { event.preventDefault(); void apply() }}>
    <DialogHeader>
      <DialogTitle>{field.label}</DialogTitle>
      <DialogDescription>Read and edit the full field value.</DialogDescription>
    </DialogHeader>
    <div className="expanded-tools"><span>Text size</span><ZoomControls value={zoom} setValue={setZoom} reset={150} /></div>
    <Textarea
      className="expanded-editor data-text" aria-label={field.label} dir={field.direction}
      value={value} spellCheck={false} disabled={applying}
      onChange={(event) => {
        const next = event.target.value
        setValue(next)
        setWorkspace({ draft: { datasetId: field.id, row: field.row, column: field.column, initial: draft?.initial ?? field.value, value: next, origin: 'expanded' } })
      }}
      onKeyDown={(event) => {
        if (event.key === 'Enter' && (event.metaKey || event.ctrlKey) && !event.nativeEvent.isComposing) {
          event.preventDefault()
          void apply()
        }
      }}
    />
    <DialogFooter>
      <Button variant="outline" type="button" onClick={close} disabled={applying}>Cancel</Button>
      <Button type="submit" disabled={applying}>Done</Button>
    </DialogFooter>
  </form>
}
