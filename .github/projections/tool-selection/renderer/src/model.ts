import type {Entity, Extraction} from '@githubnext/projections-sdk/kit'

/** How the stock server (no feature flags) offers a tool: the lane it sits in. */
export type Lane = 'default' | 'opt-in' | 'feature-flag'

export const lanes: readonly Lane[] = ['default', 'opt-in', 'feature-flag']

export const laneTitles: Record<Lane, string> = {
  default: 'Loaded by default',
  'opt-in': 'Opt-in',
  'feature-flag': 'Behind a feature flag',
}


export const isTool = (entity: Entity | undefined) => entity?.kind === 'tool'
export const isToolset = (entity: Entity | undefined) => entity?.kind === 'toolset'
export const isSelection = (entity: Entity | undefined) => entity?.kind === 'selection'
export const isFlag = (entity: Entity | undefined) => entity?.kind === 'feature-flag'

const text = (value: unknown) => (typeof value === 'string' ? value : undefined)
const number = (value: unknown) => (typeof value === 'number' ? value : 0)

export const laneOf = (tool: Entity): Lane => {
  const selection = text(tool.data?.selection)
  if (selection === 'default' || selection === 'opt-in' || selection === 'feature-flag') return selection
  return 'opt-in'
}

export const toolsetOf = (tool: Entity) => text(tool.data?.toolset) ?? ''

export const tokensOf = (tool: Entity) => {
  const size = tool.data?.size as {approxTokens?: unknown} | undefined
  return number(size?.approxTokens)
}

export const accessOf = (tool: Entity) => (tool.data?.readOnly === true ? 'Read-only' : 'Write')

export const flagsOf = (tool: Entity): string[] => {
  const flags = tool.data?.featureFlags as {onlyWith?: unknown} | undefined
  return Array.isArray(flags?.onlyWith) ? flags.onlyWith.filter((flag): flag is string => typeof flag === 'string') : []
}

export const signatureOf = (tool: Entity) => text(tool.data?.signature) ?? '()'

/** A toolset's role, ordering default toolsets first, then opt-in ones, then those only the remote server has. */
export type ToolsetRole = 'default' | 'opt-in' | 'remote'

export const toolsetRole = (toolset: Entity | undefined): ToolsetRole => {
  if (toolset?.data?.remoteOnly === true) return 'remote'
  return toolset?.data?.default === true ? 'default' : 'opt-in'
}

export const toolsetRoleText: Record<ToolsetRole, string> = {
  default: 'Default toolset',
  'opt-in': 'Opt-in toolset',
  remote: 'Remote server only',
}

const roleRank: Record<ToolsetRole, number> = {default: 0, 'opt-in': 1, remote: 2}

export const compareToolsets = (a: Entity, b: Entity) =>
  roleRank[toolsetRole(a)] - roleRank[toolsetRole(b)] || (a.label < b.label ? -1 : a.label > b.label ? 1 : 0)

/** How many tools, and how many tokens of definitions, one revision puts in each lane of each toolset. */
export interface LaneTally {
  tools: number
  tokens: number
}

export type Tallies = Map<string, Record<Lane, LaneTally>>

export function tallies(extraction: Extraction | undefined): Tallies {
  const result: Tallies = new Map()
  for (const entity of extraction?.entities ?? []) {
    if (!isTool(entity)) continue
    const toolset = toolsetOf(entity)
    const tally = result.get(toolset) ?? {
      default: {tools: 0, tokens: 0},
      'opt-in': {tools: 0, tokens: 0},
      'feature-flag': {tools: 0, tokens: 0},
    }
    const lane = tally[laneOf(entity)]
    lane.tools += 1
    lane.tokens += tokensOf(entity)
    result.set(toolset, tally)
  }
  return result
}

export const emptyTally: LaneTally = {tools: 0, tokens: 0}

export function formatCount(n: number, locale?: string) {
  return n.toLocaleString(locale ?? 'en-US')
}

export function toolsText(n: number, locale?: string) {
  return `${formatCount(n, locale)} ${n === 1 ? 'tool' : 'tools'}`
}

export function tokensText(n: number, locale?: string) {
  return `≈${formatCount(n, locale)} tokens`
}

/** The default selection's totals in one revision. */
export function defaultSelection(extraction: Extraction | undefined) {
  const entity = extraction?.entities.find(item => item.id === 'selection:default')
  return entity ? {tools: number(entity.data?.tools), tokens: number(entity.data?.approxTokens)} : undefined
}

/** Tools whose default membership differs between the revisions, by the way they move. */
export function defaultMoves(before: Extraction | undefined, after: Extraction | undefined) {
  const was = new Map((before?.entities ?? []).filter(isTool).map(tool => [tool.id, laneOf(tool)]))
  const now = new Map((after?.entities ?? []).filter(isTool).map(tool => [tool.id, laneOf(tool)]))
  const leave: string[] = []
  const join: string[] = []
  const stayAvailable: string[] = []
  for (const [id, lane] of was) {
    const next = now.get(id)
    if (lane === 'default' && next !== 'default') {
      leave.push(id)
      if (next === 'opt-in') stayAvailable.push(id)
    }
  }
  for (const [id, lane] of now) if (lane === 'default' && was.get(id) !== 'default') join.push(id)
  return {leave: leave.sort(), join: join.sort(), stayAvailable: stayAvailable.sort()}
}
