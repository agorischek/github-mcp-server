import {useMemo} from 'react'
import type {ReactNode} from 'react'
import {diffModel, isChanged, summaryChange} from '@githubnext/projections-sdk/kit'
import type {Entity, Extraction} from '@githubnext/projections-sdk/kit'
import {
  ContentView,
  DataTable,
  EmptyDomain,
  EntityCard,
  Fact,
  Facts,
  Fold,
  Group,
  Stack,
  Text,
  ValueChange,
  useFolds,
  useTableProps,
} from '@githubnext/projections-sdk/kit/react'
import type {DataTableColumn, RendererProps, ViewOptions} from '@githubnext/projections-sdk/kit/react'
import {
  accessOf,
  compareToolsets,
  defaultMoves,
  defaultSelection,
  emptyTally,
  flagsOf,
  isFlag,
  isSelection,
  isTool,
  isToolset,
  laneOf,
  signatureOf,
  tallies,
  tokensOf,
  tokensText,
  toolsetOf,
  toolsetRole,
  toolsetRoleText,
  toolsText,
} from './model.js'
import type {Lane, Tallies} from './model.js'

type Props = RendererProps
type Row = Props['model']['entities'][number]
type Mark = 'added' | 'removed' | 'modified' | 'renamed' | 'unchanged'

/** One entity as this view draws it: the version it shows, and in diff mode its change. */
interface Item {
  id: string
  row: Row
  entity: Entity
  mark?: Mark
}

const revisions = (init: Props['init']): {before?: Extraction; after?: Extraction} =>
  init.mode === 'comparison' ? {before: init.before, after: init.after} : {before: init.extraction, after: init.extraction}

const selectionOrder = ['selection:default', 'selection:default-read-only', 'selection:default-insiders', 'selection:all', 'selection:all-read-only']

export const options: ViewOptions = {
  nouns: {
    tool: {singular: 'tool', plural: 'tools'},
    toolset: {singular: 'toolset', plural: 'toolsets'},
    selection: {singular: 'selection', plural: 'selections'},
    'feature-flag': {singular: 'feature flag', plural: 'feature flags'},
    'relationships:contains': false,
    'relationships:enables': false,
    'relationships:hides': false,
  },
  facts: ({init}) => {
    if (init.mode !== 'comparison') return []
    const {leave, join, stayAvailable} = defaultMoves(init.before, init.after)
    const was = defaultSelection(init.before)
    const now = defaultSelection(init.after)
    const facts = []
    if (leave.length)
      facts.push({
        type: 'fact' as const,
        id: 'leave-default',
        count: leave.length,
        noun: {singular: 'tool leaves the default selection', plural: 'tools leave the default selection'},
        ids: leave,
        description: `${stayAvailable.length} of them stay available by opting in`,
      })
    if (join.length)
      facts.push({
        type: 'fact' as const,
        id: 'join-default',
        count: join.length,
        noun: {singular: 'tool joins the default selection', plural: 'tools join the default selection'},
        ids: join,
      })
    if (now)
      facts.push({
        type: 'fact' as const,
        id: 'default-tokens',
        count: now.tokens,
        noun: {singular: 'default token', plural: 'default tokens'},
        description: 'Approximate tokens of the tool definitions the default selection loads (JSON bytes ÷ 4)',
        ...summaryChange(was?.tokens, now.tokens),
      })
    return facts
  },
}

/** The items to draw: the union of both revisions in diff mode, otherwise one revision (a held pane's). */
function itemsOf(props: Props): Item[] {
  if (props.diff) return diffModel(props.model).entities.map(item => ({id: item.id, row: item.row, entity: item.entity, mark: item.change}))
  const side = props.pane ?? (props.progress < 0.5 ? 'before' : 'after')
  return props.model.entities.flatMap(row => {
    const entity = side === 'before' ? row.before : row.after
    return entity ? [{id: row.id, row, entity}] : []
  })
}

/**
 * The tool-selection projection: which of github-mcp-server's tools a client gets by default, and what it takes to
 * get the rest. The default selection's size leads; then each toolset lists its tools in a table by how they are
 * selected (loaded by default, opt-in, behind a feature flag), so a tool that leaves the default selection reads as
 * its Selection cell changing.
 */
