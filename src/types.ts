// The domain model shared across data.ts / db.ts / catalog.ts / bonus.ts / conditions.ts /
// engine.ts / storage.ts / condition-draft.ts / bonus-draft.ts. Pulled into one place instead
// of re-declared per file because the same shapes (Item, Bonus, Grant, Build, Schema) cross
// every one of those module boundaries -- duplicating them per file would just be `any` with
// extra steps the next time one drifted from the others.
//
// `StatKey` was hoped to be inferable as a string-literal union straight off `data/schema.json`
// (`resolveJsonModule`), so a typo'd stat name would be a compile error. Verified that doesn't
// happen -- TS widens a JSON-imported string property to plain `string` on import, unlike an
// `as const` literal, so `StatKey` is just `string` with a documentation-only name.

import type rawSchema from "../data/schema.json";
import type { TreeStep } from "./lib/tree-rows";

export type StatDef = (typeof rawSchema)["stats"][number];
export type StatKey = string;
export type StatValues = Partial<Record<StatKey, number>>;

export interface RatingConversionRule {
  percent: StatKey;
  rating: StatKey;
  capPct: number;
  allowedOver: number;
  pctCap: number;
}

/** One rule of the engine's contribution stage: `target` gains `source / divisor`, where
 * `source` is read at its cap. */
export interface StatContribution {
  source: StatKey;
  target: StatKey;
  divisor: number;
}

/** What kind of contribution a `LedgerEntry` records. */
export type LedgerKind =
  | "item"
  | "dynamic"
  | "assignment"
  | "bonus"
  | "combinedRating"
  | "ratingConversion"
  | "contribution";

/** The `Stages` vector an entry first lands in. Additive entries up to a stage sum to it. */
export type LedgerStage =
  "sums" | "afterCombinedRating" | "afterRatingPct" | "totals";

/**
 * One contribution to one stat, recorded by engine.ts's `run()`.
 * Holds ids only; display text is the reader's job (stat-sources.ts).
 *
 * `combine` says how the entry reaches its stat. A multiplicative stat adds its row entries
 * per build row (`slotId`), then multiplies the rows as `(1 + a) * (1 + b) - 1`; a
 * contribution rule multiplies into the running total the same way.
 */
export interface LedgerEntry {
  stat: StatKey;
  value: number;
  kind: LedgerKind;
  stage: LedgerStage;
  combine: "additive" | "multiplicative";
  slotId?: string;
  itemId?: string;
  bonusId?: string;
  /** The stat a contribution rule or combined rating read from. */
  sourceStat?: StatKey;
}

export interface RoleDef {
  label: string;
  hpBonus: number;
  damageBonus: number;
}

export interface Schema {
  stats: StatDef[];
  statByKey: Record<StatKey, StatDef>;
  statKeys: StatKey[];
  multiplicativeStats: StatKey[];
  ratingStats: StatKey[];
  abilityStats: StatKey[];
  ratingConversion: RatingConversionRule[];
  statContributions: StatContribution[];
  /** Forte slot name to divisor. The engine turns Forte into `forte_p` contribution rules,
   * appended after `statContributions`. */
  forteSplit: Record<string, number>;
  roles: Record<string, RoleDef>;
}

export interface SlotSection {
  id: string;
  label: string;
  /** Whether the section starts expanded in the build editor. Absent counts as open. */
  defaultOpen?: boolean;
  /** The section's slots in render order. Ordering only: `Slot.section` owns membership, so
   * ids of non-members are ignored and unlisted members render last. Serialized as nesting,
   * not as this list. */
  slotIds: string[];
}

/** A build-wide value with no item of its own -- the engine-coupled build-context fields
 * (role, damageType, forte, duration, magnitude, toggles, ...). `path` is a dotted path into
 * `build.context` (`role`, `forte.primary`, `toggles.combat`), resolved by build-path.ts's
 * `getPath`/`setPath` against `build.context` (not `build` itself, so a path cannot address a
 * sibling of `context` like `choices` or `id`).
 *
 * Fields below `quick` are a loose union of what each `paramType` needs (`options` for `list`,
 * `min`/`max`/`step`/`presets` for `number`/`percent`) -- same "optional fields, no separate
 * type per variant" convention `DynamicStatConfig` already uses.
 *
 * A parameter never equips an item. It used to: a `list`/`boolean` param could name a
 * `linkedItem` that came and went with its value, which is how `class` behaved before it
 * became an ordinary `item_picker`. `Item.publishes` inverts that relationship -- an equipped
 * item asserts the value, instead of a value conjuring an item -- so anything that needs to
 * both carry stats and set a context value is an item picker now, and a parameter is only ever
 * the scalar itself. */
export interface BuildParameterSlot {
  id: string;
  label: string;
  /** The name this row reads as; everywhere else the slot reads `label`. */
  rowLabel?: string;
  section: string;
  type: "build_parameter";
  paramType: "list" | "number" | "percent" | "boolean";
  path: string;
  /** Shown in the always-visible QuickOptions strip instead of its section's slot list. */
  quick?: boolean;
  /** A shared input: a value several bonuses share, read through a `SharedInputRef` in each
   *  reader's `inputs`. The build editor shows it on the equipped readers' rows, and on a row
   *  of its own in the Shared inputs section while any reader is equipped. */
  sharedInput?: boolean;
  default?: string | number | boolean;
  options?: { value: string; label: string }[];
  /** `list` only: derive the option set from the item catalog instead of enumerating it
   * inline, so "add a value" becomes "add an item" and happens entirely in the item editor.
   * Same `filter` XOR `tags` selector `ItemPickerSlot` uses, resolved by db.ts's `build()`
   * against the *composed* catalog -- an overlay-added item carrying the tag becomes an
   * option with no slot edit at all.
   *
   * Mutually exclusive with `options` (catalog.ts's `validateSlots` enforces all three rules).
   * A derived option takes its `value` and `linkedItem` from the item id and its `label` from
   * the item name, so `options[].linkedItem` structurally cannot dangle the way a hand-written
   * one can -- the option *is* the item. Ordered by name: an option set is a vocabulary to
   * pick a known value out of, not a ranking, so `Db.forSlot`'s item-level-first order (which
   * answers "which of these is best") would be the wrong question here. */
  optionsFrom?: { filter?: string; tags?: string[] };
  /** `list` only: "" is a legal value, offered by the picker's own empty row and clear
   * button rather than as an authored option. Opt-in so a parameter stays required unless it
   * says otherwise; without it the slot needs a non-empty `default`. */
  allowEmpty?: boolean;
  min?: number;
  max?: number;
  step?: number;
  presets?: number[];
  /** A `number` with both bounds is a stepper unless this says `field`; anything else is a
   *  field. */
  control?: NumberControl;
  /** `number` only: how some values read, by value, e.g. `{ "6": "Boss" }` for an ordered
   *  scale. Presets, notes and ladders show the label; unlabeled values read as numbers. */
  valueLabels?: Record<string, string>;
  /** Marks this parameter as a stat scaler: its value multiplies stat payloads elsewhere
   * rather than only being read by `param` conditions. The slot's `path` is the scaler's
   * identity and its `label` the display name. */
  scaler?: {
    /** How the stored value becomes a multiplier.
     * `relative`: `1 + value` (120% bolster -> x2.20).
     * `absolute`: `value` as-is (40% encounter share -> x0.40). */
    mode: "relative" | "absolute";
    /** Items whose own stat vector this scales wholesale, OR-matched the same way an
     * `item_picker` selects candidates. Absent means nothing is scaled by category and the
     * scaler is only ever reached through an explicit reference. */
    applies?: { filter?: string[]; tags?: string[] };
  };
}

