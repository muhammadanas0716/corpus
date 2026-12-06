import { confirm } from '@tauri-apps/plugin-dialog'
import { relaunch } from '@tauri-apps/plugin-process'
import { check } from '@tauri-apps/plugin-updater'
import type { Update } from '@tauri-apps/plugin-updater'
import { feedback, flushPreferences } from './actions'
import { setWorkspace, workspace } from './workspace'

let checking = false

function canRestart() {
  const { draft, job, modal, sessions, writing } = workspace()
  return !job && !modal && !writing && draft?.initial === draft?.value && !sessions.some(({ data }) => data.state.dirty)
}

export async function checkForUpdates(manual: boolean) {
  if (checking) return
  checking = true
  let update: Update | null = null
  let installing = false
  try {
    if (manual) setWorkspace({ notice: { text: 'Checking for updates…' } })
    update = await check({ timeout: 12_000 })
    if (!update) {
      if (manual) setWorkspace({ notice: { text: 'Corpus is up to date.' } })
      return
    }
    const available = `Corpus ${update.version} is available.`
    setWorkspace({ notice: { text: `${available} Use Help → Check for Updates to install.` } })
    if (!manual) return
    if (!canRestart()) {
      feedback('Save any edits and finish the current operation before updating Corpus.')
      return
    }
    const install = await confirm(`${available} Download it and restart Corpus?`, {
      title: 'Corpus Update', okLabel: 'Update and Restart', cancelLabel: 'Later',
    })
    if (!install) return
    if (!canRestart()) {
      feedback('Save any edits and finish the current operation before updating Corpus.')
      return
    }
    installing = true
    setWorkspace({ writing: true, notice: { text: 'Downloading Corpus update…' } })
    await flushPreferences()
    await update.downloadAndInstall((progress) => {
      if (progress.event === 'Finished') setWorkspace({ notice: { text: 'Installing Corpus update…' } })
    }, { timeout: 120_000 })
    await relaunch()
  } catch (error) {
    if (manual || installing) feedback(error)
  } finally {
    if (update) await update.close().catch(() => {})
    if (installing) setWorkspace({ writing: false })
    checking = false
  }
}
