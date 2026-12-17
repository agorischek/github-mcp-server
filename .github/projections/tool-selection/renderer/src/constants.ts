import type {Lane, ToolsetRole} from './model.js'

/** The selections, in the order the selection table lists them: what a client gets with no configuration first. */
export const selectionOrder = [
  'selection:default',
  'selection:default-read-only',
  'selection:default-insiders',
  'selection:all',
  'selection:all-read-only',
]

export const defaultSelectionId = 'selection:default'

export const toolsetRoleText: Record<ToolsetRole, string> = {
  default: 'Default toolset',
  'opt-in': 'Opt-in toolset',
  remote: 'Remote server only',
}

/** Default toolsets first, then opt-in ones, then those only the remote server has. */
export const toolsetRoleRank: Record<ToolsetRole, number> = {default: 0, 'opt-in': 1, remote: 2}

export const laneWords: Record<Lane, string> = {default: 'Default', 'opt-in': 'Opt-in', 'feature-flag': 'Feature flag'}

/** Tools loaded by default first, then opt-in ones, then those behind a feature flag. */
export const laneRank: Record<Lane, number> = {default: 0, 'opt-in': 1, 'feature-flag': 2}

export const accessWords = {readOnly: 'Read-only', write: 'Write'}

/**
 * A tool's `data` fields its table row already shows, or that follow from what it shows, so the row's definition
 * changes leave them out: its selection, access and tokens have columns of their own, its signature and description
 * are drawn as parameters and prose, and the rest are derived from those.
 */
export const shownToolFields = ['selection', 'readOnly', 'tokens', 'bytes', 'signature', 'description', 'inputSchema', 'attributes', 'defaultToolset']

/** Objects whose leaves a tool's definition changes name one by one, so a nested setting reads as its own path. */
export const leafToolFields = ['inputSchema', 'availability', 'featureFlags', 'annotations']

/**
 * Leaves the selection table already counts (which tools the default read-only and insiders selections load), and
 * input schema leaves the parameters' signatures already show (a parameter's type, its enum, whether it is required).
 */
export const shownLeaves: Record<string, RegExp> = {
  availability: /^(defaultReadOnly|defaultInsiders)$/,
  inputSchema: /^(required|properties\.[^.[]+)$|(^|\.)(type|enum|items|anyOf|oneOf)(\.|\[|$)|^required\[/,
}

export const tokenWords = {
  heading: 'Estimated tokens',
  unit: 'estimated tokens',
  note: 'Estimated with Projections’ token estimator',
}