export interface ItemPickerSlot {
  id: string;
  label: string;
  /** The name this row reads as; everywhere else the slot reads `label`. */
  rowLabel?: string;
  section: string;
  type: "item_picker";
  /** Shown in the always-visible QuickOptions strip instead of its section's slot list, for a
   * pick that reads as an option rather than as gear (the location picker). Rendered bare-name
   * there whatever `hidePreview` says: the strip has no room for a stat preview. */
  quick?: boolean;
  /** Item id a fresh build starts on, and returns to when cleared -- for a slot whose empty
   * state is not a sensible build. Seeds `Build.choices`, so a read is an ordinary stored
   * choice needing no `?? slot.default` fallback. A default that is not one of this slot's own
   * candidates is an authoring error (`validateSlotDefaults`), not a silently empty slot. */
  default?: string;
  /** Drops the empty row from this slot's picker, so a pick can be changed but not
   * taken back. Needs a `default`, or a fresh build starts in the state it forbids. */
  disallowEmpty?: boolean;
  /** Exact-match category key into `Db.forFilter`/`byFilter`. Mutually exclusive with `tags` --
   * `catalog.ts`'s `validateSlots` requires exactly one of the two, since a slot resolves its
   * candidates one way or the other, never both. */
  filter?: string;
  /** Alternative to `filter`: selects every item carrying at least one of these tags, OR-matched
   * (`Db.itemsByTag`), instead of one exact-match category. Lets a single item serve several
   * slots at once -- e.g. a companion power tagged both `companion_power:offense` and
   * `companion_power:utility` is a candidate in both slots -- without a dedicated `filter` value
   * per combination. */
  tags?: string[];
  /** Strips the dropdown down to bare item names -- no item level, no conditional-bonus marker,
   * no stat/bonus preview lines. For slots whose candidates are identities rather than gear
   * (the class picker), where the preview is noise: what a class "grants" is the whole build,
   * not a stat line worth comparing rows by. Purely presentational -- candidate filtering
   * (`hideFromPicker`) is unaffected. */
  hidePreview?: boolean;
  /** Gives the row a checkbox that drops its pick from the calculation without clearing it.
   * The pick stays saved; `Build.disabledSlots` holds the off state. */
  toggleable?: boolean;
  /** A shared pick, like the location. Stored and equipped as any pick, read by plain
   *  `equipped` leaves. The build editor shows its control on the rows of the bonuses reading
   *  it (`Db.sharedReaders`), and its own row in the Shared inputs section while one of them
   *  is equipped or it holds a pick. */
  sharedInput?: boolean;
  /** Set only on a row expanded from an `ItemPickerListSlot`: the container's id, which is
   * what the row's remove button acts on. */
  list?: string;
  /** See `StableSlotRef`. Absent on every slot outside the stable. */
  stable?: StableSlotRef;
  /** The slot exists only while this holds, read against the build's stored picks. While it
   *  fails the slot is hidden and holds nothing: its pick, values, repetition counts and off
   *  state are cleared (slot-availability.ts). Cannot be combined with `default`. */
  availableWhen?: ConditionWhen;
  /** Another `item_picker` in the same section this slot belongs to, like a weapon's mod. The
   *  slot renders nested right after it, and is unavailable while the parent is unavailable or
   *  empty. One level deep: a parent cannot have a parent of its own. */
  parent?: string;
}

/** A row of independent numeric steppers sharing one label, one per item matching `filter` --
 * same resolution `ItemPickerSlot` uses, except every match becomes its own row instead of one
 * picked choice. Every point spent on a row's item is resolved by the engine exactly as if that
 * item had been picked in that many separate `item_picker` slots (bonus.ts's `collect()` bumps
 * `equipped`/tags/bonus occurrences/bonus candidates by the count instead of by one). No shared point
 * budget across the row: each item's `inlineRepetition.min`/`max` (on the item itself, see
 * `Item`) is its own bound, not a pool split between them. */
export interface PointAssignmentSlot {
  id: string;
  label: string;
  /** The name this row reads as; everywhere else the slot reads `label`. */
  rowLabel?: string;
  section: string;
  type: "point_assignment";
  filter: string;
}

/** The three slot types that render a real row (label, cursor anchor, hover/diff wiring) --
 * `BuildSlot.vue`'s own prop type, since a `SeparatorSlot` is routed around it entirely and
 * never reaches its shared row chrome. */
export type RowSlot = ItemPickerSlot | BuildParameterSlot | PointAssignmentSlot;

/** A purely visual divider between slots in a section's list -- no choice, no cursor stop, no
 * label rendering. Exists only so `data/slots.json` can group related slots (offense vs. defense
 * enchantments, boots vs. neck gear) without a dedicated section per group. `label` is optional
 * and unused by `SeparatorRow.vue` itself -- it only exists so the handful of call sites that
 * look up any `Slot` by id (`slotById.get(id)?.label`) keep compiling without special-casing a
 * type they'll never actually see a separator's id come through. */
export interface SeparatorSlot {
  id: string;
  section: string;
  type: "separator";
  label?: string;
}

/** A purely informational line of muted text in a section's list -- no choice, no cursor stop.
 * Unlike `SeparatorSlot` it does render its own content (`text`), sized/padded like a real row
 * so it reads as an inline note rather than a divider. `label` is optional and unused, kept for
 * the same reason as `SeparatorSlot`'s -- see that type's doc comment. */
export interface TextSlot {
  id: string;
  section: string;
  type: "text";
  text: string;
  label?: string;
}

/**
 * A variable-length run of item pickers over one selector. item-picker-list.ts expands it into
 * that many ordinary `ItemPickerSlot`s, so everything downstream sees plain picks.
 *
 * Row ids are positional (`misc.misc#3`, 1-based to match the label), which is what lets a
 * `SectionPreset` address rows through the same `choices`/`values`/`assignments` fields every
 * other slot uses; removing a row therefore re-keys the ones below it.
 *
 * The container holds no value -- `Build.listRows` has its row count -- and renders only the
 * row that adds another.
 */
export interface ItemPickerListSlot {
  id: string;
  label: string;
  /** The name this row reads as; its expanded rows number it like `label`. */
  rowLabel?: string;
  section: string;
  type: "item_picker_list";
  /** Rows an empty build starts with. Usually 0. */
  defaultRows?: number;
  /** The exclusive `filter` XOR `tags` selector `ItemPickerSlot` carries, handed to every row. */
  filter?: string;
  tags?: string[];
  /** Handed to every row, each with its own off state. See `ItemPickerSlot.toggleable`. */
  toggleable?: boolean;
  /** Gates the container and every row; a failing one also drops the row count. See
   *  `ItemPickerSlot.availableWhen`. */
  availableWhen?: ConditionWhen;
}

export type Slot =
  | ItemPickerSlot
  | ItemPickerListSlot
  | BuildParameterSlot
  | PointAssignmentSlot
  | SeparatorSlot
  | TextSlot;

/** The slot types that render a row, and so may carry a `rowLabel`. */
export const ROW_LABEL_TYPES: readonly Slot["type"][] = [
  "build_parameter",
  "item_picker",
  "item_picker_list",
  "point_assignment",
];

/** A slot variant as authored in `data/slots.json` or a layer: `label` may be left out, and
 *  `Db` then fills it from the slot's category label, else its id. */
export type Authored<S extends Slot> = Omit<S, "label"> & { label?: string };

/** Any authored slot. Everything that writes a slot back out keeps this shape, so a filled
 *  label never lands in the data. */
export type AuthoredSlot = Slot extends infer S
  ? S extends Slot
    ? Authored<S>
    : never
  : never;

/** A named set of defaults for one section, authored alongside it in `data/slots.json` (see
 * `deriveSlots` in data.ts, which injects `section` the same way it does for a `Slot`). Applying
 * one (buildEditor.ts's `applyPreset`) is a merge, not a replace: only the slots/items a field
 * mentions are written, everything else in the section is left as-is. Each field mirrors the
 * `Build` field it writes into, keyed by slot id rather than by path/nothing so a preset is
 * self-contained without needing a slot lookup to author. */