export function View(props: Props) {
  const items = useMemo(() => itemsOf(props), [props.model, props.diff, props.pane, props.progress])
  const {before, after} = revisions(props.init)
  const counts = useMemo(() => ({before: tallies(before), after: tallies(after)}), [before, after])

  const toolsets = useMemo(() => items.filter(item => isToolset(item.entity)).sort((a, b) => compareToolsets(a.entity, b.entity)), [items])
  // A toolset's tools as table rows, from both revisions: the table draws each in the version it shows.
  const toolsByToolset = useMemo(() => {
    const byToolset = new Map<string, Row[]>()
    for (const row of props.model.entities) {
      const tool = row.after ?? row.before
      if (!tool || !isTool(tool)) continue
      const id = toolsetOf(tool)
      byToolset.set(id, [...(byToolset.get(id) ?? []), row])
    }
    return byToolset
  }, [props.model])

  // In the Changes scope a toolset shows when it, or a tool in it, changed; the rest fold. Its table folds its
  // unchanged tools by the host's scope.
  const toolsetScope = useMemo(() => {
    if (!props.scope) return undefined
    const changes = props.scope.changes
    const shown = new Set(
      toolsets
        .filter(toolset => changes.has(toolset.id) || (toolsByToolset.get(toolset.entity.label) ?? []).some(row => changes.has(row.id)))
        .map(toolset => toolset.id),
    )
    return {...props.scope, shown}
  }, [props.scope, toolsets, toolsByToolset])
  // Without the Changes scope (one revision, or a comparison's All), toolsets a client only opts into that didn't change
  // share one table, so the view leads with what every client loads.
  const summarized = useMemo(
    () =>
      props.scope
        ? new Set<string>()
        : new Set(
            toolsets
              .filter(toolset => toolsetRole(toolset.entity) !== 'default' && !isChanged(toolset.row))
              .filter(toolset => !(toolsByToolset.get(toolset.entity.label) ?? []).some(isChanged))
              .map(toolset => toolset.id),
          ),
    [props.scope, toolsets, toolsByToolset],
  )
  const listed = useMemo(() => toolsets.filter(toolset => !summarized.has(toolset.id)), [toolsets, summarized])
  const {entries, expand, collapse} = useFolds(listed, item => item.id, toolsetScope)

  if (!items.length) return <EmptyDomain>This revision has no tools.</EmptyDomain>
  return (
    <ContentView>
      <Stack gap={4}>
        <SelectionLedger {...props} />
        {entries.map(entry =>
          entry.type === 'fold' ? (
            <Fold
              key={`fold:${entry.key}`}
              count={entry.items.length}
              noun="toolsets"
              open={entry.open}
              onToggle={() => (entry.open ? collapse : expand)(entry.key)}
            />
          ) : (
            <ToolsetGroup
              key={entry.item.id}
              props={props}
              toolset={entry.item}
              rows={toolsByToolset.get(entry.item.entity.label) ?? []}
              counts={counts}
            />
          ),
        )}
        <DefinitionChanges props={props} />
        <OptInToolsets props={props} rows={toolsets.filter(toolset => summarized.has(toolset.id)).map(toolset => toolset.row)} counts={counts} />
        <FlagTable {...props} />
      </Stack>
    </ContentView>
  )
}

/**
 * What a reviewer needs first, as the selection table's heading: what moves in or out of the default selection, then
 * whether the tools stay available and what the default selection's definitions cost. Undefined when nothing moves.
 */
function headline(before: Extraction | undefined, after: Extraction | undefined, comparing: boolean) {
  if (!comparing) return undefined
  const {leave, join, stayAvailable} = defaultMoves(before, after)
  if (!leave.length && !join.length) return undefined
  const was = defaultSelection(before)
  const now = defaultSelection(after)
  const count = was && now && was.tools !== now.tools ? ` (${was.tools} → ${now.tools})` : ''
  const moves: string[] = []
  if (leave.length) moves.push(`${toolsText(leave.length)} ${leave.length === 1 ? 'leaves' : 'leave'} the default selection${count}`)
  if (join.length) moves.push(`${toolsText(join.length)} ${join.length === 1 ? 'joins' : 'join'} it${leave.length ? '' : count}`)
  const notes: string[] = []
  if (leave.length)
    notes.push(
      stayAvailable.length === leave.length
        ? `${leave.length === 1 ? 'it stays' : 'all stay'} available by opting in`
        : `${stayAvailable.length} of ${leave.length} stay available by opting in`,
    )
  const delta = was && now ? now.tokens - was.tokens : 0
  if (was && now && delta !== 0) {
    const share = was.tokens ? Math.round((Math.abs(delta) / was.tokens) * 1000) / 10 : 0
    const sign = delta < 0 ? '−' : '+'
    notes.push(`default definitions ${tokensText(was.tokens)} → ${tokensText(now.tokens)} (${sign}${share}%)`)
  }
  return {title: moves.join('; '), meta: notes.join(' · ')}
}

