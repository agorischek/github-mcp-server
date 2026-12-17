import './table.css'
import {useMemo} from 'react'
import type {ReactNode} from 'react'
import {diffModel, fieldLines, isChanged, listDiff, summaryChange} from '@githubnext/projections-sdk/kit'
import type {Entity, Extraction, FieldLine, TableRow} from '@githubnext/projections-sdk/kit'
import {
  ChangeGlyph,
  Code,
  ContentView,
  DataTable,
  EmptyDomain,
  Fact,
  Facts,
  Fold,
  Group,
  Identifier,
  ProseDiff,
  Stack,
  Text,
  ValueChange,
  ValueList,
  useTableProps,
} from '@githubnext/projections-sdk/kit/react'
import type {DataTableColumn, RendererProps, ViewOptions} from '@githubnext/projections-sdk/kit/react'
import {useScopeFold} from './folds.js'
import {
  defaultSelectionId,
  laneRank,
  laneWords,
  leafToolFields,
  selectionOrder,
  shownLeaves,
  shownToolFields,
  tokenWords,
  toolsetRoleText,
} from './constants.js'
import {
  accessOf,
  compareToolsets,
  defaultMoves,
  defaultSelection,
  descriptionOf,
  emptyTally,
  flagTotals,
  flagsOf,
  formatCount,
  isFlag,
  isSelection,
  isTool,
  isToolset,
  laneOf,
  noTokens,
  parameterLines,
  parameterNames,
  rangeText,
  signatureOf,
  tallies,
  tokensOf,
  toolsetOf,
  toolsetRole,
  toolsetTotal,
} from './model.js'
import type {LaneTally, Tallies, TokenEstimate} from './model.js'

type Props = RendererProps
type Row = Props['model']['entities'][number]
type Side = 'before' | 'after'

/** One version of a row as a table draws it: the entity one revision has, the row it belongs to and which side it is. */
interface Item {
  entity: Entity
  row: Row
  side: Side
}

type ItemRow = TableRow<Item>

const toItemRow = (row: Row): ItemRow => ({
  id: row.id,
  status: row.status,
  renamed: row.renamed,
  before: row.before && {entity: row.before, row, side: 'before'},
  after: row.after && {entity: row.after, row, side: 'after'},
})

const revisions = (init: Props['init']): {before?: Extraction; after?: Extraction} =>
  init.mode === 'comparison' ? {before: init.before, after: init.after} : {before: init.extraction, after: init.extraction}

const tokenNote = (tokens: TokenEstimate | undefined) =>
  tokens?.estimator ? `${tokenWords.note} ${tokens.estimator} (${tokens.family ?? 'typical'})` : tokenWords.note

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
        count: now.tokens.estimate,
        noun: {singular: 'default token', plural: 'default tokens'},
        ids: [defaultSelectionId],
        description: `Estimated tokens of the tool definitions the default selection loads; a real count likely falls in ${rangeText(now.tokens)}. ${tokenNote(now.tokens)}.`,
        ...summaryChange(was?.tokens.estimate, now.tokens.estimate),
      })
    return facts
  },
}

/** The toolsets to draw: the union of both revisions in diff mode, otherwise one revision (a held pane's). */
function toolsetsOf(props: Props) {
  if (props.diff)
    return diffModel(props.model)
      .entities.filter(item => isToolset(item.entity))
      .map(item => ({id: item.id, row: item.row, entity: item.entity, mark: item.change}))
  const side = props.pane ?? (props.progress < 0.5 ? 'before' : 'after')
  return props.model.entities.flatMap(row => {
    const entity = side === 'before' ? row.before : row.after
    return entity && isToolset(entity) ? [{id: row.id, row, entity, mark: undefined}] : []
  })
}

type ToolsetItem = ReturnType<typeof toolsetsOf>[number]

/**
 * The tool-selection projection: which of github-mcp-server's tools a client gets by default, and what it takes to
 * get the rest. What each configuration loads leads; then each toolset lists its tools in a table by how they are
 * selected (loaded by default, opt-in, behind a feature flag), so a tool that leaves the default selection reads as
 * its Selection cell changing, and a changed definition reads on its own row.
 */
