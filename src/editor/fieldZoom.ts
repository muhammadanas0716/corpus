import type { KeyboardEvent } from 'react'

export const minimumZoom = 75
export const maximumZoom = 500
const zoomStep = 25

export function stepZoom(value: number, steps: number) {
  return Math.min(maximumZoom, Math.max(minimumZoom, value + steps * zoomStep))
}

export function handleFieldZoom(event: KeyboardEvent, value: number, setValue: (value: number) => void) {
  if (event.defaultPrevented || event.nativeEvent.isComposing || event.altKey || !(event.metaKey || event.ctrlKey)) return
  const increase = event.key === '+' || event.key === '='
  if (!increase && event.key !== '-') return
  event.preventDefault()
  const next = stepZoom(value, increase ? 1 : -1)
  if (next !== value) setValue(next)
}
