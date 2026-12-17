# tool-selection renderer

The custom renderer for the `tool-selection` projection
(`.github/projections/tool-selection/projection.json`), built from the
Projections renderer kit (`@githubnext/projections-sdk`, pinned to v0.8.0 in
`package.json`). `npm run build` writes `dist/`, which is committed; heavy
commands on a shared machine go through plimsoll.

## TODO: use DataTable's heading status once Projections releases it

Wait for the first Projections release after v0.8.0 whose changelog lists
githubnext/projections#1241 (merged as c813f530; expected in v0.9.0). Until
then this renderer reproduces that change's placement A (each row's change
icon at the end of its heading cell, right-aligned) itself.

When that release ships:

1. Bump `@githubnext/projections-sdk` in `package.json` to that release's
   tarball, together with the `projections` CLI.
2. Pass `statusPlacement="heading"` to every `DataTable` in `src/view.tsx`
   (`useTable`) and drop the `comparing: false` override there.
3. Make `headingColumn` render the plain name again: delete its
   `ChangeGlyph` and the `tool-selection-heading` wrapper.
4. Delete `src/table.css` and its import in `src/view.tsx`.
5. Rebuild, run `projections check -p tool-selection --trust`, and redraw the
   renders on the `projection-renders` branch.