export interface SectionPreset {
  id: string;
  label: string;
  section: string;
  /** `build_parameter` slots -- same value shape as their own `default`. */
  params?: Record<string, string | number | boolean>;
  /** `item_picker` slots -- slot id to item id. */
  choices?: Record<string, string>;
  /** An `item_picker` slot's own settings, paired with `choices` the same way `Build.values`
   * pairs with `Build.choices`. */
  values?: Record<string, SlotValues>;
  /** Bonus-declared settings, by bonus id, merged per bonus like `Build.bonusValues`. Not
   * scoped by the section's slot ids, and `clears` leaves it alone. */
  bonusValues?: Record<string, BonusValues>;
  /** `point_assignment` slots -- slot id to `{ itemId: count }`, merged into the existing row
   * rather than replacing it, one count at a time like the build editor's steppers. */
  assignments?: Record<string, Record<string, number>>;
  /** Slot ids the preset resets to their built-in default instead of setting -- the one field
   * that *removes* rather than writes, so a preset can say "this section has no ring" rather
   * than only ever adding to whatever was already there. Same per-slot-type handling
   * `clearSection` uses: an `item_picker` loses its choice and values, a `build_parameter`
   * goes back to its `default`, a `point_assignment` row back to every item's
   * `inlineRepetition.default`. Applied before the writing fields, so naming a slot in both
   * (as `Create new from current` never does, but a hand-authored preset may) still ends with
   * the written value. */
  clears?: string[];
}

/** Per-category item metadata from the `filters` section of `data/vocabulary.json`. Optional:
 * an undeclared category gets the defaults. */
export interface FilterDef {
  id: string;
  /** How the category reads to a person. Without one the id is shown. */
  label?: string;
  /** Copies of one member a build may hold, unless the item sets its own `maxCopies`. 0 means
   * uncapped. */
  defaultMaxCopies?: number;
  /** The item fields the category is authored with. A field no filter names is offered
   * everywhere; once named, only to the filters that name it. */
  fields?: string[];
}

/** What `data/vocabulary.json` says about one item tag. A tag nothing declares gets the
 * defaults, so a declaration is optional metadata. */
export interface TagDef {
  id: string;
  /** A noun phrase naming the items that carry the tag (`Cobalt enchantment`), read in
   * conditions and pickers. Without one the raw tag is shown. */
  label?: string;
  /** A chip on the card of every item carrying the tag. */
  badge?: TagBadge;
}

/** Badge colors, named by hue so the palette does not grow per kind of tag. Each is a
 * `--badge-<tone>` token in base.css. */
export const BADGE_TONES = [
  "red",
  "orange",
  "yellow",
  "green",
  "teal",
  "blue",
  "purple",
  "magenta",
  "gray",
] as const;
export type BadgeTone = (typeof BADGE_TONES)[number];

export interface TagBadge {
  /** Short card text. Without one the badge reads the tag's label, then the raw tag. */
  label?: string;
  /** A `string` because the shipped JSON widens to one; `BADGE_TONES` is the vocabulary,
   * enforced by catalog.ts. */
  tone: string;
}

/** The `defaultMaxCopies` half of a `FilterDef`, as `Db.filterDefaults` keys it. */
export interface FilterDefaults {
  defaultMaxCopies?: number;
}

/** `Db`'s view of `FilterDef.defaultMaxCopies` by filter, derived from the filter list. */
export type FilterDefaultsMap = Record<string, FilterDefaults>;

/** `Db`'s view of `FilterDef.fields` by filter, derived from the filter list. */
export type FilterFieldsMap = Record<string, string[]>;

// --- the stable (mounts and insignia) --------------------------------------------------------

export const INSIGNIA_SHAPES = [
  "barbed",
  "crescent",
  "enlightened",
  "illuminated",
  "regal",
] as const;

/** Documentation-only, as `StatKey` is: read off `data/db-items.json`, which TS widens to
 * `string`. `INSIGNIA_SHAPES` is the vocabulary, enforced by catalog.ts. */
export type InsigniaShape = string;

/** One insignia slot on a mount. `preferred` applies only to a universal slot; a fixed slot
 * grants no preferred bonus however well the shape matches. */
export interface InsigniaSlotSpec {
  shape?: InsigniaShape;
  universal?: boolean;
  preferred?: InsigniaShape;
}

export type StableRole = "mount" | "insignia" | "bonus";

/** A slot's place in the stable, declared in `data/slots.json` so the resolver finds these rows
 * by role rather than by slot id. `index` orders the insignia within a group and is what a
 * mount's `insigniaSlots` line up against; it means nothing on a mount or bonus row. */
export interface StableSlotRef {
  group: number;
  role: StableRole;
  index?: number;
}

export interface SlotsData {
  sections: SlotSection[];
  slots: AuthoredSlot[];
  /** Optional: several unit-test fixtures build a minimal `SlotsData` with no presets of
   * their own, and `db.ts`'s `build()` already defaults a missing one to `[]`. */
  presets?: SectionPreset[];
}

// --- items / bonuses -----------------------------------------------------------------------

/** In-game item rarities, lowest first. The order is the rank. */
export const ITEM_QUALITIES = [
  "common",
  "uncommon",
  "rare",
  "epic",
  "legendary",
  "mythic",
  "celestial",
] as const;
export type ItemQuality = (typeof ITEM_QUALITIES)[number];

/** Every non-stat field an item may carry -- see catalog.ts's `ITEM_FIELDS`, which lints
 * against this same list. Stat keys ride alongside as top-level properties (`item.acc`, not
 * `item.stats.acc`); a same-named index signature can't be typed `number` without conflicting
 * with `name`/`tags`/etc (TS2411), so it's `unknown` here -- read a stat with `item[key] as
 * number` (or `Number(item[key]) || 0`), same coercion the code already did untyped. */