export function View(props: Props) {
  const toolsets = useMemo(() => toolsetsOf(props).sort((a, b) => compareToolsets(a.entity, b.entity)), [props.model, props.diff, props.pane, props.progress])
  const {before, after} = revisions(props.init)
  const counts = useMemo(() => ({before: tallies(before), after: tallies(after)}), [before, after])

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

  // In the Changes scope a toolset shows when it, or a tool in it, changed; the rest fold together after them. Its
  // table folds its unchanged tools by the host's scope.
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
  const {entries, toggle} = useScopeFold(listed, item => item.id, toolsetScope?.shown)

  if (!props.model.entities.some(row => isTool(row.after ?? row.before))) return <EmptyDomain>This revision has no tools.</EmptyDomain>
  return (
    <ContentView>
      <Stack gap={4}>
        <SelectionTable {...props} />
        {entries.map(entry =>
          entry.type === 'fold' ? (
            <Fold
              key={`fold:${entry.key}`}
              count={entry.items.length}
              noun="toolsets"
              singular="toolset"
              open={entry.open}
              onToggle={toggle}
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
        <OptInToolsets props={props} rows={toolsets.filter(toolset => summarized.has(toolset.id)).map(toolset => toolset.row)} counts={counts} />
        <FlagTable {...props} />
      </Stack>
    </ContentView>
  )
}

/**
 * A table's first column: the row's name, with its change status as the kit's glyph at the end of the cell rather than
 * in a Change column of its own. Plain text when the row is unchanged, so the kit sets it as a label.
 */
function headingColumn(props: Props, id: string, label: string, font: 'text' | 'code'): DataTableColumn<Item> {
  return {
    id,
    label,
    value: item => item.entity.label,
    font,
    render: item => {
      if (!isChanged(item.row)) return item.entity.label
      return (
        <span className="tool-selection-heading">
          {font === 'code' ? <Identifier>{item.entity.label}</Identifier> : <span>{item.entity.label}</span>}
          <span className="tool-selection-status">
            <ChangeGlyph change={item.row} emphasis={props.emphasis(item.row)} />
          </span>
        </span>
      )
    },
  }
}

/** A table's props: the kit's, its sort left to the rows' own order and its status drawn in each row's heading cell. */
function useTable(props: Props, id: string) {
  return {...useTableProps(props, id), comparing: false, sort: null, onSortChange: undefined}
}

const tokenColumns = (tokens: (item: Item) => TokenEstimate | undefined): DataTableColumn<Item>[] => [
  {id: 'tokens', label: tokenWords.heading, value: item => tokens(item)?.estimate, sort: 'number'},
  {id: 'range', label: tokenWords.range, value: item => rangeOf(tokens(item)), align: 'end'},
]

const rangeOf = (tokens: TokenEstimate | undefined) => (tokens ? rangeText(tokens) : undefined)

/** What each configuration loads: how many tools, and the estimated tokens of the definitions a client receives. */
function SelectionTable(props: Props) {
  const table = useTable(props, 'selections')
  const rows = useMemo(
    () =>
      props.model.entities
        .filter(row => isSelection(row.after ?? row.before))
        .sort((a, b) => selectionOrder.indexOf(a.id) - selectionOrder.indexOf(b.id))
        .map(toItemRow),
    [props.model],
  )
  const columns = useMemo<DataTableColumn<Item>[]>(
    () => [
      headingColumn(props, 'selection', 'Selection', 'text'),
      {id: 'tools', label: 'Tools', value: item => item.entity.data?.tools as number, sort: 'number'},
      ...tokenColumns(item => tokensOf(item.entity)),
      {id: 'config', label: 'Flags', value: item => (item.entity.data?.config as string | undefined) ?? '', font: 'code'},
    ],
    [props.emphasis],
  )
  if (!rows.length) return null
  const sample = tokensOf(rows[0].after?.entity ?? rows[0].before?.entity)
  return (
    <Group title="What each configuration loads" meta={`${tokenNote(sample)}; a real count likely falls in its range`}>
      <DataTable {...table} label="Selections" noun="selections" columns={columns} rows={rows} />
    </Group>
  )
}

/** Toolsets a client only opts into, unchanged: one row each, so they don't push what every client loads down the view. */
function OptInToolsets({props, rows, counts}: {props: Props; rows: Row[]; counts: Record<Side, Tallies>}) {
  const table = useTable(props, 'opt-in-toolsets')
  const total = (item: Item) => toolsetTotal(counts[item.side], item.entity.label)
  const columns: DataTableColumn<Item>[] = [
    headingColumn(props, 'toolset', 'Toolset', 'code'),
    {id: 'kind', label: 'Kind', value: item => toolsetRoleText[toolsetRole(item.entity)]},
    {id: 'tools', label: 'Tools', value: item => total(item)?.tools, sort: 'number'},
    ...tokenColumns(item => total(item)?.tokens),
  ]
  if (!rows.length) return null
  return (
    <Group title="Toolsets a client opts into">
      <DataTable {...table} label="Opt-in toolsets" noun="toolsets" columns={columns} rows={rows.map(toItemRow)} />
    </Group>
  )
}

function FlagTable(props: Props) {
  const table = useTable(props, 'feature-flags')
  const rows = useMemo(() => props.model.entities.filter(row => isFlag(row.after ?? row.before)), [props.model])
  const {before, after} = revisions(props.init)
  const totals = useMemo(() => ({before: flagTotals(before), after: flagTotals(after)}), [before, after])
  const total = (item: Item): LaneTally | undefined => totals[item.side].get(item.entity.label)
  const columns: DataTableColumn<Item>[] = [
    headingColumn(props, 'flag', 'Feature flag', 'code'),
    {id: 'tools', label: 'Tools', value: item => total(item)?.tools, sort: 'number'},
    ...tokenColumns(item => total(item)?.tokens),
    {id: 'insiders', label: 'In insiders mode', value: item => (item.entity.data?.insiders === true ? 'Yes' : 'No')},
  ]
  if (!rows.length || (props.scope && !rows.some(row => props.scope!.changes.has(row.id)))) return null
  return (
    <Group title="Feature flags">
      <DataTable {...table} label="Feature flags" noun="feature flags" columns={columns} rows={rows.map(toItemRow)} />
    </Group>
  )
}

/** How a tool is selected, as its Selection cell says it: its lane, or for a flagged tool the flag that enables it. */
const selectionText = (tool: Entity) => (laneOf(tool) === 'feature-flag' ? flagsOf(tool).join(', ') : laneWords[laneOf(tool)])

/** A flag's name is code; a lane's name is words. */
const selectionFont = (item: Item) => (laneOf(item.entity) === 'feature-flag' ? 'code' : 'text')

/** Tools in a toolset's table: those loaded by default first, then opt-in, then flagged, each by name. */
const compareTools = (a: Row, b: Row) => {
  const was = a.after ?? a.before
  const now = b.after ?? b.before
  if (!was || !now) return 0
  return laneRank[laneOf(was)] - laneRank[laneOf(now)] || was.label.localeCompare(now.label)
}

/** A lane's measure: one revision's, or in diff mode the old value struck through before the new one, then its unit. */
function measure(props: Props, before: number, after: number, unit: string): ReactNode {
  const shown = props.pane === 'before' ? before : after
  if (!props.comparing || before === after || !props.diff) return `${formatCount(shown)} ${unit}`
  return (
    <>
      <ValueChange variant="text" before={formatCount(before)} after={formatCount(after)} /> {unit}
    </>
  )
}

/** A tool behind a feature flag in both revisions that didn't change. */
const isFlaggedAndUnchanged = (row: Row) => !isChanged(row) && [row.before, row.after].every(tool => !tool || laneOf(tool) === 'feature-flag')

/** A modified tool's changes beyond its row's columns: its parameters, its description and any other field. */
function definitionChanges(row: Row): ReactNode[] {
  const was = row.before
  const now = row.after
  if (!was || !now || row.status !== 'modified') return []
  const changes: ReactNode[] = []
  if (signatureOf(was) !== signatureOf(now))
    changes.push(
      <Fact key="parameters" label="Parameters">
        <ValueList
          label="Parameters"
          layout="lines"
          font="code"
          items={listDiff(parameterLines(was), parameterLines(now))
            .filter(item => item.op !== 'same')
            .map(item => ({key: item.key, label: item.text, change: item.op === 'same' ? undefined : item.op, was: item.was}))}
        />
      </Fact>,
    )
  if (descriptionOf(was) !== descriptionOf(now))
    changes.push(
      <Fact key="description" label="Description">
        <ProseDiff before={descriptionOf(was)} after={descriptionOf(now)} />
      </Fact>,
    )
  const lines = [
    ...fieldLines(row, {exclude: [...shownToolFields, ...leafToolFields]}),
    ...leafToolFields.flatMap(field =>
      fieldLines(row, {object: field})
        .filter(line => !shownLeaves[field]?.test(line.key))
        .map(line => ({...line, key: `${field}.${line.key}`})),
    ),
  ]
  for (const line of lines)
    changes.push(
      <Fact key={line.key} label={<Code>{line.key}</Code>} font="code">
        <FieldValue line={line} />
      </Fact>,
    )
  return changes
}

/** One field's change: the members a list gained and lost, the paths that changed in a deep value, or old and new. */
function FieldValue({line}: {line: FieldLine}) {
  if (line.details)
    return <Text>{`changed at ${line.details.paths.join(', ')}${line.details.more ? ` and ${line.details.more} more` : ''}`}</Text>
  if (line.members)
    return (
      <ValueList
        label={line.key}
        font="code"
        items={[
          ...line.members.removed.map(member => ({key: `removed:${member}`, label: member, change: 'removed' as const})),
          ...line.members.added.map(member => ({key: `added:${member}`, label: member, change: 'added' as const})),
        ]}
      />
    )
  return <ValueChange variant="text" font="code" before={line.before} after={line.after} />
}

/**
 * A toolset: its tools as a table (how each is selected, its access and its definition's estimated tokens), headed by
 * what the toolset loads by default. In the diff, a tool whose definition changed says how on its own row.
 */
function ToolsetGroup({props, toolset, rows, counts}: {props: Props; toolset: ToolsetItem; rows: Row[]; counts: Record<Side, Tallies>}) {
  const id = toolset.entity.label
  const table = useTable(props, `toolset:${id}`)
  // Without the Changes scope, tools behind a feature flag that didn't change are counted here and listed by flag in the
  // Feature flags table, so the toolset's table holds what a client can select.
  const flagged = useMemo(() => (props.scope ? [] : rows.filter(isFlaggedAndUnchanged)), [rows, props.scope])
  const sorted = useMemo(() => rows.filter(row => !flagged.includes(row)).sort(compareTools).map(toItemRow), [rows, flagged])
  const changes = useMemo(
    () => new Map(props.diff ? rows.map(row => [row.id, definitionChanges(row)] as const).filter(([, list]) => list.length) : []),
    [rows, props.diff],
  )
  const columns: DataTableColumn<Item>[] = [
    headingColumn(props, 'tool', 'Tool', 'code'),
    {id: 'selection', label: 'Selection', value: item => selectionText(item.entity), font: selectionFont},
    {id: 'access', label: 'Access', value: item => accessOf(item.entity)},
    ...tokenColumns(item => tokensOf(item.entity)),
    {
      id: 'definition',
      label: 'Definition',
      value: item => parameterNames(item.entity).join(', '),
      // The diff draws a changed definition's changes itself; otherwise the cell lists the version's parameters.
      render: item => {
        const list = changes.get(item.row.id)
        if (list) return <Facts>{list}</Facts>
        const names = parameterNames(item.entity)
        return names.length ? <ValueList label="Parameters" font="code" items={names.map(name => ({key: name, label: name}))} /> : undefined
      },
      changed: () => false,
      wrap: true,
      sort: false,
    },
  ]
  const was = counts.before.get(id)?.default ?? emptyTally
  const now = counts.after.get(id)?.default ?? emptyTally
  const meta = (
    <>
      {toolsetRoleText[toolsetRole(toolset.entity)]}
      {(was.tools > 0 || now.tools > 0) && (
        <>
          {' · '}
          {measure(props, was.tools, now.tools, 'by default')}
          {' · '}
          {measure(props, (was.tokens ?? noTokens).estimate, (now.tokens ?? noTokens).estimate, 'tokens')}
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
        <DataTable {...table} label={`${id} tools`} noun="tools" columns={columns} rows={sorted} />
      )}
    </Group>
  )
}
