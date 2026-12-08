import {defineConfig} from 'vite'
import {rendererConfig} from '@githubnext/projections-sdk/vite'

// `npm run build` writes dist/index.html, one self-contained page the host runs
// in a sandboxed frame, and dist/renderer.json. Commit dist/ with the sources.
export default defineConfig({
  ...rendererConfig({
    view: 'src/view.tsx',
    name: 'tool-selection',
    title: 'Tool selection',
    handles: [],
    // Diff first: a comparison opens in it. Side by side holds each revision's lanes.
    comparisonModes: ['diff', 'side-by-side'],
    // Containment is drawn as nesting (tools inside their toolset's group) and
    // feature-flag gating as each tool's lane and flag, so no relationship is drawn.
    capabilities: {drawsRelationships: false, changesScope: true},
  }),
  esbuild: {jsx: 'automatic'},
})