export interface Item {
  /** Generator-assigned slug, frozen at first assignment (catalog.ts's `nextId`) and never
   * regenerated from `name` afterwards -- see catalog.ts's own note on why. This, not `name`,
   * is what a build/overlay/condition addresses; `name` is display-only and may repeat. */
  id: string;
  /** Display only, may repeat -- see `id` above. Still required (the editor won't save an
   * item with no name), just no longer the identity. */
  name: string;
  filter?: string;
  /** In-game rarity of the tier this entry models, for display only. Absent means the item
   * has no rarity at all (boons, feats), not Common. A `string` because the shipped JSON
   * widens to one; `ITEM_QUALITIES` is the vocabulary, enforced by catalog.ts. */
  quality?: string;
  tags?: string[];
  maxCopies?: number;
  allowedClass?: string[];
  /** Zero or more player-typed magnitudes this item carries -- e.g. a weapon enchant whose
   *  rank the player picks. Each entry's stored value lives in `Build.values[slotId].stat`,
   *  keyed by `stat`, so two entries on one item must target different stats. */
  dynamicStats?: DynamicStatConfig[];
  /** Declares that this item repeats "inline" N times wherever it's chosen: a
   * `point_assignment` row (one repetition per point spent) or an `item_picker` pick (the row
   * grows a stepper). Named apart from either slot type deliberately -- it is the item's own
   * property, so both consumers read the same declaration. */
  inlineRepetition?: InlineRepetitionConfig;
  /** The bonuses this item carries, by id. Each is one occurrence per repetition of the item. */
  bonuses?: string[];
  /** Short blurb shown alongside the item's stat summary in the build editor, for an
   * effect that reads better as text than as a stat (e.g. a proc) -- see
   * `BuildEditor.vue`'s `statSummary`. */
  shortDescription?: string;
  /** Longer flavor/explanation shown on the item's hover card, below its stats -- see
   * `ItemCard.vue`. */
  longDescription?: string;
  /** Drops this item from every list offering a *new* pick: an item_picker dropdown, an
   * `optionsFrom` option set, a point_assignment row at count 0. A build already using it keeps
   * calculating it unchanged. The item-level counterpart to `GrantProblem.hideFromPicker`.
   *
   * Never hides what the build already holds (db.ts's `stillOffered`), or clearing a pick would
   * be a one-way door. */
  hideFromPicker?: boolean;
  /** The item that supersedes this one. Lookups never forward (db.ts's `endOfChain`): stored
   * ids only move through a migration.
   *
   * By default an offer: a build holding this id keeps reading and calculating as *this* item
   * until the player accepts the swap. An `autoReplace` hop is applied without asking wherever
   * a build meets its catalog, for a rename or other stat-neutral swap; the old id stays as a
   * hidden stub carrying nothing else, since old builds keep arriving.
   *
   * A bare id is the plain case; an `ItemReplacement` adds `values` to seed the replacement's
   * dynamic stats, which is what makes the swap change ids without changing stats. Read
   * through item-replacement.ts, same convention `Item.bonuses` uses.
   *
   * Independent of `hideFromPicker`; setting both is the ordinary retirement.
   * `validateReplacements` reports cycles, dangling ids and stubs carrying content. */
  replacedBy?: string | ItemReplacement;
  /** In-game internal item identifiers (`Hitem` in a demo record) that this catalog entry
   * stands for. The relation is many-to-many. Several game items routinely collapse onto one
   * entry -- different ranks of the same enchantment, or a mount's four rarity tiers. One game
   * item also spreads across several entries when its stats depend on where it is slotted: a
   * Celestial Garnet is one `Hitem` in game but an offense, a defense and a utility entry
   * here, all three carrying it. Entries sharing a game id must differ by `filter` so the
   * importer can tell them apart. Consumed only by the game importer; the engine ignores it. */
  gameIds?: string[];
  /** A mount's insignia slots, in game order. Three or four; carrying this is what makes an
   * item a mount to the stable resolver. */
  insigniaSlots?: InsigniaSlotSpec[];
  /** An insignia's shape, carried by both halves of a preferred pair. */
  insigniaShape?: InsigniaShape;
  /** The stronger `(Pref)` twin of this insignia. Only the ordinary half declares it, so the
   * pairing has one direction and db.ts can build the reverse lookup. */
  preferredVariant?: string;
  /** The three or four shapes producing an insignia bonus, matched as a multiset. A 3-shape
   * recipe matches a mount's first three slots only. */
  insigniaRecipe?: InsigniaShape[];
  /** `build_parameter` slot id to the value it should take on whenever this item gets picked
   * through an `item_picker` slot -- e.g. a Paragon item defaulting Role and Forte to its
   * canonical spec. Same shape as `SectionPreset.params`. Applied once at pick time
   * (`lib/apply-choice.ts`); the fields stay ordinary editable params afterward, so a
   * player can still override them for a "what-if" build.
   *
   * Values are optional because entries declare different key sets: the shipped JSON's
   * inferred type gives an absent key `?: undefined` on entries whose siblings do declare
   * it, which a bare index signature rejects. No entry ever holds an explicit undefined. */
  defaultParams?: Record<string, string | number | boolean | undefined>;
  /** Context path to the value this item asserts *while it is equipped* -- e.g. a class item
   * publishing `{ "class": "bard" }`. Continuous and derived: never stored on the build, never
   * user-editable, and gone the moment the item is unequipped. bonus.ts's `collect()` folds it
   * into `ctx.params` and the derived context after the equipped set is known, so the result
   * does not depend on slot order.
   *
   * The counterpart to `defaultParams`, and deliberately not a replacement for it -- they
   * answer different questions. `defaultParams` seeds a *suggestion* at pick time that the
   * player may then override; `publishes` states a fact that the player cannot edit at all.
   *
   * Keyed by path (`class`), not by slot id -- unlike `defaultParams` -- because a published
   * value has no slot: it is what lets a selector-only build_parameter become an ordinary
   * `item_picker`. Two equipped items publishing *different* values for one path is a build
   * error (engine.ts's `publishConflicts`), not a race; the same value twice is fine, which is
   * what makes equipping two copies of one item harmless. */
  publishes?: Record<string, string | number | boolean>;
  [key: string]: unknown;
}

/**
 * A replacement that carries values forward, not just identity.
 *
 * `values` seeds the replacement's `dynamicStats` at migration (`migrateItemIds`). It exists
 * for the shape this mechanism is for: several fixed-value items collapsing onto one with a
 * player-typed magnitude, where migrating on identity alone would move every old build onto
 * the new `default` and silently change its numbers.
 */
export interface ItemReplacement {
  item: string;
  /** The replacement item's dynamic stats, seeded under its slot. */
  values?: StatValues;
  /** Bonus settings to seed, by bonus id, in `SectionPreset.bonusValues`'s shape. */
  bonusValues?: Record<string, BonusValues>;
  /** Applied without the player's consent. The author asserts the swap is stat-neutral, with
   *  the seeds above when it needs them; nothing checks it. */
  autoReplace?: boolean;
}

/** Which `replacedBy` hops a chain walk follows: all of them for an accepted offer, or only
 *  the leading `autoReplace` ones. */
export type ReplacementHops = "all" | "auto";

/** Bounds shared by every typed per-build value. */
export interface BoundedValueConfig {
  min: number;
  max: number;
  default: number;
  label?: string;
}

/** Bounds for one item's repetition count. Its presence is what gates the input, the role a
 * `DynamicStatConfig` entry plays for its own: on a `PointAssignmentSlot` matching this item's
 * `filter` it also decides whether the item is offered there at all (`Db.forSlot`), and on an
 * `ItemPickerSlot` it adds a stepper beside the picker.
 *
 * `priority` orders a point_assignment slot's rows (lower first, then by name). It means
 * nothing to an `item_picker`, which shows one item at a time. */
export interface InlineRepetitionConfig extends BoundedValueConfig {
  priority?: number;
  /** Overrides this item's repetition stepper caption -- its own `name` on a point-assignment
   *  row, the default "Copies" on an `item_picker` row. Item lists and hover cards still show
   *  the real name. */
  label?: string;
}

/** One player-typed magnitude an item or a grant/variant declares -- `Item.dynamicStats`,
 *  `Grant.dynamicStats`, `GrantVariant.dynamicStats`. A `default` is what makes an unset value
 *  read as something other than 0. */
export interface DynamicStatConfig extends BoundedValueConfig {
  stat: StatKey;
  /** Overrides the stat's own label for this one input, same convention
   *  `InlineRepetitionConfig.label` already uses. */
  label?: string;
}

export interface RangeSpec {
  atLeast?: number;
  below?: number;
  exactly?: number;
}

/** A bare number is shorthand for `{ atLeast: n }` -- see conditions.ts's `inRange`. */
export type RangeLike = number | RangeSpec;

/** The count leaf a `bonusOccurrences` condition and a grant tier share. No bound means "at
 *  least one"; no `bonus` means the bonus being evaluated. */
export type BonusOccurrenceSpec = RangeSpec & { bonus?: string };

/** Reads any `build_parameter` by its (context-relative) path -- the escape hatch for a
 * parameter with no dedicated leaf. `key` is a path, e.g. `bolster` or `toggles.combat`, not a
 * slot id. The three comparison forms are mutually exclusive, chosen by the addressed
 * parameter's `paramType`: `atLeast`/`below`/`exactly` for `number`/`percent` (half-open range,
 * same as `duration`'s, or a single exact match), `is` for `boolean`, `equals` for `list` (a
 * scalar or array -- an array means "is one of", same as `role`/`class`/`damageType`). */
export interface ParamCondition {
  key: string;
  atLeast?: number;
  below?: number;
  exactly?: number;
  is?: boolean;
  equals?: string | string[];
}

/** Reads one of the evaluated bonus's own `inputs`, `key` naming it. Same comparison forms as
 * `ParamCondition`: `is` for a boolean input, `atLeast`/`below`/`exactly` for a number or
 * percent one. */
export type InputCondition = Omit<ParamCondition, "equals">;

/** A formula (engine/formula.ts) plus the text shown for it. Every formula site takes this
 * shape: `Grant.scale`, `Grant.tierBy`, `Bonus.formulas` and the `formula` condition leaf. */
export interface FormulaRef {
  formula: string;
  /** Overrides the label derived from the formula. */
  label?: string;
}

/** The build value a scale's step ladder varies, and the values it shows: `min` to `max` in
 *  `step`s. `over` is one read: a `$input` of the bonus, a variable like `duration`, or
 *  `param("path")`. */
