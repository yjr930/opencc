import { access, mkdir, rm, symlink } from 'fs/promises'
import { constants } from 'fs'
import { join, resolve } from 'path'

export async function installLocalHandler(opts: {
  binDir: string
}): Promise<void> {
  const source = resolve(process.cwd(), 'dist', 'opencc')
  await access(source, constants.X_OK)

  const binDir = resolve(opts.binDir)
  const target = join(binDir, 'opencc')

  await mkdir(binDir, { recursive: true })
  await rm(target, { force: true })
  await symlink(source, target)

  process.stdout.write(`Installed local opencc symlink:\n`)
  process.stdout.write(`  source: ${source}\n`)
  process.stdout.write(`  target: ${target}\n`)
  process.stdout.write(`\nAdd this directory to PATH if needed:\n`)
  process.stdout.write(`  export PATH=\"${binDir}:$PATH\"\n`)
}
