import fs from 'fs/promises'
import path from 'path'

const root = process.cwd()
const dist = path.join(root, 'dist')
const releaseRoot = path.join(root, 'release')
const out = path.join(releaseRoot, 'opencc')

await fs.rm(out, { recursive: true, force: true })
await fs.mkdir(path.join(out, 'dist'), { recursive: true })

const copies = [
  ['dist/opencc', 'dist/opencc'],
  ['dist/opencc.js', 'dist/opencc.js'],
  ['dist/opencc.js.map', 'dist/opencc.js.map'],
  ['README.md', 'README.md'],
]

for (const [srcRel, dstRel] of copies) {
  const src = path.join(root, srcRel)
  const dst = path.join(out, dstRel)
  try {
    await fs.copyFile(src, dst)
  } catch (err) {
    if (srcRel.endsWith('.map')) continue
    throw err
  }
}

const pkg = JSON.parse(await fs.readFile(path.join(root, 'package.json'), 'utf8'))
const releasePkg = {
  name: pkg.name,
  version: pkg.version,
  type: pkg.type,
  private: true,
  bin: pkg.bin,
  scripts: {
    start: 'node dist/opencc.js',
  },
}

await fs.writeFile(
  path.join(out, 'package.json'),
  `${JSON.stringify(releasePkg, null, 2)}\n`,
)

console.log(`✓ Release bundle prepared at ${out}`)
console.log('  Run ./dist/opencc or npm link from the bundle directory')