export interface ScaleSteps {
  over: string;
  min: number;
  max: number;
  step: number;
}

/** A grant's `scale`. With `steps`, the hover card lays the payload out at each value. */
export interface ScaleRef extends FormulaRef {
  steps?: ScaleSteps;
}

/** The `formula` leaf: a formula's result checked against a range. */
export type FormulaCondition = FormulaRef & RangeSpec;

/** How a number value is edited: -/+ buttons around the field, or the field alone. */
export type NumberControl = "stepper" | "field";

/** A `when` predicate (conditions.ts). Keys present are ANDed; an absent key is unconstrained.
 * Loose on leaf value types (`string | string[]`) because conditions.ts's `asArray` accepts
 * either uniformly. */
export interface ConditionWhen {
  /** A toggle's name, or several matched as "one of" -- the same join every list-taking leaf
   *  uses. Requiring more than one at once is spelled with `all`. */
  toggle?: string | string[];
  role?: string | string[];
  class?: string | string[];
  damageType?: string | string[];
  duration?: RangeLike;
  enemies?: RangeLike;
  /** How many occurrences of a bonus are attached across every equipped item, one per
   *  carrying item's repetition. An omitted `bonus` is the bonus this condition sits in
   *  (`EvalContext.self`); only a bonus gating on a different one names it. "At least one of
   *  itself" as a grant's whole condition is no gate at all (a 0-count attachment already
   *  forces every grant inactive), so the exporter drops it. */
  bonusOccurrences?: BonusOccurrenceSpec;
  equipped?: RangeSpec & { tag?: string; item?: string };
  param?: ParamCondition;
  input?: InputCondition;
  formula?: FormulaCondition;
  all?: ConditionWhen[];
  any?: ConditionWhen[];
  not?: ConditionWhen;
}

export interface GrantVariant {
  when?: ConditionWhen;
  stats: StatValues;
  /** Same role as `Grant.dynamicStats`, scoped to this one variant's payload -- a different
   *  variant of the same grant may declare its own, unrelated set. */
  dynamicStats?: DynamicStatConfig[];
}

/** One rung of a tier ladder over the grant's `tierBy` measure. */
export interface GrantTier {
  /** Lowest `tierBy` value this tier applies at. The highest threshold reached wins. */
  atLeast: number;
  stats: StatValues;
}

/** A grant that reports a build problem instead of granting stats -- surfaced the same way as
 * engine.ts's own hardcoded checks (inline on the slot, summarized in the sidebar), just
 * authored as data via the bonus system instead of TypeScript. */
export interface GrantProblem {
  severity: "error" | "warning";
  message: string;
  /** Shown instead of the triggering slot's name as the sidebar summary's lead-in -- for a
   * problem about a build-wide concept (e.g. boon progression) rather than the slot it happens
   * to be attributed to, the slot name is misleading as a label. Falls back to the slot's own
   * label when absent. */
  label?: string;
  /** When true, an item that would make this problem active is left out of that slot's item
   * picker dropdown entirely, not just flagged once picked -- e.g. a variant that's incompatible
   * with a class or another equipped item. Consumers may still choose not to apply this (an
   * "ignore picker filters" toggle for what-if builds), so it's a request, not a guarantee. */
  hideFromPicker?: boolean;
}

/** Grants are not addressable by the engine -- only the owning `Bonus.id` is (stacking,
 * exclusion, everything else keys off that). `name` is display-only, for a bonus whose
 * several grants need distinguishing in the hover card (ItemCard.vue); leave it unset and
 * the card falls back to a label derived from the grant's own `when`.
 * `stats`/`tiers`/`variants`/`problem` are mutually exclusive payloads chosen at authoring
 * time (see bonus-draft.ts's `payload`); only one is ever set on a given grant. */
export interface Grant {
  name?: string;
  when?: ConditionWhen;
  stats?: StatValues;
  /** Player-typed magnitudes added into `stats` when this grant is active, stored once per
   *  build in `Build.bonusValues[bonusId].stat`. Applies only to the flat `stats` payload; a
   *  grant using `variants`/`tiers`/`problem` declares its own per-branch dynamic stats where
   *  relevant (`GrantVariant.dynamicStats`). */
  dynamicStats?: DynamicStatConfig[];
  variants?: GrantVariant[];
  /** The measure `tiers` are keyed by. Defaults to `occurrences()`, the bonus's own count. */
  tierBy?: FormulaRef;
  tiers?: GrantTier[];
  problem?: GrantProblem;
  /** Multiplies whichever payload wins. Above 0 the grant applies scaled, at exactly 0 it is
   *  inactive, and a negative or non-finite result is an error. `stats` keeps the real game
   *  value, e.g. `scaler("scalers.encounterDamage")` for the share of damage it applies to. */
  scale?: ScaleRef;
  /** Same as `Item.shortDescription`/`longDescription`, shown whenever this grant is
   * active -- next to its slot's stat summary and on that slot's hover card
   * respectively, alongside the item's own text. */
  shortDescription?: string;
  longDescription?: string;
}

/** A named value a bonus declares for the player to set, read by its grants' `input` leaf. */
export interface InputDef {
  type: "boolean" | "number" | "percent";
  /** Required for `number` and `percent`; a `boolean` ignores them. */
  min?: number;
  max?: number;
  step?: number;
  presets?: number[];
  /** A `number` with both bounds is a stepper unless this says `field`; anything else is a
   *  field. */
  control?: NumberControl;
  /** Set from a shared input slot's own `valueLabels`. A bonus's own input takes none. */
  valueLabels?: Record<string, string>;
  default: number | boolean;
  label?: string;
}

/** A bonus input defined by a `sharedInput` slot, named by its id. The value is stored at the
 *  slot's path, so every bonus referencing the slot reads the same one. */
export interface SharedInputRef {
  shared: string;
}

/** A bonus input as declared: its own definition, or a reference to a shared input. */
export type InputDecl = InputDef | SharedInputRef;

export interface Bonus {
  id: string;
  name?: string;
  /** Values the player sets, by name. One value per bonus per build: every copy and carrier
   *  of the bonus reads the same one, as duplicate procs trigger together. A reference reads
   *  the value of the shared input it names. */
  inputs?: Record<string, InputDecl>;
  /** Formulas any formula site of this bonus reads as `$name`. */
  formulas?: Record<string, FormulaRef>;
  grants?: Grant[];
  excludes?: string[];
  stacking?: "perSource" | string;
  maxStacks?: number;
}

/** One item's contribution of one bonus -- db.ts's `bonusesFor`. */
export interface BonusCandidate {
  bonus: Bonus;
  bonusId: string;
  source: string;
}

// --- the db (db.ts's `build` return shape) --------------------------------------------------

