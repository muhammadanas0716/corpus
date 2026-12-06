import { Minus, Plus } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { maximumZoom, minimumZoom, stepZoom } from './fieldZoom'

export function ZoomControls({ value, setValue, reset = 100 }: {
  value: number; setValue: (value: number) => void; reset?: number
}) {
  return <div className="zoom-controls" role="group" aria-label="Field text size">
    <Button type="button" variant="outline" size="icon-xs" className="zoom-button"
      aria-label="Decrease field text size" title="Decrease field text size (⌘−)"
      disabled={value <= minimumZoom} onClick={() => setValue(stepZoom(value, -1))}><Minus /></Button>
    <button type="button" className="zoom-percent" title="Reset field text size"
      aria-label={`Text size ${value} percent. Reset field text size`} onClick={() => setValue(reset)}>{value}%</button>
    <Button type="button" variant="outline" size="icon-xs" className="zoom-button"
      aria-label="Increase field text size" title="Increase field text size (⌘+)"
      disabled={value >= maximumZoom} onClick={() => setValue(stepZoom(value, 1))}><Plus /></Button>
  </div>
}
