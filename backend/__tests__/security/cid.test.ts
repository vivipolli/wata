/** Local CIDs of a file: checked against values produced by the reference IPFS tools (ipfs add / --raw-leaves). */
import { DEFAULT_CID_FORMATS } from '../../src/services/ipfs'
import { rawCid } from '../../src/services/certificate'
import { localCids, SINGLE_BLOCK_MAX_BYTES } from '../../src/services/cid'

describe('localCids', () => {
  it('matches the reference CIDs of the file "hello world\\n"', () => {
    expect(localCids(Buffer.from('hello world\n'))).toEqual({
      'raw-v1': 'bafkreifjjcie6lypi6ny7amxnfftagclbuxndqonfipmb64f2km2devei4',
      'dag-pb-v0': 'QmT78zSuBmuS4z925WZfrqQ1qHaJ56DQaTfyMUF7F8ff5o',
      'dag-pb-v1': 'bafybeicg2rebjoofv4kbyovkw7af3rpiitvnl6i7ckcywaq6xjcxnc2mby'
    })
  })

  it('has only the raw CID for empty content and for content that needs several blocks', () => {
    expect(Object.keys(localCids(Buffer.alloc(0)))).toEqual(['raw-v1'])
    expect(Object.keys(localCids(Buffer.alloc(SINGLE_BLOCK_MAX_BYTES + 1, 1)))).toEqual(['raw-v1'])
    expect(Object.keys(localCids(Buffer.alloc(SINGLE_BLOCK_MAX_BYTES, 1)))).toHaveLength(3)
  })

  it('changes every CID when one byte changes', () => {
    const a = localCids(Buffer.from('{"a":1}'))
    const b = localCids(Buffer.from('{"a":2}'))
    for (const format of Object.keys(a) as (keyof typeof a)[]) expect(a[format]).not.toBe(b[format])
  })

  it('keeps the raw CID used for the NFT pointer of the local certificate cycle equal to the format production accepts', () => {
    const json = Buffer.from('{"name":"local certificate"}')
    expect(DEFAULT_CID_FORMATS).toEqual(['raw-v1'])
    expect(rawCid(json)).toBe(localCids(json)['raw-v1'])
  })
})