export interface Db {
  items: Item[];
  schema: Schema;
  /** The slot list as everything downstream should read it: a `list` param's `optionsFrom` has
   * already been resolved into a concrete `options` array (db.ts's `build`), so no consumer
   * needs to know whether an option set was authored inline or derived. */
  slots: Slot[];
  /** The same list *before* that resolution. Anything that writes a slot back out reads this
   * instead: the editor's form (which must not turn derived options into inline ones on save),
   * `validateSlots` (whose `options` XOR `optionsFrom` rule only means anything pre-resolution)
   * and `referencedOverlay` (which would otherwise see every derived slot as differing from
   * base and embed a frozen copy of it into every download). */
  authoredSlots: AuthoredSlot[];
  sections: SlotSection[];
  presets: SectionPreset[];
  slotById: Map<string, Slot>;
  /** Every `sharedInput` slot, by id: what a `SharedInputRef` resolves against. */
  sharedInputs: ReadonlyMap<string, BuildParameterSlot>;
  /** The ids of the bonuses reading each shared `item_picker`, by its slot id: those testing
   *  one of its candidates, or a tag one carries, through `equipped`. */
  sharedReaders: ReadonlyMap<string, readonly string[]>;
  bonuses: Bonus[];
  bonusById: Map<string, Bonus>;
  bonusMembers: Map<string, string[]>;
  itemsByTag: Map<string, string[]>;
  /** Game `Hitem` -> every catalog item id claiming it, in catalog order. Built from base
   *  catalog + active overlay, so a layer can add mappings the shipped catalog does not
   *  have. Usually one claimant, but one in-game item is modelled as several entries whenever
   *  its stats depend on where it is slotted -- an enchantment grants power in an offense slot,
   *  defense in a defense slot and forte in the utility slot, so all three entries claim the
   *  one `Hitem` the game records. Claimants must therefore differ by `filter`, which is what
   *  lets the importer tell them apart by the slot that accepts them (see demo-slots.ts);
   *  catalog.ts's validate rejects two claimants sharing a filter as genuinely ambiguous. */
  itemByGameId: Map<string, string[]>;
  duplicates: string[];
  /** The filter list the db was built from, as `makeDb` handed it over. */
  filters: FilterDef[];
  /** Declared tag metadata, sorted by id. */
  tags: TagDef[];
  /** Each category's label by id, trimmed, for the categories with a non-blank one. */
  filterLabels: ReadonlyMap<string, string>;
  /** Each tag's label by id, trimmed, for the tags with a non-blank one. */
  tagLabels: ReadonlyMap<string, string>;
  /** `defaultMaxCopies` by filter, derived from `filters`. */
  filterDefaults: FilterDefaultsMap;
  /** `fields` by filter, derived from `filters`. */
  filterFields: FilterFieldsMap;
  /** Look up an item by the id given. Never forwards through `Item.replacedBy`. */
  get(id: string | null | undefined): Item | null;
  /** The item `id` would migrate to along `hops` (default all), or null. Drives the offer and
   *  the automatic pass; never resolves a build. */
  replacementFor(
    id: string | null | undefined,
    hops?: ReplacementHops,
  ): Item | null;
  /** Values `id` carries forward when migrated, merged along the chain, later hops winning.
   * Consumed by `migrateItemIds`, the only place a seed lands. */
  replacementSeeds(
    id: string | null | undefined,
    hops?: ReplacementHops,
  ): StatValues;
  /** Bonus settings `id` carries forward, merged the same way as `replacementSeeds`. */
  replacementBonusSeeds(
    id: string | null | undefined,
    hops?: ReplacementHops,
  ): Record<string, BonusValues>;
  forFilter(filter: string): Item[];
  forSlot(slotId: string): Item[];
  /** `slotById.get`, extended to the row ids an `item_picker_list` expands into -- those exist
   * per build, so they are never in the map, but their id alone names the row. */
  slotFor(slotId: string): Slot | undefined;
  maxCopies(item: Item | null | undefined): number;
  bonusesFor(item: Item): BonusCandidate[];
}

// --- catalog overlay (catalog.ts) ----------------------------------------------------------

export interface CatalogOverlay {
  items: Record<string, Item | null>;
  bonuses: Record<string, Bonus | null>;
  sectionPresets: Record<string, SectionPreset | null>;
  /** Any `Slot` variant. `section` sets membership; order within it is the section's
   * `slotIds`, and a slot it does not list renders after the section's base slots. */
  slots: Record<string, AuthoredSlot | null>;
  /** Whole `SlotSection` entries, `slotIds` included, so a reorder is an ordinary edit. */
  sections: Record<string, SlotSection | null>;
  /** Per-filter metadata. A tombstone reverts the category to the defaults. */
  filters: Record<string, FilterDef | null>;
  /** Per-tag metadata. A tombstone reverts the tag to the defaults. */
  tags: Record<string, TagDef | null>;
  /** Full section order. Unlisted ids follow in base order; a later layer's list replaces
   * an earlier one. */
  sectionOrder?: string[];
}

export type CatalogGroup =
  | "items"
  | "bonuses"
  | "sectionPresets"
  | "slots"
  | "sections"
  | "filters"
  | "tags";

export interface LintFinding {
  level: "error" | "warn";
  message: string;
  name?: string;
  kind:
    "item" | "bonus" | "sectionPreset" | "slot" | "section" | "filter" | "tag";
}

// --- builds (storage.ts) ---------------------------------------------------------------------

export interface ForteSplit {
  primary?: StatKey;
  secondaryA?: StatKey;
  secondaryB?: StatKey;
}

export interface BuildContext {
  class: string;
  role: string;
  damageType: string;
  duration: number;
  enemies: number;
  magnitude: number;
  m32Forte: boolean;
  forte: ForteSplit;
  toggles: Record<string, boolean>;
  /** Collection-wide bolster, as decimal fractions (1.25 === 125%): what the bolster slots'
   * `scaler` blocks multiply the matching items' stat lines by. Character-wide values from the
   * stable and companion collection, not properties of the equipped mount/companion, which is
   * why they are context and not item fields. */
  mountBolster: number;
  companionBolster: number;
}

export interface BuildCompare {
  id: string;
  highlight: boolean;
  onlyDiff: boolean;
  /** Stat panel: stack the compare build's own number under each stat that differs from
   *  this one. Independent of `highlight`/`onlyDiff` above, which drive the editor's rows. */
  statLines: boolean;
}

/** One slot's item-declared settings, by kind then key. */
export interface SlotValues {
  /** Item dynamic stats, by stat key. */
  stat?: Record<StatKey, number>;
}

/** A bonus input's value: a boolean or a number. */
export type InputValue = number | boolean;

/** One bonus's settings, by kind then key. */
export interface BonusValues {
  /** Grant/variant dynamic stats, by stat key. */
  stat?: Record<StatKey, number>;
  /** Bonus inputs, by input name. */
  input?: Record<string, InputValue>;
}

/** Where one typed per-build value is stored. */
export type InputAddress =
  | { store: "values"; slotId: string; kind: keyof SlotValues; key: string }
  | {
      store: "bonusValues";
      bonusId: string;
      kind: keyof BonusValues;
      key: string;
    }
  | { store: "assignments"; slotId: string; itemId: string }
  | { store: "context"; path: string };

/** A typed per-build value's declaration, normalized from whichever config declares it. */
export interface InputSpec {
  type: "boolean" | "number" | "percent";
  min: number;
  max: number;
  step?: number;
  presets?: number[];
  /** As declared; `numberControl` resolves the default. */
  control?: NumberControl;
  default: number;
  label: string;
  /** Formats a value in the units the control shows, for notes and error messages. */
  format: (value: number) => string;
}

export interface Build {
  id: string;
  name: string;
  choices: Record<string, string>;
  /** Settings declared by the item in each slot, by slot id. A slot stores what is placed in
   * it, so two copies of one item keep separate settings. Bonus-declared settings live in
   * `bonusValues`. Only explicit overrides are stored; an absent key reads as its config's
   * `default`. */
  values: Record<string, SlotValues>;
  /** Settings declared by a bonus, by bonus id. A bonus resolves once per build, so its
   * settings are stored once, whichever slots carry it; item-declared ones live in `values`.
   * Kept when a slot is cleared or moved, so they return with the bonus. */
  bonusValues: Record<string, BonusValues>;
  /** Every inline-repetition count, by slot id then item id -- a `point_assignment` slot's
   * rows and an `item_picker` whose pick declares an `inlineRepetition`. One field for both,
   * since the stored fact is the same: "item X repeats N times at slot Y". A point_assignment
   * slot's rows are seeded up front (`defaultBuild`); an item_picker's cannot be (the pick
   * changes), so that one falls back to the config's own `default` on read. */
  assignments: Record<string, Record<string, number>>;
  /** Each `item_picker_list`'s row count, by container slot id. Stored rather than derived
   * from `choices` so a row left empty is still a row. Absent reads as `defaultRows`. */
  listRows: Record<string, number>;
  /** Every `toggleable` slot switched off, by slot id. Only the off state is stored, so an
   * absent entry (and every older build) reads as on. The pick itself stays in `choices`. */
  disabledSlots: Record<string, boolean>;
  context: BuildContext;
  compare: BuildCompare;
  /** Transport only: a download embeds the catalog entries the build depends on
   * (`catalog.referencedOverlay`) so it resolves identically elsewhere, and the import unpacks
   * that into a layer (`stores/buildCatalog.ts`). A stored build is not expected to carry one;
   * anything hydrated with it still set is migrated at boot. */
  catalog?: CatalogOverlay;
  downloaded?: { snapshot: BuildSnapshot; at: number };
}

