import { Channel, invoke } from '@tauri-apps/api/core'
import type {
  ColumnChange, Dataset, DatasetUpdate, DocumentState, ImportOptions, Preferences, Progress, Query, RecordData, View,
  WorkspaceDrag, WorkspacePath, WriteOutcome, WriteRequest,
} from './model'

export const desktop = {
  open: (path: string, options: ImportOptions, jobId: string, progress: Channel<Progress>) =>
    invoke<Dataset>('open_dataset', { path, options, jobId, progress }),
  close: (id: number) => invoke<void>('close_dataset', { id }),
  window: (id: number, token: number, offset: number, limit: number, columns: number[]) =>
    invoke<RecordData[]>('read_window', { id, token, offset, limit, columns }),
  row: (id: number, token: number, index: number) =>
    invoke<RecordData>('read_record', { id, token, index }),
  cell: (id: number, row: number, column: number) =>
    invoke<string>('read_cell', { id, row, column }),
  edit: (id: number, row: number, column: number, value: string) =>
    invoke<DocumentState>('edit_cell', { id, row, column, value }),
  history: (id: number, redo: boolean) => invoke<DatasetUpdate>('history', { id, redo }),
  columns: (id: number, change: ColumnChange) => invoke<DatasetUpdate>('change_columns', { id, change }),
  previewColumn: (id: number, columnId: number) => invoke<string[]>('preview_column', { id, columnId }),
  query: (id: number, query: Query, jobId: string, progress: Channel<Progress>) =>
    invoke<View>('update_view', { id, query, jobId, progress }),
  write: (id: number, request: WriteRequest, jobId: string, progress: Channel<Progress>) =>
    invoke<WriteOutcome>('write_dataset', { id, request, jobId, progress }),
  cancel: (jobId: string) => invoke<void>('cancel_job', { jobId }),
  preferences: () => invoke<Partial<Preferences> | null>('load_preferences'),
  savePreferences: (value: Preferences) => invoke<void>('save_preferences', { value }),
  setDatasetMenu: (available: boolean, hasRecords: boolean) => invoke<void>('set_dataset_menu', { available, hasRecords }),
  workspacePaths: (paths: string[]) => invoke<WorkspacePath[]>('workspace_paths', { paths }),
  workspaceChildren: (path: string) => invoke<WorkspacePath[]>('workspace_children', { path }),
  startWorkspaceDrag: (item: WorkspaceDrag) => invoke<void>('start_workspace_drag', { item }),
}
