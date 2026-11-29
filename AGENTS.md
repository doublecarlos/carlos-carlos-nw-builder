## Technologies used

1. **npm + Vite.** `npm run dev`/`build`/`preview`. Real ES modules throughout.
2. **Vue 3 SFCs**, Composition API, `<script setup lang="ts">` everywhere.
3. **TypeScript, `strict: true`, real types, not `any`.**
4. **Modern JS/TS is expected** - `const`/`let`, arrows, classes, `?.`, `??`.
5. **Vitest + Playwright** - test stack

# Requirements

You are **required** to:

- Follow Vue JS best practices, checking vue-related skills if available
- Add or update tests for the behavior you changed, following `# Tests`
- Run `npm run fix` to perform formatting and linting
- Run `npm run typecheck` to perform typechecking
- Run `npm run test` to perform unit testing
- Run targeted E2E tests relevant to the changes made using `npm run test:ui -- <cli args>`.
- Check if code comments follow the practices outlined below

# Do not

You **MUST NOT**:

- Workaround Git commit hooks with flags to disable them
- Write a raw `<input>`/`<textarea>` outside `src/components/ui` (enforced by lint) - use `BaseInput`/`BaseTextarea`, or a dedicated `ui/` primitive for a genuinely novel control
- Use a bare `z-<number>` utility class (enforced by lint) - use the `--z-index-*` scale in `src/base.css`
- Put `flex-wrap` on a row of form controls outside `src/components/ui` (enforced by lint) - use `FormGrid`, `InputRow` or a `RepeatableRows` `#lead` card, `md:flex-wrap` when the row has its own phone layout, or `flow-wrap` for a flow of independent items
- Call a composable from inside a template expression - construct it once (in `<script setup>`, or cached by key for a per-row case) and read the result in the template
- Call `history.pushState`/`replaceState` or listen for `popstate` outside `src/lib/navigation.ts` and `src/lib/back-to-close.ts` (enforced by lint) - see `# Navigation`

# Good practices

- Use these prefixes when creating new branches: `feature/`, `bugfix/`, `chore/`
- Use data-testid for reliable test locators whenever possible. You are free to add this attribute to components if they don't already have it as needed.
- Code comments should be concise, direct and describe the design intent of what the code is doing now instead of comparing the code with an old implementation or refering to a github issue ID.
- An editor form's draft shape, its entity conversion and its change labels live in `src/lib/*-draft.ts`, not in the SFC - the SFC owns markup and reactive wiring only. See `src/lib/item-draft.ts` for the worked example.
- Motion is fast and never in the way: use the motion tokens in `src/base.css` (`transition-colors`, `animate-fade-in`, `animate-pop-in`), animate on enter only and close instantly, keep to `opacity`/`transform` within 200ms, and fade with opacity only over anything holding a fixed descendant (`ComboBoxMenu`). Rows highlighted by the keyboard get no transition.
- When adding a case to something that already handles two or more sibling cases, check whether it wants a descriptor table instead of another branch. No lint rule catches this one; `GROUPS` in `src/components/LayerEditor.vue` is the worked example, where four parallel selection refs, row builders and save/delete/revert handlers collapsed onto one entry per overlay group.

# Navigation

Back and Forward move between **places**; **transient layers** sit on top of them.

- A place lives in the URL's query string: the selected build or layer, the details tab, the stable reference, the layer editor's tab and open entry or new draft, the phone's pane. Add its param to `ROUTE_PARAMS` in `src/lib/route-model.ts`, which decides whether a change pushes or replaces and whether it can unmount a form.
- Write a place with `navigation.write`; pass `transient` only for steps that should not be stops of their own, like arrow-key browsing. Leave a place the way Back would with `navigation.retreat`. Apply what Back or Forward landed on in a `navigation.onTraverse` listener.
- A transient layer (modal, sheet, drawer, menu, combobox screen) holds Back with `useBackToClose` and never writes the URL.
- A dirty draft is asked about before a programmatic navigation by its caller (`draftGuard.confirmDiscard`), and before Back or Forward lands by the navigation guard.

# Tests

Tests here are guardrails: they catch unintended changes and side effects while agents edit the
code. A failure has to mean "something changed that the task didn't intend", so a test must not
fail on routine, intended edits.

## Writing tests

Before writing a test, ask what change would make it fail. If an ordinary edit would (adding
catalog data, rewording copy, an unrelated restyle), rewrite the test or skip it.

- **Pin decisions, not incidental output.** A deliberate product choice (which actions show at
  which width, an engine rule, a migration's mapping) is worth pinning. A value that just happens
  to come out of the code (a CSS variable string, a generated file's bytes) isn't.
- **Don't pin shipped data.** No counts, exact lists or values from `data/*.json`. Engine and lib
  tests build their own small catalog. Shipped data is guarded by `catalog.validate*` and the
  golden fixture.
- **Guard layout with relations, not numbers.** "Stays on one row", "below X", "inside the
  viewport", "not covered", "no sideways scroll" are fine. Exact widths, offsets, colors,
  borders, opacity or font weight aren't. Lint flags `toHaveCSS` and `getComputedStyle` in e2e
  specs; disable it per line only when the style is the behavior itself.
- **Pair a relative layout check with an absolute one.** "Level with" or "centered on" passes
  when both elements are equally broken, so add "below", "inside" or "not overlapping" beside it.
- **Tag layout checks `@cross-browser`** (`{ tag: "@cross-browser" }`) so they also run in
  Firefox. Grid, table and flex layout are where engines differ.
- **Assert state through semantics,** not CSS classes: role, `aria-*`, `data-*`, values, text.
- **Don't test trivial code,** like a ref holding a value or shapes TypeScript already enforces.
- **No sleeps.** Wait on something observable, or control time with `page.clock` / fake timers.
- **Say why it matters.** A short comment on the behavior being guarded, so whoever sees it fail
  can tell whether their change was supposed to affect it.

## When a test fails

- Decide whether the task meant to change that behavior. If it didn't, fix the code, not the test.
- If it did, update the test, and list every changed or deleted expectation in your report.
  Never change an expectation just to make a test pass without saying so.
- If a test keeps failing on intended edits, report it as a bad guardrail instead of quietly
  adjusting it each time.

# Code layout

- `src/assets` - Icons, images, etc
- `src/components/` - Main UI components
- `src/components/ui` - Basic "universal" UI components, not related to the game domain. Reach for an existing primitive before hand-rolling markup for a control; the index is `src/components/ui/README.md`.
- `src/components/game` - UI components that know about the game/build/etc, in other words connected to the domain
- `src/composables` - Vue composables
- `src/data` - Data-related code
- `src/data/catalog-lint` - Lint for the composed catalog, one file per part of the catalog. A new pass goes in its part's file and joins `validate` in `index.ts`
- `src/engine` - Build calculation engine, calculates the final stats, decides what bonuses are active, etc. Does not contain UI code or Vue.
- `src/lib` - General helper libraries
- `src/storage` - Deals with storage necessities
- `src/stores` - Data stores for shared state between components
- `tests/e2e` - UI tests using playwright
- `tests/unit` - Unit tests using Vitest

# Dev server port

Each worktree gets its own dev/Playwright port, derived from `ports.ts` (see there for details). To find the port for the current worktree - e.g. to open the dev server in a browser or curl it - run:

```sh
npm run port --silent
```

The `--silent` flag is required to suppress npm's own script-header output, leaving only the port number on stdout.
