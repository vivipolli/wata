import { execFileSync } from 'child_process'

// Variables that point git at another repository. Git exports them to hooks (GIT_DIR, GIT_INDEX_FILE),
// so a script run from a hook would otherwise answer for the hook's repository, not for `root`.
const REPOSITORY_OVERRIDES = ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_COMMON_DIR', 'GIT_OBJECT_DIRECTORY', 'GIT_NAMESPACE', 'GIT_PREFIX']
export function gitEnvFor(env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const clean = { ...env }
  for (const k of REPOSITORY_OVERRIDES) delete clean[k]
  return clean
}

/**
 * True when git ignores the path, false when it does not. `git check-ignore -q` exits 1 for
 * "not ignored"; any other failure (not a repository, git missing) is a fault and is rethrown.
 */
export function isIgnoredByGit(root: string, path: string, env: NodeJS.ProcessEnv = process.env): boolean {
  try {
    execFileSync('git', ['-C', root, 'check-ignore', '-q', path], { stdio: 'ignore', env: gitEnvFor(env) })
    return true
  } catch (error) {
    if ((error as { status?: number }).status === 1) return false
    throw error
  }
}
