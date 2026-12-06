import { Minus, Plus } from 'lucide-react'
import { Button } from '@/components/ui/button'

export function ZoomControls({ value, setValue, reset = 100 }: {
  value: number; setValue: (value: number) => void; reset?: number
}) {
  return <div className="zoom-controls" role="group" aria-label="Field text size">
    <Button type="button" variant="outline" size="icon-xs" className="zoom-button"
      aria-label="Decrease field text size" title="Decrease field text size"
      disabled={value <= 75} onClick={() => setValue(Math.max(75, value - 25))}><Minus /></Button>
    <button type="button" className="zoom-percent" title="Reset field text size"
      aria-label={`Text size ${value} percent. Reset field text size`} onClick={() => setValue(reset)}>{value}%</button>
    <Button type="button" variant="outline" size="icon-xs" className="zoom-button"
      aria-label="Increase field text size" title="Increase field text size"
      disabled={value >= 250} onClick={() => setValue(Math.min(250, value + 25))}><Plus /></Button>
  </div>
}
