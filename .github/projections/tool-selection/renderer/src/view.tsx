import {useMemo} from 'react'
import type {ReactNode} from 'react'
import {diffModel, isChanged, summaryChange, token} from '@githubnext/projections-sdk/kit'
import type {Entity, Extraction} from '@githubnext/projections-sdk/kit'
import {
  Code,
  ContentView,
  DataTable,
  EmptyDomain,
  EntityCard,
  Fact,
  Facts,
  Fold,
  Group,
  Inline,
  Stack,
  StatusNotice,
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
  laneTitles,
  lanes,
  signatureOf,
  tallies,
  tokensOf,
  tokensText,
  toolsetOf,
  toolsetRole,
  toolsetRoleText,
  toolsText,
} from './model.js'
import type {Lane, LaneTally, Tallies} from './model.js'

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
 * get the rest. The default selection's size leads; then each toolset splits its tools into lanes by how they are
 * selected (loaded by default, opt-in, behind a feature flag), so a tool that leaves the default selection is seen
 * moving lanes inside its toolset.
 */
export function View(props: Props) {
  const items = useMemo(() => itemsOf(props), [props.model, props.diff, props.pane, props.progress])
  const {before, after} = revisions(props.init)
  const counts = useMemo(() => ({before: tallies(before), after: tallies(after)}), [before, after])

  const toolsets = useMemo(() => items.filter(item => isToolset(item.entity)).sort((a, b) => compareToolsets(a.entity, b.entity)), [items])
  const toolsByToolset = useMemo(() => {
    const byToolset = new Map<string, Item[]>()
    for (const item of items) {
      if (!isTool(item.entity)) continue
      const id = toolsetOf(item.entity)
      byToolset.set(id, [...(byToolset.get(id) ?? []), item])
    }
    return byToolset
  }, [items])

  // In the Changes scope a toolset shows when it, or a tool in it, changed; the rest fold. Its lanes fold by the
  // host's scope, which keeps a change's neighbors as context.
  const toolsetScope = useMemo(() => {
    if (!props.scope) return undefined
    const changes = props.scope.changes
    const shown = new Set(
      toolsets
        .filter(toolset => changes.has(toolset.id) || (toolsByToolset.get(toolset.entity.label) ?? []).some(tool => changes.has(tool.id)))
        .map(toolset => toolset.id),
    )
    return {...props.scope, shown}
  }, [props.scope, toolsets, toolsByToolset])
  const {entries, expand, collapse} = useFolds(toolsets, item => item.id, toolsetScope)

  if (!items.length) return <EmptyDomain>This revision has no tools.</EmptyDomain>
  return (
    <ContentView>
      <Stack gap={4}>
        <Headline before={before} after={after} comparing={props.comparing} />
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
              tools={toolsByToolset.get(entry.item.entity.label) ?? []}
              counts={counts}
              scope={props.scope}
            />
          ),
        )}
        <FlagTable {...props} />
      </Stack>
    </ContentView>
  )
}

/** The one sentence a reviewer needs: what moves in or out of the default selection, and what it costs. */
function Headline({before, after, comparing}: {before?: Extraction; after?: Extraction; comparing: boolean}) {
  if (!comparing) return null
  const {leave, join, stayAvailable} = defaultMoves(before, after)
  if (!leave.length && !join.length) return null
  const was = defaultSelection(before)
  const now = defaultSelection(after)
  const parts: string[] = []
  const count = was && now && was.tools !== now.tools ? ` (${was.tools} → ${now.tools})` : ''
  if (leave.length) {
    const available =
      stayAvailable.length === leave.length
        ? `${leave.length === 1 ? 'it stays' : 'all stay'} available by opting in`
        : `${stayAvailable.length} of ${leave.length} stay available by opting in`
    parts.push(`${toolsText(leave.length)} ${leave.length === 1 ? 'leaves' : 'leave'} the default selection${count}; ${available}`)
  }
  if (join.length) parts.push(`${toolsText(join.length)} ${join.length === 1 ? 'joins' : 'join'} the default selection${leave.length ? '' : count}`)
  const delta = was && now ? now.tokens - was.tokens : 0
  const share = was && was.tokens ? Math.round((Math.abs(delta) / was.tokens) * 1000) / 10 : 0
  const sign = delta <= 0 ? '−' : '+'
  return (
    <StatusNotice>
      <Stack gap={1}>
        <Text variant="heading">{parts.join('. ')}.</Text>
        {was && now && delta !== 0 && (
          <Text variant="meta" tone="muted">
            Default tool definitions {tokensText(was.tokens)} → {tokensText(now.tokens)} ({sign}
            {Math.abs(delta).toLocaleString('en-US')} tokens, {sign}
            {share}%)
          </Text>
        )}
      </Stack>
    </StatusNotice>
  )
}

