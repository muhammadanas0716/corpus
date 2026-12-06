export type Delimiter = 'comma' | 'tab' | 'semicolon' | 'pipe'
export const delimiters: Record<Delimiter, string> = {
  comma: 'Comma (,)', tab: 'Tab', semicolon: 'Semicolon (;)', pipe: 'Pipe (|)',
}
export type ImportOptions = { delimiter: Delimiter | null; headers: boolean }
export type Direction = 'auto' | 'ltr' | 'rtl'
export type Theme = 'system' | 'light' | 'dark'
export type Font = 'naskh' | 'nastaliq' | 'system'
export type Recent = { path: string; name: string; options: ImportOptions }
export type WorkspacePath = { path: string; name: string; directory: boolean }
export type WorkspaceItem = { id: string; parent: string | null; name: string }
  & ({ kind: 'folder'; path?: string } | { kind: 'file'; path: string; options?: ImportOptions })
export type WorkspaceDrag = { name: string; path?: string; children: WorkspaceDrag[] }
export type Preferences = {
  recent: Recent[]
  workspaceItems: WorkspaceItem[]
  theme: Theme
  font: Font
  sidebar: boolean
  sidebarWidth: number
  inspector: boolean
  inspectorWidth: number
  inspectorZoom: number
  rowHeight: number
  wrap: boolean
}
export const defaults: Preferences = {
  recent: [], workspaceItems: [], theme: 'system', font: 'naskh', sidebar: true, sidebarWidth: 218,
  inspector: true, inspectorWidth: 316, inspectorZoom: 100, rowHeight: 34, wrap: false,
}
export type DocumentState = {
  revision: number; dirty: boolean; canUndo: boolean; canRedo: boolean
}
export type Dataset = {
  id: number; path: string; name: string; columns: string[]; columnIds: number[]; rows: number
  bytes: number; bom: boolean; delimiter: Delimiter; headers: boolean; state: DocumentState
}
export type ColumnChange = { kind: 'add'; name: string } | { kind: 'delete'; columnId: number }
export type DatasetUpdate = { document: Dataset; view: View }
export type ExpandedField = { id: number; row: number; column: number; label: string; value: string; direction: Direction }
export type RecordData = { id: number; cells: string[] }
export type View = { token: number; count: number }
export type Filter = { column: number; operator: 'contains' | 'equals' | 'empty' | 'notEmpty'; value: string }
export const filterNames: Record<Filter['operator'], string> = {
  contains: 'Contains', equals: 'Equals', empty: 'Is empty', notEmpty: 'Is not empty',
}
export type Sort = { column: number; descending: boolean }
export type Query = { search: string; caseSensitive: boolean; filter: Filter | null; sort: Sort | null }
export const initialQuery: Query = { search: '', caseSensitive: false, filter: null, sort: null }
export type Selection = { index: number; column: number }
export type Draft = { datasetId: number; row: number; column: number; initial: string; value: string; origin: 'grid' | 'inspector' | 'expanded' }
export type Session = {
  data: Dataset; view: View; query: Query; selection: Selection | null
  directions: Partial<Record<number, Direction>>; queryStale: boolean
}
export type Progress = { label: string; completed: number | null; total: number | null }
export type WriteRequest = { path: string | null; token: number | null; save: boolean; acceptFormulas: boolean }
export type WriteOutcome =
  | { kind: 'written'; document: Dataset; rows: number }
  | { kind: 'formula'; row: number; column: number }

export const count = new Intl.NumberFormat()
export function formatBytes(bytes: number) {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}
export const columnName = (name: string, index: number) => name || `Unnamed column ${index + 1}`