export type BuildSnapshot = Omit<Build, "downloaded">;

export interface Layer {
  id: string;
  name: string;
  /** Travels with the layer in a download. */
  enabled: boolean;
  overlay: CatalogOverlay;
  /** Full content as last downloaded or imported - decision 15. */
  downloaded?: { snapshot: LayerSnapshot; at: number };
}

export type LayerSnapshot = Omit<Layer, "downloaded">;

/** A named group of builds in the sidebar, nesting up to `MAX_FOLDER_DEPTH` deep. The
 * folder's own position comes from its parent's `items` (or `AppMeta.buildOrder` at the top
 * level), not from the `folders` array's order, so a folder is described in exactly one place. */
export interface BuildFolder {
  id: string;
  name: string;
  collapsed: boolean;
  /** Build ids and folder ids inside, interleaved in display order. An id appears in at most
   *  one folder, and never in `buildOrder` as well. */
  items: string[];
}

/** A build offered as a picker choice, outside the sidebar that shows the grouping. `path`,
 * the folders holding it outermost first, is what keeps two same-named builds in different
 * folders apart; absent for a build sitting at the top level. Listed in sidebar order, which
 * is what lets every such surface draw the folder tree (lib/tree-rows.ts). */
export interface BuildOption {
  value: string;
  label: string;
  path?: TreeStep[];
}

/** A bonus offered as a picker choice: its id as the value, its name as the label.
 * `BonusComboBox.vue` renders these. */
export interface BonusOption {
  value: string;
  label: string;
}

/** One row under the sidebar's Builds heading or inside a folder: a build, or a folder
 * together with the rows it holds. What `NavBuilds.vue` renders. */
export type BuildNavEntry =
  | { kind: "build"; build: Build }
  | { kind: "folder"; folder: BuildFolder; entries: BuildNavEntry[] };

/** App-level state that belongs to no single item. */
export interface AppMeta {
  /** Top-level sidebar order under Builds: build ids and folder ids interleaved. An id
   * claimed by a folder lives in that folder's `items` instead of here. Data written before
   * folders existed is a list of build ids alone, which is already a valid value. */
  buildOrder: string[];
  folders: BuildFolder[];
  layerOrder: string[];
  lastSelection: Selection | null;
}

export type Selection = { kind: "build" | "layer"; id: string };

export interface HistoryEntry {
  json: string;
  label: string;
  /** The entry holds the whole item rather than its usual part (a layer's overlay). */
  whole?: true;
}

export interface ItemHistory {
  past: HistoryEntry[];
  future: HistoryEntry[];
  lastKey: string | null;
  lastAt: number;
}

export interface TrashEntry {
  kind: "build" | "layer";
  item: Build | Layer;
  deletedAt: number;
  /** The folder a build sat in when trashed, so a restore can put it back there. */
  folderId?: string;
}

// --- resolution (bonus.ts / engine.ts) --------------------------------------------------------

/** The context a `when` predicate is evaluated against -- bonus.ts's `collect()` builds this
 * once per resolve from the build's slots/context, conditions.ts only ever reads it. */
export interface EvalContext {
  class?: string;
  role?: string;
  damageType?: string;
  duration: number;
  enemies: number;
  toggles: Record<string, boolean>;
  equipped: Map<string, number>;
  tags: Map<string, number>;
  bonusOccurrences: Map<string, number>;
  /** The bonus whose grants are being evaluated, which a `bonusOccurrences` leaf naming no
   *  `bonus` counts. Set per bonus by bonus.ts's `evaluateBonus`; absent where no bonus is in
   *  play, where such a leaf counts nothing. */
  self?: string;
  /** Friendly names for bonus IDs, so conditions can display "Gladiator's Guile"
   *  instead of "m31-gladiators-guile" in their labels. */
  bonusNames: Map<string, string>;
  /** Same for item ids, so an `equipped: { item }` leaf reads as the item's name. */
  itemNames: Map<string, string>;
  /** Labels of the tags that declare one, so a tag test reads as the items it names. */
  tagLabels?: ReadonlyMap<string, string>;
  /** Every `build_parameter`'s current value, keyed by its (context-relative) `path` -- what
   *  the `param` leaf reads. Built once by bonus.ts's `collect()`. */
  params: Map<string, string | number | boolean>;
  /** Every `build_parameter`'s label, by its `path`, for naming a param in a leaf or note. */
  paramLabels?: Map<string, string>;
  /** Every `build_parameter` declaring a `scaler`, by its `path`. Resolved once so the
   *  engine, the stat-source popover and the UI cannot compute different multipliers. */
  scalers: Map<string, ResolvedScaler>;
  /** The `self` bonus's inputs, by name, what the `input` leaf reads. Set per bonus alongside
   *  `self`. */
  inputs?: Map<string, ResolvedInput>;
  /** Every `sharedInput` slot, by id, which a bonus's input references resolve against. */
  sharedInputs?: ReadonlyMap<string, BuildParameterSlot>;
  /** The `self` bonus's named formulas and their results so far. Set per bonus alongside
   *  `self`. */
  formulas?: FormulaScope;
}

/** A formula's result, or why it has none. */
export type FormulaResult =
  { ok: true; value: number } | { ok: false; error: string };

/** One bonus evaluation's named formulas, each evaluated at most once. */
export interface FormulaScope {
  named: Record<string, FormulaRef>;
  /** By name. Null while that formula is being evaluated, which is how a cycle is caught. */
  results: Map<string, FormulaResult | null>;
  /** Runtime errors that decide a grant of the bonus, deduplicated. */
  errors: Set<string>;
}

/** One bonus input's current value, defaulted, with the label its leaf shows. */
export interface ResolvedInput {
  label: string;
  value: number | boolean;
  /** Formats a number in the units its control shows. */
  format: (value: number) => string;
}

/** A scaler slot's declaration paired with the multiplier its current value works out to. */
export interface ResolvedScaler {
  path: string;
  label: string;
  mode: "relative" | "absolute";
  applies?: { filter?: string[]; tags?: string[] };
  /** The parameter's current value, defaulted from the slot. */
  value: number;
  /** `1 + value` or `value`, per `mode`. */
  multiplier: number;
}

/** What a build would have to hold for a condition leaf to pass: something tagged `tag`, the
 *  item `itemId`, or an occurrence of `bonusId`. Structured so the UI can ask the catalog which
 *  slots could supply it (lib/bonus-slots.ts) without parsing the leaf's label back apart. */
export type SupplyNeed =
  | { kind: "tag"; tag: string }
  | { kind: "item"; itemId: string }
  | { kind: "bonus"; bonusId: string };

export interface ConditionLeafResult {
  ok: boolean;
  label: string;
  /** A two-state leaf's test stated the other way round, for a `not` around one leaf:
   *  "Combat enabled" negates to "Combat disabled". Absent where the leaf has no opposite. */
  negatedLabel?: string;
  detail?: string;
  /** Why a formula leaf has no value. The leaf reads as unmet. */
  error?: string;
  children?: ConditionLeafResult[];
  /** Set by the `equipped` and `bonusOccurrences` leaves, which count something a slot can
   *  hold. Absent for leaves about the context (duration, toggles, a param). */
  need?: SupplyNeed;
}

export interface ConditionExplain {
  ok: boolean;
  leaves: ConditionLeafResult[];
  unmet: ConditionLeafResult[];
}