const selectionColumns: DataTableColumn<Entity>[] = [
  {id: 'selection', label: 'Selection', value: entity => entity.label},
  {id: 'tools', label: 'Tools', value: entity => entity.data?.tools as number, sort: 'number'},
  {id: 'tokens', label: '≈ Tokens', value: entity => entity.data?.approxTokens as number, sort: 'number'},
  {id: 'config', label: 'Flags', value: entity => (entity.data?.config as string | undefined) ?? '', font: 'code'},
]

/** What each configuration loads: tool count and approximate size of the definitions a client receives. */
function SelectionLedger(props: Props) {
  const tableProps = useTableProps(props)
  const rows = useMemo(
    () =>
      props.model.entities
        .filter(row => isSelection(row.after ?? row.before))
        .sort((a, b) => selectionOrder.indexOf(a.id) - selectionOrder.indexOf(b.id)),
    [props.model],
  )
  if (!rows.length) return null
  return (
    <Group title="Tool definitions each configuration loads">
      <DataTable {...tableProps} label="Selections" noun="selections" columns={selectionColumns} rows={rows} sort={null} />
    </Group>
  )
}

const flagColumns: DataTableColumn<Entity>[] = [
  {id: 'flag', label: 'Feature flag', value: entity => entity.label, font: 'code'},
  {id: 'insiders', label: 'In insiders mode', value: entity => (entity.data?.insiders === true ? 'Yes' : 'No')},
]

function FlagTable(props: Props) {
  const tableProps = useTableProps(props)
  const rows = useMemo(() => props.model.entities.filter(row => isFlag(row.after ?? row.before)), [props.model])
  if (!rows.length || (props.scope && !rows.some(row => props.scope!.changes.has(row.id)))) return null
  return (
    <Group title="Feature flags">
      <DataTable {...tableProps} label="Feature flags" noun="feature flags" columns={flagColumns} rows={rows} />
    </Group>
  )
}

function ToolsetGroup({
  props,
  toolset,
  tools,
  counts,
  scope,
}: {
  props: Props
  toolset: Item
  tools: Item[]
  counts: {before: Tallies; after: Tallies}
  scope: Props['scope']
}) {
  const id = toolset.entity.label
  const holdsChanges = tools.some(tool => isChanged(tool.row))
  const tally = (side: Tallies, lane: Lane): LaneTally => side.get(id)?.[lane] ?? emptyTally
  // The default lane always shows, since it is what every client loads. In the Changes scope another lane shows only
  // when its tools or its count changed.
  const shownLanes = lanes.filter(lane => {
    const was = tally(counts.before, lane)
    const now = tally(counts.after, lane)
    if (!was.tools && !now.tools) return false
    if (lane === 'default' || !scope) return true
    return was.tools !== now.tools || tools.some(tool => laneOf(tool.entity) === lane && scope.changes.has(tool.id))
  })
  const description = toolset.entity.data?.description as string | undefined
  return (
    <Group
      id={toolset.id}
      title={id}
      titleFont="code"
      meta={toolsetRoleText[toolsetRole(toolset.entity)]}
      selected={props.selectedId === toolset.id}
      onSelect={props.onSelect}
      change={toolset.row}
      emphasis={isChanged(toolset.row) ? props.emphasis(toolset.row) : 0}
      mark={toolset.mark}
      holdsChanges={holdsChanges}
      padded
    >
      <Stack gap={3}>
        {description && (
          <Text variant="meta" tone="muted">
            {description}
          </Text>
        )}
        {shownLanes.length === 0 ? (
          <Text variant="meta" tone="muted">
            Its tools are defined by the remote server, not this repository.
          </Text>
        ) : (
          <div style={{display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 22rem), 1fr))', alignItems: 'start', gap: token.space(3)}}>
            {shownLanes.map(lane => (
              <LaneView
                key={lane}
                lane={lane}
                props={props}
                tools={tools.filter(tool => laneOf(tool.entity) === lane)}
                before={tally(counts.before, lane)}
                after={tally(counts.after, lane)}
                scope={scope}
              />
            ))}
          </div>
        )}
      </Stack>
    </Group>
  )
}

/** What a person does to get a lane's tools, said once under its title. */
const laneHints: Record<Lane, ReactNode> = {
  default: 'Every client gets these definitions',
  'opt-in': (
    <>
      Name the tool in <Code>X-MCP-Tools</Code> or <Code>--tools</Code>, or name its toolset
    </>
  ),
  'feature-flag': (
    <>
      Enable its flag in <Code>X-MCP-Features</Code> or <Code>--features</Code>
    </>
  ),
}

