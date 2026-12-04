/** git check-ignore answers ignored / not ignored; any other git failure must surface, never read as "not ignored". */
import os from 'os'
import path from 'path'
import fs from 'fs'
import { execFileSync } from 'child_process'
import { gitEnvFor, isIgnoredByGit } from '../../src/scripts/lib/gitIgnore'

describe('isIgnoredByGit', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gi-'))
  beforeAll(() => {
    execFileSync('git', ['init', '-q', dir], { env: gitEnvFor() })
    fs.writeFileSync(path.join(dir, '.gitignore'), 'segredos/\n')
  })
  afterAll(() => fs.rmSync(dir, { recursive: true, force: true }))

  it('tells ignored from not ignored', () => {
    expect(isIgnoredByGit(dir, 'segredos/x.json')).toBe(true)
    expect(isIgnoredByGit(dir, 'src/x.ts')).toBe(false)
  })

  it('rethrows when the folder is not a git repository', () => {
    const plain = fs.mkdtempSync(path.join(os.tmpdir(), 'nogit-'))
    try { expect(() => isIgnoredByGit(plain, 'x')).toThrow() } finally { fs.rmSync(plain, { recursive: true, force: true }) }
  })

  it('answers for the folder given, even when GIT_DIR points elsewhere (as inside a git hook)', () => {
    const plain = fs.mkdtempSync(path.join(os.tmpdir(), 'nogit-'))
    const hook = { ...process.env, GIT_DIR: path.join(dir, '.git'), GIT_INDEX_FILE: path.join(dir, '.git', 'index') }
    try {
      expect(() => isIgnoredByGit(plain, 'x', hook)).toThrow()
      expect(isIgnoredByGit(dir, 'segredos/x.json', hook)).toBe(true)
    } finally { fs.rmSync(plain, { recursive: true, force: true }) }
  })

  it('drops only the variables that redirect git to another repository', () => {
    const env = gitEnvFor({ GIT_DIR: 'a', GIT_WORK_TREE: 'b', GIT_INDEX_FILE: 'c', GIT_COMMON_DIR: 'd', PATH: '/bin', GIT_SSH_COMMAND: 'ssh' })
    expect(env).toEqual({ PATH: '/bin', GIT_SSH_COMMAND: 'ssh' })
  })
})