export interface ResolvedRow {
  slotId: string;
  slot: Slot;
  choice: string | undefined;
  item: Item | null;
  /** How many times this row's `item` is in the build: 1 for an ordinary pick, its
   * `inlineRepetition` count for one that repeats inline, 0 for a row with no item (a
   * `point_assignment` row included -- its per-item counts never collapse to one number).
   * `rowVectors`' stat sum and `findErrors`' maxCopies tally both multiply by it. */
  repetitions: number;
}

export interface GrantEvaluation {
  active: boolean;
  gate: ConditionExplain;
  stats: StatValues | null;
  chose: string | null;
  problem: GrantProblem | null;
  /** One `ConditionExplain` per entry of `raw.variants`, in order -- lets the hover card
   * show every branch (met or not), not just the one that won. Only populated when the grant
   * carries `variants`. */
  variantBranches?: ConditionExplain[];
  /** The grant's resolved `scale`, for display. Present whenever `raw.scale` is set, active or
   * not, so an inactive grant's preview scales the same way its live payload would. */
  scale?: GrantScale;
  /** The value `raw.tierBy` measured, with its label, for naming the tier rungs. Absent
   * without `tierBy` or when it failed. */
  measure?: {
    formula: string;
    label?: string;
    value: number;
    /** Each tier's threshold as the measured input shows it, when `tierBy` reads one. */
    thresholds?: Record<number, string>;
  };
}

/** A value a formula read, named and formatted for the player. `key` tells reads apart, and
 *  `path` is set on a scaler or param, whose parameter row a note links to. */
export interface FormulaRead {
  key: string;
  kind: string;
  label: string;
  text: string;
  path?: string;
}

/** How a grant's payload was scaled: the formula's result and the payload it multiplied,
 * so a card can print the real value beside the effective one. */
export interface GrantScale {
  formula: string;
  /** The formula's own or derived label. Absent when it has neither. */
  label?: string;
  /** The scaler's path when the formula is a single `scaler(...)`, so a note can link it. */
  path?: string;
  /** 0 when the formula failed. */
  multiplier: number;
  /** Why the formula has no usable result: a runtime error or a negative value. */
  error?: string;
  /** The resolved payload before the multiplier (the catalog's real value plus any typed
   * dynamic stat), which `stats` no longer holds once scaled. Null while the grant is
   * inactive, like `stats`. */
  unscaled: StatValues | null;
}

export interface BonusEvaluation {
  active: boolean;
  gate: ConditionExplain;
  stats: StatValues | null;
  chose: string | null;
  previewStats: StatValues | null;
  grants: (GrantEvaluation & { raw: Grant })[];
  /** Every active grant's `problem` payload, in grant order -- a bonus mixing stat and problem
   * grants reports both, same as it sums both grants' stats. */
  problems: GrantProblem[];
  formulaErrors: string[];
}

/** A contributing item's name and the build slot it sits in. */
export interface BonusSource {
  name: string;
  slotId: string;
  /** The contributing item. Absent where a source only links to a slot. */
  itemId?: string;
}

export interface EvaluatedBonus {
  id: string;
  bonus: Bonus;
  bonusId: string;
  /** One entry per contributing slot, in build order. */
  sources: BonusSource[];
  slotId: string;
  /** A bonus is active if at least one of its grants is active and it comes from a real source. */
  active: boolean;
  gate: ConditionExplain;
  chose: string | null;
  stats: StatValues | null;
  previewStats: StatValues | null;
  /** stat -> what each of this bonus's grant/variant dynamic stats reads, typed or defaulted.
   *  An inactive payload previews at these, as the live one would apply them. */
  dynamicValues: Record<string, number>;
  /** name -> each of the bonus's inputs, typed or defaulted. */
  inputValues: Record<string, number | boolean>;
  grants: (GrantEvaluation & { raw: Grant })[];
  problems: GrantProblem[];
  /** Runtime formula errors, reported as slot errors while the bonus is carried. */
  formulaErrors: string[];
  stacks: number;
  excluded: boolean;
  excludedBy: string | null;
  appliedStats?: StatValues | null;
}

export interface ResolvedBonuses {
  ctx: EvalContext;
  rows: ResolvedRow[];
  /** Paths two equipped items published different values for -- see `Item.publishes`. Carried
   * out of `collect()` rather than reported there, so error surfacing stays in engine.ts with
   * every other build error. */
  publishConflicts: PublishConflict[];
  bonuses: EvaluatedBonus[];
  bonusStatsBySlot: Map<string, Map<StatKey, number>>;
  /** A `point_assignment` slot's own item stats, per assigned item. The counterpart to
   * `bonusStatsBySlot` for the item side, since a `point_assignment` row has no single
   * `ResolvedRow.item` to read stats off of. */
  assignmentStatsBySlot: Map<string, AssignedItemStats[]>;
}

/** One item's stats in a `point_assignment` slot, already multiplied by its count. */
export interface AssignedItemStats {
  itemId: string;
  stats: Map<StatKey, number>;
}

/** One path with two equipped items asserting different values for it. */
export interface PublishConflict {
  path: string;
  /** Item id to the value it published, for every contributor -- at least two entries. */
  contributors: {
    itemId: string;
    slotId: string;
    value: string | number | boolean;
  }[];
}

export interface EngineError {
  slotId: string;
  kind:
    | "class"
    | "maxCopies"
    | "outOfRange"
    | "missing"
    | "slotFilter"
    | "bonusRule"
    | "insigniaSlot"
    | "publishConflict"
    | "formula";
  choice: string;
  message: string;
  severity: "error" | "warning";
  /** `GrantProblem.label`, when the error came from one -- StatPanel.vue's sidebar summary
   * prefers this over the slot's own label. */
  label?: string;
  /** The value an `outOfRange` error is about, so a row with several values knows which. */
  address?: InputAddress;
}

/** A slot's item stats plus the bonuses attributed to it -- engine.ts's `rowVectors`. */
export interface EngineRow {
  slotId: string;
  /** Carried from the row's `ResolvedRow`. Re-deriving it downstream costs a `db.slotFor`,
   * which synthesises a fresh slot on every call for a list row. */
  slot: Slot;
  choice: string | undefined;
  item: Item | null;
  stats: Record<StatKey, number>;
  /** Carried through from the row's `ResolvedRow`. `stats` above is already multiplied by it;
   * the count itself is here for the stages that need it (maxCopies, dynamic stats). */
  repetitions: number;
}

/** Every stage of the pipeline (engine.ts's `run`), each a full stat vector. Kept as a
 * dictionary rather than one named field per stage because the bonus inspector and stat panel
 * both look a stage up by name at runtime (`stages[stageName]`). */
export type Stages = Record<string, Record<StatKey, number>>;

// Each of these three keeps a `[key: string]: number` index signature alongside its named
// properties (harmless -- every property here is already a `number`) because StatPanel.vue
// picks a row dynamically off a `[label, key][]` table (its own `damageRows`/`healingRows`/
// `ehpRows`), not by a literal property access.
export interface DamageOutputs {
  average: number;
  critNoDeflect: number;
  critDeflect: number;
  noCritNoDeflect: number;
  noCritDeflect: number;
  [key: string]: number;
}

export interface HealingOutputs {
  average: number;
  crit: number;
  noCrit: number;
  [key: string]: number;
}

export interface EhpOutputs {
  average: number;
  critNoDeflect: number;
  critDeflect: number;
  noCritNoDeflect: number;
  noCritDeflect: number;
  [key: string]: number;
}

export interface DerivedOutputs {
  itemLevel: number;
  hp: number;
  baseDamage: number;
  effectiveMagPhys: number;
  damage: DamageOutputs;
  healing: HealingOutputs;
  ehp: EhpOutputs;
}

export interface ResolvedBuild {
  context: EvalContext;
  rows: EngineRow[];
  bonuses: EvaluatedBonus[];
  stages: Stages;
  /** Every contribution to every stat, in pipeline order. */
  ledger: LedgerEntry[];
  derived: DerivedOutputs;
  errors: EngineError[];
  /** Slots whose `availableWhen` fails for this build, by id. The engine resolves the build with
   *  them emptied. */
  hiddenSlots: ReadonlySet<string>;
}
