/**
 * Every outbound HTTP call of the server has a deadline. A Mirror Node or pinning service that accepts the
 * connection and stalls must not hold a request open (audit 2026-11-20).
 */
import fs from 'fs'
import path from 'path'
import { fetchWithTimeout, OutboundTimeoutError } from '../../src/utils/fetchTimeout'

const SRC = path.join(__dirname, '..', '..', 'src')

function sourceFiles(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) return sourceFiles(full)
    return entry.name.endsWith('.ts') ? [full] : []
  })
}

describe('outbound HTTP deadline', () => {
  afterEach(() => jest.restoreAllMocks())

  it('aborts a call that gets no answer and says which origin stalled', async () => {
    jest.spyOn(global, 'fetch').mockImplementation((_url: any, init: any) => new Promise((_resolve, reject) => {
      init.signal.addEventListener('abort', () => reject(init.signal.reason))
    }))
    const started = Date.now()
    const call = fetchWithTimeout('https://mirror.example.org/api/v1/transactions/x', {}, 50)
    await expect(call).rejects.toBeInstanceOf(OutboundTimeoutError)
    await expect(call).rejects.toThrow('No answer from https://mirror.example.org within 50 ms')
    expect(Date.now() - started).toBeLessThan(5000)
  })

  it('passes any other failure through unchanged', async () => {
    const refused = new TypeError('fetch failed')
    jest.spyOn(global, 'fetch').mockRejectedValue(refused)
    await expect(fetchWithTimeout('https://mirror.example.org/x', {}, 1000)).rejects.toBe(refused)
  })

  it('server code and command-line scripts call the global fetch only through fetchWithTimeout', () => {
    const offenders = sourceFiles(SRC)
      .filter(file => !file.endsWith(path.join('utils', 'fetchTimeout.ts')))
      .flatMap(file => fs.readFileSync(file, 'utf8').split('\n')
        .map((line, i) => ({ file: path.relative(SRC, file), line: i + 1, text: line }))
        .filter(({ text }) => /(^|[^.\w])fetch\s*\(/.test(text) && !/^\s*(\/\/|\*)/.test(text)))
    expect(offenders).toEqual([])
  })
})