const selectionColumns: DataTableColumn<Entity>[] = [
  {id: 'selection', label: 'Selection', value: entity => entity.label},
  {id: 'tools', label: 'Tools', value: entity => entity.data?.tools as number, sort: 'number'},
  {id: 'tokens', label: '≈ Tokens', value: entity => entity.data?.approxTokens as number, sort: 'number'},
  {id: 'config', label: 'Flags', value: entity => (entity.data?.config as string | undefined) ?? '', font: 'code'},
]

/** What each configuration loads: tool count and approximate size of the definitions a client receives. */
function SelectionLedger(props: Props) {
  const tableProps = useTableProps(props, 'selections')
  const rows = useMemo(
    () =>
      props.model.entities
        .filter(row => isSelection(row.after ?? row.before))
        .sort((a, b) => selectionOrder.indexOf(a.id) - selectionOrder.indexOf(b.id)),
    [props.model],
  )
  const {before, after} = revisions(props.init)
  const lead = headline(before, after, props.comparing)
  if (!rows.length) return null
  return (
    <Group title={lead?.title ?? 'Tool definitions each configuration loads'} meta={lead?.meta}>
      <DataTable {...tableProps} label="Selections" noun="selections" columns={selectionColumns} rows={rows} sort={null} />
    </Group>
  )
}

/** A toolset's tools and their definitions' size, over every lane, in the revision that tally counts. */
const toolsetTotal = (tallies: Tallies, toolset: Entity) => {
  const tally = tallies.get(toolset.label)
  if (!tally) return undefined
  return Object.values(tally).reduce((sum, lane) => ({tools: sum.tools + lane.tools, tokens: sum.tokens + lane.tokens}), {...emptyTally})
}

/** Toolsets a client only opts into, unchanged: one row each, so they don't push what every client loads down the view. */
function OptInToolsets({props, rows, counts}: {props: Props; rows: Row[]; counts: {before: Tallies; after: Tallies}}) {
  const tableProps = useTableProps(props, 'opt-in-toolsets')
  const columns = useMemo<DataTableColumn<Entity>[]>(
    () => [
      {id: 'toolset', label: 'Toolset', value: entity => entity.label, font: 'code'},
      {id: 'kind', label: 'Kind', value: entity => toolsetRoleText[toolsetRole(entity)]},
      {id: 'tools', label: 'Tools', value: entity => toolsetTotal(counts.after, entity)?.tools, sort: 'number'},
      {id: 'tokens', label: '≈ Tokens', value: entity => toolsetTotal(counts.after, entity)?.tokens, sort: 'number'},
    ],
    [counts],
  )
  if (!rows.length) return null
  return (
    <Group title="Toolsets a client opts into">
      <DataTable {...tableProps} label="Opt-in toolsets" noun="toolsets" columns={columns} rows={rows} sort={null} />
    </Group>
  )
}

/** The tools each feature flag enables in one revision, and their definitions' size. */
function flagTotals(extraction: Extraction | undefined) {
  const totals = new Map<string, {tools: number; tokens: number}>()
  for (const entity of extraction?.entities ?? []) {
    if (!isTool(entity)) continue
    for (const flag of flagsOf(entity)) {
      const total = totals.get(flag) ?? {tools: 0, tokens: 0}
      totals.set(flag, {tools: total.tools + 1, tokens: total.tokens + tokensOf(entity)})
    }
  }
  return totals
}

function FlagTable(props: Props) {
  const tableProps = useTableProps(props, 'feature-flags')
  const rows = useMemo(() => props.model.entities.filter(row => isFlag(row.after ?? row.before)), [props.model])
  const {after} = revisions(props.init)
  const columns = useMemo<DataTableColumn<Entity>[]>(() => {
    const totals = flagTotals(after)
    return [
      {id: 'flag', label: 'Feature flag', value: entity => entity.label, font: 'code'},
      {id: 'tools', label: 'Tools', value: entity => totals.get(entity.label)?.tools, sort: 'number'},
      {id: 'tokens', label: '≈ Tokens', value: entity => totals.get(entity.label)?.tokens, sort: 'number'},
      {id: 'insiders', label: 'In insiders mode', value: entity => (entity.data?.insiders === true ? 'Yes' : 'No')},
    ]
  }, [after])
  if (!rows.length || (props.scope && !rows.some(row => props.scope!.changes.has(row.id)))) return null
  return (
    <Group title="Feature flags">
      <DataTable {...tableProps} label="Feature flags" noun="feature flags" columns={columns} rows={rows} />
    </Group>
  )
}

