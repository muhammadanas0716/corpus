import { useEffect, useState } from 'react'
import { isTauri } from '@tauri-apps/api/core'
import { listen } from '@tauri-apps/api/event'
import { getCurrentWebview } from '@tauri-apps/api/webview'
import { getCurrentWindow } from '@tauri-apps/api/window'
import { writeText } from '@tauri-apps/plugin-clipboard-manager'
import {
  applyQuery, changeHistory, chooseFile, closeSession, feedback, hydratePreferences, patchPreferences, quit, select, writeDataset,
} from './actions'
import { DatasetHeading, ResizePanel, Sidebar, StatusBar, Tabs, Toolbar, Welcome } from './editor/Chrome'
import { DatasetGrid, segmentSize } from './editor/Grid'
import { Inspector } from './editor/Inspector'
import { WorkspaceDialogs } from './editor/Dialogs'
import { desktop } from './desktop'
import { initialQuery } from './model'
import type { Session } from './model'
import { checkForUpdates } from './updates'
import { activeSession, setWorkspace, useWorkspace, workspace } from './workspace'
import { dropWorkspacePaths } from './workspaceLibrary'

function dispatchMenu(command: string) {
  const session = activeSession()
  switch (command) {
    case 'open': return void chooseFile()
    case 'import': return void chooseFile(true)
    case 'save': return void writeDataset('save')
    case 'save-as': return void writeDataset('saveAs')
    case 'export': return void writeDataset('export')
    case 'close': {
      const { active } = workspace()
      if (active !== null) void closeSession(active)
      return
    }
    case 'quit': return void quit()
    case 'settings': return setWorkspace({ modal: 'settings' })
    case 'sidebar': return patchPreferences({ sidebar: !workspace().prefs.sidebar })
    case 'inspector': return patchPreferences({ inspector: !workspace().prefs.inspector })
    case 'find': return document.querySelector<HTMLInputElement>('#dataset-search')?.focus()
    case 'filter': return session && setWorkspace({ modal: 'filter' })
    case 'columns': return session && setWorkspace({ modal: 'columns' })
    case 'jump': return session?.view.count && setWorkspace({ modal: 'jump' })
    case 'refresh': return session && void applyQuery(session.query)
    case 'reset': return session && void applyQuery(initialQuery)
    case 'shortcuts': return setWorkspace({ modal: 'shortcuts' })
    case 'check-updates': return void checkForUpdates(true)
    case 'project': return copyHelpText('https://github.com/muhammadanas0716/corpus', 'GitHub link copied')
    case 'support': return copyHelpText('ma10016@nyu.edu', 'Support email copied')
  }
}

function copyHelpText(value: string, message: string) {
  void writeText(value)
    .then(() => setWorkspace({ notice: { text: message } }))
    .catch(feedback)
}

function workspaceDropTarget(x: number, y: number) {
  const hit = document.elementFromPoint(x, y)
  const sidebar = hit?.closest('[data-workspace-drop-root]')
  return sidebar ? (hit?.closest<HTMLElement>('[data-workspace-folder]')?.dataset.workspaceFolder ?? null) : 'main'
}

