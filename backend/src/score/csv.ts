/** Minimal RFC 4180 CSV parser (quoted fields, doubled quotes, CRLF), returning objects by header. */
export function parseCsv(text: string): Array<Record<string, string>> {
  return parseCsvWithHeader(text).rows
}

/** Same parser, also returning the header row, so a caller can check the columns of a file without data rows. */
export function parseCsvWithHeader(text: string): { header: string[]; rows: Array<Record<string, string>> } {
  const records: string[][] = []
  let field = ''
  let record: string[] = []
  let quoted = false
  for (let i = 0; i < text.length; i++) {
    const c = text[i]
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') { field += '"'; i++ }
      else if (c === '"') quoted = false
      else field += c
    } else if (c === '"') quoted = true
    else if (c === ',') { record.push(field); field = '' }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++
      record.push(field); records.push(record); record = []; field = ''
    } else field += c
  }
  if (field !== '' || record.length > 0) { record.push(field); records.push(record) }
  const [header = [], ...rows] = records
  return {
    header,
    rows: rows.filter(r => r.length > 1 || r[0] !== '').map(r => Object.fromEntries(header.map((h, j) => [h, r[j] ?? ''])))
  }
}
