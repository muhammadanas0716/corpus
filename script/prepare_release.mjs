import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { copyFile, mkdir, readdir, readFile, writeFile } from 'node:fs/promises'
import { basename, join } from 'node:path'

const [bundle, output, repository, tag] = process.argv.slice(2)
if (!bundle || !output || !repository || !/^v\d+\.\d+\.\d+$/.test(tag)) {
  throw new Error('Expected a bundle directory, output directory, owner/repository, and version tag')
}

const dmgDir = join(bundle, 'dmg')
const images = (await readdir(dmgDir)).filter((name) => name.endsWith('.dmg'))
if (images.length !== 1) throw new Error('Expected exactly one DMG')

const archive = join(bundle, 'macos', 'Corpus.app.tar.gz')
const signature = (await readFile(archive + '.sig', 'utf8')).trim()
if (!signature) throw new Error('Update archive signature is empty')
await mkdir(output, { recursive: true })
const assets = [join(dmgDir, images[0]), archive, archive + '.sig']
for (const asset of assets) await copyFile(asset, join(output, basename(asset)))

const manifest = {
  version: tag.slice(1),
  pub_date: new Date().toISOString(),
  platforms: {
    'darwin-aarch64': {
      signature,
      url: 'https://github.com/' + repository + '/releases/download/' + tag + '/' + encodeURIComponent(basename(archive)),
    },
  },
}
await writeFile(join(output, 'latest.json'), JSON.stringify(manifest, null, 2) + '\n')

const checksums = []
for (const fileName of [...assets.map((asset) => basename(asset)), 'latest.json']) {
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(join(output, fileName))) hash.update(chunk)
  checksums.push(hash.digest('hex') + '  ' + fileName)
}
await writeFile(join(output, 'SHA256SUMS.txt'), checksums.join('\n') + '\n')
