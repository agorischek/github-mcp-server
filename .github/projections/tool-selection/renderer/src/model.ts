import type {Entity, Extraction} from '@githubnext/projections-sdk/kit'
import {accessWords, defaultSelectionId, toolsetRoleRank} from './constants.js'

/** How the stock server (no feature flags) offers a tool: the lane it sits in. */
export type Lane = 'default' | 'opt-in' | 'feature-flag'

/** A toolset's role: loaded by default, opted into, or only on the remote server. */
export type ToolsetRole = 'default' | 'opt-in' | 'remote'

/**
 * A token estimate as the extractor records it (the Go SDK's `TokenEstimate`): the estimate, the range a real count is
 * expected to fall in, and the estimator version and family that made it.
 */
export interface TokenEstimate {
  estimate: number
  low: number
  high: number
  estimator?: string
  family?: string
}

export const noTokens: TokenEstimate = {estimate: 0, low: 0, high: 0}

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

/** An item's token estimate, or none when its extraction records none. */
export const tokensOf = (entity: Entity | undefined): TokenEstimate | undefined => {
  const tokens = entity?.data?.tokens as Partial<TokenEstimate> | undefined
  if (typeof tokens?.estimate !== 'number') return undefined
  return {
    estimate: tokens.estimate,
    low: number(tokens.low),
    high: number(tokens.high),
    estimator: text(tokens.estimator),
    family: text(tokens.family),
  }
}

/** Estimates of separate texts, added: the estimates, and the ends of their ranges, summed. */
export const addTokens = (a: TokenEstimate, b: TokenEstimate): TokenEstimate => ({
  estimate: a.estimate + b.estimate,
  low: a.low + b.low,
  high: a.high + b.high,
  estimator: a.estimator ?? b.estimator,
  family: a.family ?? b.family,
})

export const accessOf = (tool: Entity) => (tool.data?.readOnly === true ? accessWords.readOnly : accessWords.write)

export const flagsOf = (tool: Entity): string[] => {
  const flags = tool.data?.featureFlags as {onlyWith?: unknown} | undefined
  return Array.isArray(flags?.onlyWith) ? flags.onlyWith.filter((flag): flag is string => typeof flag === 'string') : []
}

export const signatureOf = (tool: Entity) => text(tool.data?.signature) ?? '()'

export const descriptionOf = (tool: Entity) => text(tool.data?.description) ?? ''

export const toolsetRole = (toolset: Entity | undefined): ToolsetRole => {
  if (toolset?.data?.remoteOnly === true) return 'remote'
  return toolset?.data?.default === true ? 'default' : 'opt-in'
}

export const byLabel = (a: Entity, b: Entity) => a.label.localeCompare(b.label)

export const compareToolsets = (a: Entity, b: Entity) => toolsetRoleRank[toolsetRole(a)] - toolsetRoleRank[toolsetRole(b)] || byLabel(a, b)

/** How many tools, and the estimated tokens of their definitions, one revision puts in one lane of one toolset. */
export interface LaneTally {
  tools: number
  tokens: TokenEstimate
}

export type Tallies = Map<string, Record<Lane, LaneTally>>

export const emptyTally: LaneTally = {tools: 0, tokens: noTokens}

const addTool = (tally: LaneTally, tool: Entity): LaneTally => ({
  tools: tally.tools + 1,
  tokens: addTokens(tally.tokens, tokensOf(tool) ?? noTokens),
})

export function tallies(extraction: Extraction | undefined): Tallies {
  const result: Tallies = new Map()
  for (const entity of extraction?.entities ?? []) {
    if (!isTool(entity)) continue
    const toolset = toolsetOf(entity)
    const tally = result.get(toolset) ?? {default: emptyTally, 'opt-in': emptyTally, 'feature-flag': emptyTally}
    const lane = laneOf(entity)
    result.set(toolset, {...tally, [lane]: addTool(tally[lane], entity)})
  }
  return result
}

/** A toolset's tools over every lane, in the revision a tally counts. */
export const toolsetTotal = (tallies: Tallies, toolset: string): LaneTally | undefined => {
  const tally = tallies.get(toolset)
  if (!tally) return undefined
  return Object.values(tally).reduce((sum, lane) => ({tools: sum.tools + lane.tools, tokens: addTokens(sum.tokens, lane.tokens)}), emptyTally)
}

/** The tools each feature flag enables in one revision, and their definitions' estimated tokens. */
export function flagTotals(extraction: Extraction | undefined) {
  const totals = new Map<string, LaneTally>()
  for (const entity of extraction?.entities ?? []) {
    if (!isTool(entity)) continue
    for (const flag of flagsOf(entity)) totals.set(flag, addTool(totals.get(flag) ?? emptyTally, entity))
  }
  return totals
}

export function formatCount(n: number, locale?: string) {
  return n.toLocaleString(locale ?? 'en-US')
}

export function toolsText(n: number, locale?: string) {
  return `${formatCount(n, locale)} ${n === 1 ? 'tool' : 'tools'}`
}

export function rangeText(tokens: TokenEstimate, locale?: string) {
  return `${formatCount(tokens.low, locale)}–${formatCount(tokens.high, locale)}`
}

/** The default selection in one revision: how many tools it loads and their definitions' estimated tokens. */
export function defaultSelection(extraction: Extraction | undefined) {
  const entity = extraction?.entities.find(item => item.id === defaultSelectionId)
  return entity ? {tools: number(entity.data?.tools), tokens: tokensOf(entity) ?? noTokens} : undefined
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

/** A tool's parameters from its signature, by name (with `?` when optional), each with its type. */
export function parameters(tool: Entity): Map<string, string> {
  const signature = signatureOf(tool).replace(/^\(|\)$/g, '')
  const result = new Map<string, string>()
  for (const parameter of signature ? signature.split(/, (?=[a-zA-Z_][a-zA-Z0-9_]*\??: )/) : []) {
    const colon = parameter.indexOf(': ')
    result.set(parameter.slice(0, colon), parameter.slice(colon + 2))
  }
  return result
}

/** A tool's parameter names, as its signature lists them: required ones first, then optional ones (marked `?`). */
export const parameterNames = (tool: Entity) => [...parameters(tool).keys()]

/** A tool's parameters as lines, `name: type`, with `optional` before an optional one's type. */
export function parameterLines(tool: Entity): string[] {
  return [...parameters(tool)].map(([name, type]) => {
    const optional = name.endsWith('?')
    return `${optional ? name.slice(0, -1) : name}: ${optional ? 'optional ' : ''}${type}`
  })
}