const laneWords: Record<Lane, string> = {default: 'Default', 'opt-in': 'Opt-in', 'feature-flag': 'Feature flag'}

/** How a tool is selected, as its Selection cell says it: its lane, or for a flagged tool the flag that enables it. */
const selectionText = (tool: Entity) => (laneOf(tool) === 'feature-flag' ? flagsOf(tool).join(', ') : laneWords[laneOf(tool)])

/** A flag's name is code; a lane's name is words. */
const selectionFont = (tool: Entity) => (laneOf(tool) === 'feature-flag' ? 'code' : 'text')

const laneRank: Record<Lane, number> = {default: 0, 'opt-in': 1, 'feature-flag': 2}

/** Tools in a toolset's table: those loaded by default first, then opt-in, then flagged, each by name. */
const compareTools = (a: Row, b: Row) => {
  const was = a.after ?? a.before
  const now = b.after ?? b.before
  if (!was || !now) return 0
  return laneRank[laneOf(was)] - laneRank[laneOf(now)] || (was.label < now.label ? -1 : was.label > now.label ? 1 : 0)
}

const toolColumns: DataTableColumn<Entity>[] = [
  {id: 'tool', label: 'Tool', value: entity => entity.label, font: 'code'},
  {id: 'selection', label: 'Selection', value: selectionText, font: selectionFont},
  {id: 'access', label: 'Access', value: accessOf},
  {id: 'tokens', label: '≈ Tokens', value: tokensOf, sort: 'number'},
]

/** A lane's measure: one revision's, or in diff mode the old value struck through before the new one, then its unit. */
function measure(props: Props, before: number, after: number, unit: (n: number) => string, prefix = ''): ReactNode {
  const shown = props.pane === 'before' ? before : after
  if (!props.comparing || before === after || !props.diff) return `${prefix}${shown.toLocaleString('en-US')} ${unit(shown)}`
  return (
    <>
      <ValueChange variant="text" before={`${prefix}${before.toLocaleString('en-US')}`} after={`${prefix}${after.toLocaleString('en-US')}`} /> {unit(after)}
    </>
  )
}

const defaultUnit = () => 'by default'
const tokenUnit = () => 'tokens'

/** A tool behind a feature flag in both revisions that didn't change. */
const isFlaggedAndUnchanged = (row: Row) =>
  !isChanged(row) && [row.before, row.after].every(tool => !tool || laneOf(tool) === 'feature-flag')

/** Whether a tool changed in a way its table row doesn't show: its parameters, description or toolset. */
const changedBeyondRow = (row: Row) =>
  !!row.before &&
  !!row.after &&
  isChanged(row) &&
  (signatureOf(row.before) !== signatureOf(row.after) ||
    row.before.data?.description !== row.after.data?.description ||
    toolsetOf(row.before) !== toolsetOf(row.after))

/**
 * A toolset: its tools as a table (how each is selected, its access and its definition's size), headed by what the
 * toolset loads by default.
 */
function ToolsetGroup({props, toolset, rows, counts}: {props: Props; toolset: Item; rows: Row[]; counts: {before: Tallies; after: Tallies}}) {
  const id = toolset.entity.label
  const tableProps = useTableProps(props, `toolset:${id}`)
  // Without the Changes scope, tools behind a feature flag that didn't change are counted here and listed by flag in the
  // Feature flags table, so the toolset's table holds what a client can select.
  const flagged = useMemo(() => (props.scope ? [] : rows.filter(isFlaggedAndUnchanged)), [rows, props.scope])
  const sorted = useMemo(() => rows.filter(row => !flagged.includes(row)).sort(compareTools), [rows, flagged])
  const was = counts.before.get(id)?.default ?? emptyTally
  const now = counts.after.get(id)?.default ?? emptyTally
  const role = toolsetRole(toolset.entity)
  const meta = (
    <>
      {toolsetRoleText[role]}
      {(was.tools > 0 || now.tools > 0) && (
        <>
          {' · '}
          {measure(props, was.tools, now.tools, defaultUnit)}
          {' · '}
          {measure(props, was.tokens, now.tokens, tokenUnit, '≈')}
        </>
      )}
      {flagged.length > 0 && ` · ${flagged.length} behind feature flags`}
    </>
  )
  return (
    <Group
      id={toolset.id}
      title={id}
      titleFont="code"
      meta={meta}
      selected={props.selectedId === toolset.id}
      onSelect={props.onSelect}
      change={toolset.row}
      emphasis={isChanged(toolset.row) ? props.emphasis(toolset.row) : 0}
      mark={toolset.mark}
      padded={sorted.length === 0}
    >
      {sorted.length === 0 ? (
        <Text variant="meta" tone="muted">
          Its tools are defined by the remote server, not this repository.
        </Text>
      ) : (
        <DataTable {...tableProps} label={`${id} tools`} noun="tools" columns={toolColumns} rows={sorted} sort={null} />
      )}
    </Group>
  )
}

