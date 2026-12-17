import {useState} from 'react'
import type {Folded} from '@githubnext/projections-sdk/kit'

/**
 * The Changes scope's toolsets: the ones it shows, in order, then every other toolset in one fold after them that opens
 * in place. The kit's `useFolds` folds each run between shown items on its own and keeps a lone one drawn, which draws
 * a toolset with nothing changed as an empty table between two changed ones; here no unchanged toolset is drawn until
 * its fold opens, so none is kept beyond the scope and the host counts them all hidden.
 */
export function useScopeFold<T>(items: readonly T[], idOf: (item: T) => string, shown: ReadonlySet<string> | undefined) {
  const [open, setOpen] = useState(false)
  if (!shown) return {entries: items.map((item): Folded<T> => ({type: 'item', item})), toggle: () => setOpen(!open)}
  const kept = items.filter(item => shown.has(idOf(item)))
  const folded = items.filter(item => !shown.has(idOf(item)))
  const entries: Folded<T>[] = kept.map(item => ({type: 'item', item}))
  if (folded.length) {
    entries.push({type: 'fold', key: idOf(folded[0]!), items: folded, ...(open ? {open} : {})})
    if (open) entries.push(...folded.map((item): Folded<T> => ({type: 'item', item})))
  }
  return {entries, toggle: () => setOpen(!open)}
}