const laneStyle = (lane: Lane) => ({
  border: `1px ${lane === 'default' ? 'solid' : 'dotted'} ${token.color(lane === 'default' ? 'border-emphasis' : 'border')}`,
  borderRadius: token.radius('md'),
  padding: token.space(3),
  background: lane === 'default' ? token.color('surface-inset') : 'transparent',
  minWidth: 0,
})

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

const toolUnit = (n: number) => (n === 1 ? 'tool' : 'tools')
const tokenUnit = () => 'tokens'


function LaneView({
  lane,
  props,
  tools,
  before,
  after,
  scope,
}: {
  lane: Lane
  props: Props
  tools: Item[]
  before: LaneTally
  after: LaneTally
  scope: Props['scope']
}) {
  const sorted = useMemo(() => [...tools].sort((a, b) => (a.entity.label < b.entity.label ? -1 : a.entity.label > b.entity.label ? 1 : 0)), [tools])
  const {entries, expand, collapse} = useFolds(sorted, item => item.id, scope)
  return (
    <section aria-label={laneTitles[lane]} style={laneStyle(lane)}>
      <Stack gap={2}>
        <Stack gap={1}>
          <Inline gap={2} align="baseline">
            <Text variant="label">{laneTitles[lane]}</Text>
            <Text variant="meta" tone="muted">
              {measure(props, before.tools, after.tools, toolUnit)}
              {lane === 'default' && <> · {measure(props, before.tokens, after.tokens, tokenUnit, '≈')}</>}
            </Text>
          </Inline>
          <Text variant="meta" tone="subtle">
            {laneHints[lane]}
          </Text>
        </Stack>
        {entries.length > 0 && (
          <Stack gap={2}>
            {entries.map(entry =>
              entry.type === 'fold' ? (
                <Fold
                  key={`fold:${entry.key}`}
                  count={entry.items.length}
                  noun="tools"
                  open={entry.open}
                  onToggle={() => (entry.open ? collapse : expand)(entry.key)}
                />
              ) : (
                <ToolCard key={entry.item.id} item={entry.item} props={props} />
              ),
            )}
          </Stack>
        )}
      </Stack>
    </section>
  )
}

const laneWords: Record<Lane, string> = {default: 'default', 'opt-in': 'opt-in', 'feature-flag': 'feature flag'}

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

const sameList = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((value, i) => value === b[i])

function ToolCard({item, props}: {item: Item; props: Props}) {
  const {entity, row} = item
  const was = row.before
  const now = row.after
  const modified = props.comparing && was && now && isChanged(row)
  const facts: ReactNode[] = []
  if (modified) {
    if (laneOf(was) !== laneOf(now))
      facts.push(
        <Fact key="selection" label="Selection">
          <ValueChange variant="text" before={laneWords[laneOf(was)]} after={laneWords[laneOf(now)]} />
        </Fact>,
      )
    if (toolsetOf(was) !== toolsetOf(now))
      facts.push(
        <Fact key="toolset" label="Toolset" font="code">
          <ValueChange variant="text" font="code" before={toolsetOf(was)} after={toolsetOf(now)} />
        </Fact>,
      )
    if (accessOf(was) !== accessOf(now))
      facts.push(
        <Fact key="access" label="Access">
          <ValueChange variant="text" before={accessOf(was)} after={accessOf(now)} />
        </Fact>,
      )
    if (signatureOf(was) !== signatureOf(now)) facts.push(...parameterFacts(was, now))
    if (!sameList(flagsOf(was), flagsOf(now)))
      facts.push(
        <Fact key="flags" label="Feature flags" font="code">
          <ValueChange font="code" before={flagsOf(was)} after={flagsOf(now)} />
        </Fact>,
      )
    if (was.data?.description !== now.data?.description)
      facts.push(
        <Fact key="description" label="Description">
          <ValueChange variant="text" before={String(was.data?.description ?? '')} after={String(now.data?.description ?? '')} />
        </Fact>,
      )
    if (tokensOf(was) !== tokensOf(now))
      facts.push(
        <Fact key="size" label="Size">
          <ValueChange variant="text" before={tokensText(tokensOf(was))} after={tokensText(tokensOf(now))} />
        </Fact>,
      )
  }
  if (laneOf(entity) === 'feature-flag' && !facts.length)
    facts.push(
      <Fact key="flag" label="Flag" font="code">
        {flagsOf(entity).join(', ')}
      </Fact>,
    )
  return (
    <EntityCard
      id={item.id}
      label={entity.label}
      titleFont="code"
      subtitle={`${accessOf(entity)} · ${tokensText(tokensOf(entity))}`}
      selected={props.selectedId === item.id}
      onSelect={props.onSelect}
      change={row}
      emphasis={isChanged(row) ? props.emphasis(row) : 0}
      mark={item.mark}
    >
      {facts.length > 0 && <Facts>{facts}</Facts>}
    </EntityCard>
  )
}