function useDesktopEvents() {
  const [dropTarget, setDropTarget] = useState<string | null>()
  useEffect(() => {
    if (!isTauri()) return
    void hydratePreferences()
    const updateCheck = window.setTimeout(() => void checkForUpdates(false), 2500)
    const appWindow = getCurrentWindow()
    const mac = navigator.platform.startsWith('Mac')
    let dragInset: Promise<number> | undefined
    let dragEvent = 0
    const subscriptions = [
      listen<string>('corpus-menu', ({ payload }) => dispatchMenu(payload)),
      listen<{ message: string }>('dragout://error', ({ payload }) => feedback(payload.message)),
      appWindow.onCloseRequested((event) => {
        event.preventDefault()
        void quit()
      }),
      getCurrentWebview().onDragDropEvent(({ payload }) => {
        const event = ++dragEvent
        if (payload.type === 'leave') {
          dragInset = undefined
          setDropTarget(undefined)
          return
        }
        // On macOS Wry reports points from the decorated window's top edge.
        dragInset ??= mac ? appWindow.outerSize().then(({ height }) =>
          Math.max(0, height / window.devicePixelRatio - window.innerHeight)).catch(() => 0) : Promise.resolve(0)
        const inset = dragInset
        if (payload.type === 'drop') dragInset = undefined
        void inset.then((top) => {
          const scale = mac ? 1 : window.devicePixelRatio
          const target = workspaceDropTarget(payload.position.x / scale, payload.position.y / scale - top)
          if (payload.type === 'drop') {
            if (event === dragEvent) setDropTarget(undefined)
            if (!workspace().modal) void dropWorkspacePaths(payload.paths, target === 'main' ? undefined : target)
          } else if (event === dragEvent) setDropTarget(target)
        })
      }),
    ]
    return () => {
      window.clearTimeout(updateCheck)
      for (const subscription of subscriptions) void subscription.then((unsubscribe) => unsubscribe()).catch(feedback)
    }
  }, [])
  useEffect(() => {
    const handler = (event: globalThis.KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || workspace().modal) return
      const editable = (event.target as HTMLElement | null)?.matches('textarea, input, select, [contenteditable]')
      const key = event.key.toLowerCase()
      if ((event.metaKey || event.ctrlKey) && key === 'f' && activeSession()) {
        event.preventDefault()
        document.querySelector<HTMLInputElement>('#dataset-search')?.focus()
      } else if ((event.metaKey || event.ctrlKey) && key === 'z' && !editable) {
        event.preventDefault()
        void changeHistory(event.shiftKey)
      } else if ((event.metaKey || event.ctrlKey) && key === 'g' && activeSession()?.view.count) {
        event.preventDefault()
        setWorkspace({ modal: 'jump' })
      } else if (key === 'escape' && !editable && workspace().prefs.inspector) {
        patchPreferences({ inspector: false })
      }
    }
    document.addEventListener('keydown', handler)
    return () => document.removeEventListener('keydown', handler)
  }, [])
  return dropTarget
}

function DatasetWorkspace({ session }: { session: Session }) {
  const [range, setRange] = useState({ token: session.view.token, segment: 0 })
  const segment = session.selection ? Math.floor(session.selection.index / segmentSize) :
    range.token === session.view.token ? range.segment : 0
  return <>
    <DatasetHeading session={session} />
    <DatasetGrid session={session} segment={segment} />
    <StatusBar session={session} segment={segment} setSegment={(next) => {
      if (session.selection) select(session.data.id, { index: next * segmentSize, column: session.selection.column })
      setRange({ token: session.view.token, segment: next })
    }} />
  </>
}

export default function App() {
  const prefs = useWorkspace((state) => state.prefs)
  const session = useWorkspace((state) => state.sessions.find((entry) => entry.data.id === state.active))
  const [leftWidth, setLeftWidth] = useState<number>()
  const [rightWidth, setRightWidth] = useState<number>()
  const dropTarget = useDesktopEvents()
  const hasDataset = Boolean(session)
  const hasRecords = Boolean(session?.view.count)
  useEffect(() => {
    if (isTauri()) void desktop.setDatasetMenu(hasDataset, hasRecords).catch(feedback)
  }, [hasDataset, hasRecords])
  useEffect(() => {
    const media = window.matchMedia('(prefers-color-scheme: dark)')
    const applyTheme = () => {
      const dark = prefs.theme === 'dark' || (prefs.theme === 'system' && media.matches)
      document.documentElement.classList.toggle('dark', dark)
      document.documentElement.style.colorScheme = dark ? 'dark' : 'light'
    }
    applyTheme()
    media.addEventListener('change', applyTheme)
    return () => media.removeEventListener('change', applyTheme)
  }, [prefs.theme])
  useEffect(() => { document.documentElement.dataset.urduFont = prefs.font }, [prefs.font])
  return <div className="app">
    {prefs.sidebar && <ResizePanel side="left" width={leftWidth ?? prefs.sidebarWidth}
      onResize={setLeftWidth} onEnd={(sidebarWidth) => { patchPreferences({ sidebarWidth }); setLeftWidth(undefined) }}><Sidebar dropTarget={dropTarget} /></ResizePanel>}
    <main className="main-pane">
      <Tabs />
      <Toolbar session={session} />
      {session ? <DatasetWorkspace key={session.data.id} session={session} /> : <>
        <Welcome />
        <StatusBar segment={0} setSegment={() => {}} />
      </>}
    </main>
    {session && prefs.inspector && <ResizePanel side="right" width={rightWidth ?? prefs.inspectorWidth}
      onResize={setRightWidth} onEnd={(inspectorWidth) => { patchPreferences({ inspectorWidth }); setRightWidth(undefined) }}>
      <Inspector session={session} />
    </ResizePanel>}
    <WorkspaceDialogs session={session} />
    {dropTarget === 'main' && <div className="drop-overlay"><div>Drop datasets or folders into Corpus</div></div>}
  </div>
}