/** A tool's parameters from its signature, by name (with `?` when optional), each with its type. */
const parameters = (tool: Entity): Map<string, string> => {
  const signature = signatureOf(tool).replace(/^\(|\)$/g, '')
  const result = new Map<string, string>()
  for (const parameter of signature ? signature.split(/, (?=[a-zA-Z_][a-zA-Z0-9_]*\??: )/) : []) {
    const colon = parameter.indexOf(': ')
    result.set(parameter.slice(0, colon), parameter.slice(colon + 2))
  }
  return result
}

const bareName = (name: string) => name.replace(/\?$/, '')

/** Facts for a changed signature: parameters gained or lost by name, then each kept parameter whose type changed. */
function parameterFacts(was: Entity, now: Entity): ReactNode[] {
  const before = parameters(was)
  const after = parameters(now)
  const beforeNames = new Map([...before.keys()].map(name => [bareName(name), name]))
  const afterNames = new Map([...after.keys()].map(name => [bareName(name), name]))
  const facts: ReactNode[] = []
  const lost = [...beforeNames.keys()].filter(name => !afterNames.has(name))
  const gained = [...afterNames.keys()].filter(name => !beforeNames.has(name))
  if (lost.length || gained.length)
    facts.push(
      <Fact key="parameters" label="Parameters" font="code">
        <ValueChange font="code" before={[...beforeNames.keys()]} after={[...afterNames.keys()]} />
      </Fact>,
    )
  for (const [name, wasName] of beforeNames) {
    const nowName = afterNames.get(name)
    if (!nowName) continue
    const wasType = `${wasName.endsWith('?') ? 'optional ' : ''}${before.get(wasName)}`
    const nowType = `${nowName.endsWith('?') ? 'optional ' : ''}${after.get(nowName)}`
    if (wasType !== nowType)
      facts.push(
        <Fact key={`parameter:${name}`} label={name} font="code">
          <ValueChange variant="text" font="code" before={wasType} after={nowType} />
        </Fact>,
      )
  }
  return facts
}


/** In the diff, the tools whose definitions changed beyond their table rows, a card each saying how. */
function DefinitionChanges({props}: {props: Props}) {
  const rows = useMemo(
    () =>
      props.diff
        ? props.model.entities.filter(row => isTool(row.after ?? row.before) && changedBeyondRow(row)).sort(compareTools)
        : [],
    [props.model, props.diff],
  )
  if (!rows.length) return null
  return (
    <Group title="Changed definitions">
      <Stack gap={2}>
        {rows.map(row => (
          <ToolCard key={row.id} row={row} props={props} />
        ))}
      </Stack>
    </Group>
  )
}

/** A tool whose definition changed beyond its table row: each changed field with its old and new value. */
function ToolCard({row, props}: {row: Row; props: Props}) {
  const was = row.before!
  const now = row.after!
  const facts: ReactNode[] = []
  if (toolsetOf(was) !== toolsetOf(now))
    facts.push(
      <Fact key="toolset" label="Toolset" font="code">
        <ValueChange variant="text" font="code" before={toolsetOf(was)} after={toolsetOf(now)} />
      </Fact>,
    )
  if (signatureOf(was) !== signatureOf(now)) facts.push(...parameterFacts(was, now))
  if (was.data?.description !== now.data?.description)
    facts.push(
      <Fact key="description" label="Description">
        <ValueChange variant="text" before={String(was.data?.description ?? '')} after={String(now.data?.description ?? '')} />
      </Fact>,
    )
  return (
    <EntityCard
      id={row.id}
      label={now.label}
      titleFont="code"
      subtitle={toolsetOf(now)}
      subtitleFont="code"
      selected={props.selectedId === row.id}
      onSelect={props.onSelect}
      change={row}
      emphasis={props.emphasis(row)}
      mark="modified"
    >
      {facts.length > 0 && <Facts>{facts}</Facts>}
    </EntityCard>
  )
}
