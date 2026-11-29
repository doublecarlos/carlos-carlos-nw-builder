// Item database indexing.
//
// Consumes the statically-imported data (src/data.ts) and builds the lookups the engine and UI
// need. Pure: no DOM, no fetch. `build()` takes items/bonuses/schema/slots/filters as plain
// arguments so catalog.ts can hand it a composed (base + overlay) catalog instead.

import {
  NW_ITEMS,
  NW_BONUSES,
  NW_SCHEMA,
  NW_SLOTS,
  NW_FILTERS,
  NW_TAGS,
} from "./data";
import {
  isAutoReplacement,
  replacementBonusValuesOf,
  replacementIdOf,
  replacementValuesOf,
} from "../lib/item-replacement";
import { resolvedOptions } from "../lib/param-options";
import { parseRowSlotId, rowSlot } from "../lib/item-picker-list";
import { getPath } from "../lib/build-path";
import { sharedInputsOf } from "../engine/shared-inputs";
import { sharedPickerReaders } from "./shared-readers";
import { copyCounts, copyCountsExcluding } from "../lib/copy-counts";
import {
  isPreferredSlot,
  preferredVariantIds,
  slotAccepts,
  specForSlot,
} from "../engine/insignia";
import type {
  Item,
  Bonus,
  BonusValues,
  Schema,
  SlotsData,
  Slot,
  AuthoredSlot,
  Db,
  BonusCandidate,
  Build,
  FilterDef,
  TagDef,
  FilterDefaultsMap,
  FilterFieldsMap,
  ReplacementHops,
} from "../types";

const pushTo = <K>(map: Map<K, string[]>, key: K, value: string) => {
  const list = map.get(key);
  if (list) list.push(value);
  else map.set(key, [value]);
};

/**
 * Presentation order for a picker's candidates: highest item level first, name as tiebreak.
 *
 * `il` leads because it is the number players already rank gear by and the picker renders it on
 * every row, so the resulting order is verifiable on screen rather than being an opaque score.
 * The tiebreak carries more weight than it looks: only about half the catalog has an `il` at
 * all (boons, group buffs, powers and leveling entries carry none) and several large categories
 * share a single value across every member, so for those slots the name comparison *is* the
 * sort -- it has to be deterministic, not incidental.
 */
const byItemLevel = (a: Item, b: Item) =>
  (Number(b.il) || 0) - (Number(a.il) || 0) || a.name.localeCompare(b.name);

/** Cap on `replacedBy` hops: a longer chain is authoring damage, not a real case. */
const REPLACEMENT_DEPTH = 8;

/** Every `replacedBy` entry along `id`'s chain, in hop order, up to a missing or repeated
 *  item. `"auto"` stops before the first hop the player has to accept, as the boundaries apply
 *  only `autoReplace` hops. A cycle, dangle or over-long chain stops on the last entry that
 *  resolved; `validateReplacements` reports all three. */
function chainEntries(
  byId: Map<string, Item>,
  id: string,
  hops: ReplacementHops = "all",
): NonNullable<Item["replacedBy"]>[] {
  const entries: NonNullable<Item["replacedBy"]>[] = [];
  let item = byId.get(id) ?? null;
  const seen = new Set<string>([id]);
  for (let hop = 0; hop < REPLACEMENT_DEPTH; hop++) {
    if (!item?.replacedBy) break;
    if (hops === "auto" && !isAutoReplacement(item.replacedBy)) break;
    const next = replacementIdOf(item.replacedBy);
    if (seen.has(next)) break;
    const replacement = byId.get(next);
    if (!replacement) break;
    entries.push(item.replacedBy);
    seen.add(next);
    item = replacement;
  }
  return entries;
}

/**
 * The item `id` would migrate to along `hops`, or null when there is none.
 *
 * Not consulted by `Db.get`: lookups never forward, so stored data only ever moves through a
 * migration.
 */
function endOfChain(
  byId: Map<string, Item>,
  id: string,
  hops: ReplacementHops,
): Item | null {
  const last = chainEntries(byId, id, hops).at(-1);
  return last ? (byId.get(replacementIdOf(last)) ?? null) : null;
}

/** Values a retired id carries forward, merged along the chain with a later hop winning. */
function collectSeeds(
  byId: Map<string, Item>,
  id: string,
  hops: ReplacementHops,
): Record<string, number> {
  const seeds: Record<string, number> = {};
  for (const entry of chainEntries(byId, id, hops))
    for (const [stat, value] of Object.entries(replacementValuesOf(entry)))
      if (value !== undefined) seeds[stat] = value;
  return seeds;
}

/** Bonus settings a retired id carries forward, merged per setting with a later hop winning. */
function collectBonusSeeds(
  byId: Map<string, Item>,
  id: string,
  hops: ReplacementHops,
): Record<string, BonusValues> {
  const seeds: Record<string, BonusValues> = {};
  for (const entry of chainEntries(byId, id, hops))
    for (const [bonusId, values] of Object.entries(
      replacementBonusValuesOf(entry),
    )) {
      const merged = (seeds[bonusId] ??= {});
      if (values.stat) merged.stat = { ...merged.stat, ...values.stat };
      if (values.input) merged.input = { ...merged.input, ...values.input };
    }
  return seeds;
}

/** Whether a slot still offers `item`. `inUse` exempts what the build already holds, so a
 *  hidden pick can be cleared and re-selected rather than being a one-way door. */
export const stillOffered = (item: Item, inUse: boolean) =>
  inUse || !item.hideFromPicker;

/** `defaultMaxCopies` by filter, for the filters that declare one. */
export function filterDefaultsOf(filters: FilterDef[]): FilterDefaultsMap {
  const out: FilterDefaultsMap = {};
  for (const filter of filters)
    if (filter.defaultMaxCopies !== undefined)
      out[filter.id] = { defaultMaxCopies: filter.defaultMaxCopies };
  return out;
}

/** `fields` by filter, for the filters that declare any. */
export function filterFieldsOf(filters: FilterDef[]): FilterFieldsMap {
  const out: FilterFieldsMap = {};
  for (const filter of filters)
    if (filter.fields !== undefined) out[filter.id] = filter.fields;
  return out;
}

/** Each declared label by id, trimmed, leaving out a blank one so it reads as unlabeled. */
export function labelMap(
  defs: readonly { id: string; label?: string }[],
): Map<string, string> {
  const labels = new Map<string, string>();
  for (const def of defs) {
    const label = def.label?.trim();
    if (label) labels.set(def.id, label);
  }
  return labels;
}

/** Slot types that render a label. A parameter needs its own; the others can read their
 *  category's instead. Separators and text slots render none. */
export const LABELED_SLOT_TYPES: readonly AuthoredSlot["type"][] = [
  "build_parameter",
  "item_picker",
  "item_picker_list",
  "point_assignment",
];

/** The category label a slot of `type` selecting `filter` reads when its own label is blank,
 *  or undefined when it reads none. */
export function categoryLabel(
  type: AuthoredSlot["type"],
  filter: string | undefined,
  filterLabels: ReadonlyMap<string, string>,
): string | undefined {
  if (type === "build_parameter" || !LABELED_SLOT_TYPES.includes(type))
    return undefined;
  return filter ? filterLabels.get(filter) : undefined;
}

/** The label a slot reads as: its own, else its category's, else its id. */
export function slotLabel(
  slot: AuthoredSlot,
  filterLabels: ReadonlyMap<string, string>,
): string {
  if (slot.label) return slot.label;
  const filter = "filter" in slot ? slot.filter : undefined;
  return categoryLabel(slot.type, filter, filterLabels) ?? slot.id;
}

const filledSlots = new WeakMap<AuthoredSlot, Slot>();

/** `slot` with `label` filled in. The same object for the same authored slot and label, so a
 *  slot keeps its identity across rebuilds and a prop compared by identity stays unchanged. */
function filled(slot: AuthoredSlot, label: string): Slot {
  const cached = filledSlots.get(slot);
  if (cached?.label === label) return cached;
  const next = { ...slot, label } as Slot;
  filledSlots.set(slot, next);
  return next;
}

/** `slot` as `Db` serves it: a derived option set resolved and the label filled in. */
function resolveSlot(
  slot: AuthoredSlot,
  items: Item[],
  filterLabels: ReadonlyMap<string, string>,
): Slot {
  if (slot.type === "build_parameter" && slot.optionsFrom)
    return {
      ...slot,
      label: slotLabel(slot, filterLabels),
      options: resolvedOptions(slot, items),
    };
  if (slot.type === "separator" || slot.type === "text") return slot;
  return slot.label
    ? (slot as Slot)
    : filled(slot, slotLabel(slot, filterLabels));
}

export function build(
  items: Item[],
  bonuses: Bonus[] = [],
  schema: Schema,
  slots: SlotsData,
  filters: FilterDef[] = [],
  tags: TagDef[] = [],
): Db {
  const filterDefaults = filterDefaultsOf(filters);
  const filterFields = filterFieldsOf(filters);
  const byId = new Map<string, Item>();
  // Keyed by `string | undefined` (not just `string`): an item with no `filter` still lands
  // here under the `undefined` key -- dead weight (`forFilter` is only ever called with a
  // real string) but preserved rather than silently dropped.
  const byFilter = new Map<string | undefined, Item[]>();
  const bonusMembers = new Map<string, string[]>(); // bonusId -> [item id]
  const itemsByTag = new Map<string, string[]>(); // tag   -> [item id]
  const itemByGameId = new Map<string, string[]>(); // Hitem -> [item id]
  const duplicates: string[] = [];

  for (const item of items) {
    if (byId.has(item.id)) duplicates.push(item.id);
    byId.set(item.id, item);
    const filterList = byFilter.get(item.filter);
    if (filterList) filterList.push(item);
    else byFilter.set(item.filter, [item]);

    for (const bonusId of item.bonuses ?? [])
      pushTo(bonusMembers, bonusId, item.id);
    for (const tag of item.tags ?? []) pushTo(itemsByTag, tag, item.id);
    for (const gameId of item.gameIds ?? [])
      pushTo(itemByGameId, gameId, item.id);
  }

  for (const list of byFilter.values()) {
    list.sort(byItemLevel);
  }

  // Shared bonuses, keyed by id. Membership is never listed here -- it lives on the
  // items (`bonuses: [...]`), so this is the only place the two are joined.
  const bonusById = new Map(bonuses.map((bonus) => [bonus.id, bonus]));

  // A `list` param declaring `optionsFrom` gets its `options` resolved here, once, so every
  // consumer downstream (the build editor's control, the compare-diff label) reads one
  // `options` array and never has to know whether it was authored inline or derived.
  // `authoredSlots` keeps the pre-resolution form for the write side -- see `Db`.
  const authoredSlots = slots?.slots ?? [];
  const filterLabels = labelMap(filters);
  const slotList = authoredSlots.map((slot) =>
    resolveSlot(slot, items, filterLabels),
  );
  const slotById = new Map<string, Slot>(
    slotList.map((slot) => [slot.id, slot]),
  );

  /** An authored slot, or the row an `item_picker_list` id addresses -- rows are not in
   * `slotById`, since how many exist is a property of the build, not the catalog. */
  const slotFor = (slotId: string): Slot | undefined => {
    const authored = slotById.get(slotId);
    if (authored) return authored;
    const row = parseRowSlotId(slotId);
    if (!row) return undefined;
    const list = slotById.get(row.listId);
    return list?.type === "item_picker_list"
      ? rowSlot(list, row.index)
      : undefined;
  };

  const out: Db = {
    items,
    schema,
    slots: slotList,
    authoredSlots,
    sections: slots?.sections ?? [],
    presets: slots?.presets ?? [],
    slotById,
    sharedInputs: sharedInputsOf(slotList),
    sharedReaders: new Map(),
    slotFor,
    bonuses,
    bonusById,
    bonusMembers,
    itemsByTag,
    itemByGameId,
    duplicates,
    filters,
    tags: [...tags].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)),
    filterLabels,
    tagLabels: labelMap(tags),
    filterDefaults,
    filterFields,

    /** Look up an item by id. `-`, blank and nullish all mean "empty slot". Never follows
     * `replacedBy` -- see `endOfChain`. */
    get(id: string | null | undefined) {
      if (id == null || id === "" || id === "-") return null;
      return byId.get(id) ?? null;
    },

    /** See `Db.replacementFor`. */
    replacementFor(id: string | null | undefined, hops = "all") {
      if (id == null || id === "" || id === "-") return null;
      return endOfChain(byId, id, hops);
    },

    /** See `Db.replacementSeeds`. */
    replacementSeeds(id: string | null | undefined, hops = "all") {
      if (id == null || id === "" || id === "-") return {};
      return collectSeeds(byId, id, hops);
    },

    /** See `Db.replacementBonusSeeds`. */
    replacementBonusSeeds(id: string | null | undefined, hops = "all") {
      if (id == null || id === "" || id === "-") return {};
      return collectBonusSeeds(byId, id, hops);
    },

    /** Items selectable in a filter category, in `byItemLevel` order. */
    forFilter: (filter: string) => byFilter.get(filter) ?? [],

    /** Items selectable in a given slot id -- empty for a build_parameter slot, which has no
     * `filter` to look up (it isn't an item choice at all). An item_picker slot resolves by
     * `tags` when set (union across every listed tag, de-duplicated, via `itemsByTag`) or by
     * `filter` otherwise -- `types.ts`'s `ItemPickerSlot` treats the two as mutually exclusive.
     * An `item_picker_list` container answers with what its rows offer, resolved the same way,
     * so a caller holding only the container needs no row to ask through.
     * For a point_assignment slot, only items that also carry `inlineRepetition` bounds qualify
     * (an item merely sharing the filter but missing that config could never render a valid
     * stepper), sorted by `inlineRepetition.priority` (default 0) then name -- item_picker's own
     * `byItemLevel` order doesn't apply here since a priority is how a point_assignment row's
     * author controls display order without an explicit list to reorder (slots.json used to hold
     * one), and these rows are all visible at once rather than being scanned in a dropdown. */
    forSlot(slotId: string) {
      const slot = slotFor(slotId);
      if (slot?.type === "item_picker" || slot?.type === "item_picker_list") {
        if (slot.tags?.length) {
          const seen = new Set<string>();
          const matches: Item[] = [];
          for (const tag of slot.tags) {
            for (const id of itemsByTag.get(tag) ?? []) {
              if (seen.has(id)) continue;
              seen.add(id);
              const item = byId.get(id);
              if (item) matches.push(item);
            }
          }
          return matches.sort(byItemLevel);
        }
        return byFilter.get(slot.filter) ?? [];
      }
      if (slot?.type === "point_assignment") {
        return (byFilter.get(slot.filter) ?? [])
          .filter((item) => item.inlineRepetition)
          .sort((a, b) => {
            const diff =
              (a.inlineRepetition!.priority ?? 0) -
              (b.inlineRepetition!.priority ?? 0);
            return diff !== 0 ? diff : a.name.localeCompare(b.name);
          });
      }
      return [];
    },

    /** 0 or absent means unlimited. An item with no cap of its own inherits its filter's
     *  default; an explicit 0 opts back out. */
    maxCopies: (item: Item | null | undefined) =>
      item?.maxCopies ??
      (item?.filter ? (filterDefaults[item.filter]?.defaultMaxCopies ?? 0) : 0),

    /**
     * Every bonus an item contributes: every bonus it belongs to, whether that bonus has
     * one member (a bonus that is nobody else's business) or many. One candidate per bonus --
     * a bonus resolves as one unit (bonus.js sums its `grants`), not one candidate per grant.
     */
    bonusesFor(item: Item): BonusCandidate[] {
      return (item.bonuses ?? []).flatMap((bonusId) => {
        const bonus = bonusById.get(bonusId);
        return bonus ? [{ bonus, bonusId: bonus.id, source: item.name }] : [];
      });
    },
  };
  out.sharedReaders = sharedPickerReaders(
    slotList.flatMap((slot) =>
      slot.type === "item_picker" && slot.sharedInput
        ? [{ id: slot.id, candidates: out.forSlot(slot.id) }]
        : [],
    ),
    bonuses,
  );
  return out;
}

/** Convenience for tests/tooling: build from the statically-imported data (src/data.ts), no
 * `window` required. */
export const fromData = () =>
  build(NW_ITEMS, NW_BONUSES, NW_SCHEMA, NW_SLOTS, NW_FILTERS, NW_TAGS);

/**
 * The value this build currently publishes at `path`, from whatever it has equipped
 * (`Item.publishes`). The `Db`-level counterpart to bonus.ts's fold in `collect()`, for the
 * call sites that need one published value without resolving the whole build -- picker
 * filtering runs on every keystroke, and resolving a build to answer "which class is this"
 * would be absurd. Conflicts are the engine's business (`publishConflicts`); this just takes
 * the first, since a conflicted build is already reporting an error of its own.
 */
export function publishedValue(
  db: Db,
  build: Build,
  path: string,
): string | number | boolean | undefined {
  for (const id of Object.values(build.choices ?? {})) {
    const value = db.get(id)?.publishes?.[path];
    if (value !== undefined) return value;
  }
  return undefined;
}

/**
 * The id of the item that publishes `value` at `path` -- the inverse lookup, for translating
 * an outside identifier into the item that now stands for it: a game import's class name, or
 * a pre-migration build's stored `context.class` (`migrateClassToChoice`).
 */
export function itemPublishing(
  db: Db,
  path: string,
  value: string | number | boolean,
): string | undefined {
  return db.items.find((item) => item.publishes?.[path] === value)?.id;
}

/** A slot's candidate and, when the picker would normally withhold it, the reason it gives.
 * `null` for a candidate offered as usual. */
export interface SlotCandidate {
  item: Item;
  hidden: string | null;
}

/** Display name per published class value, so a reason can read "Wizard only" instead of
 * repeating the raw published id. Memoized per `Db`, so it survives a build swap. */
const classNamesCache = new WeakMap<Db, Map<string, string>>();

function classNames(db: Db): Map<string, string> {
  const memoized = classNamesCache.get(db);
  if (memoized) return memoized;
  const names = new Map<string, string>();
  for (const item of db.items) {
    const value = item.publishes?.class;
    if (typeof value === "string" && !names.has(value))
      names.set(value, item.name);
  }
  classNamesCache.set(db, names);
  return names;
}

/** Per-build inputs shared by every slot in one candidate pass, so the copy tally and
 *  published class are derived once. */
export interface SlotCandidateContext {
  /** The class the build publishes, or undefined when it has picked none. */
  cls: string | undefined;
  /** Build-wide copy counts; a slot's own pick is discounted per call. */
  counts: Map<string, number>;
}

/** Builds that shared context for a caller resolving more than one slot. */
export function slotCandidateContext(
  db: Db,
  build: Build,
): SlotCandidateContext {
  return {
    cls: publishedValue(db, build, "class") as string | undefined,
    counts: copyCounts(db, build),
  };
}

/**
 * Every candidate `db.forSlot(slotId)` offers, each tagged with why the picker withholds it:
 * retired (`Item.hideFromPicker`), restricted to another class, or already at its `maxCopies`
 * cap. All three are states the engine can already describe once reached (`checkItemErrors`),
 * so the filters exist only to close the "succeeds then flagged" gap -- which is why a caller
 * can ask for the withheld ones back and get a reason to show beside each.
 *
 * An unset class constrains nothing -- defaulting to empty, a fresh build would otherwise
 * withhold every class-restricted item.
 */
export function slotCandidates(
  db: Db,
  slotId: string,
  build: Build,
  context?: SlotCandidateContext,
): SlotCandidate[] {
  const slot = db.slotFor(slotId);
  const cls = context
    ? context.cls
    : (publishedValue(db, build, "class") as string | undefined);
  const counts =
    slot?.type === "item_picker"
      ? copyCountsExcluding(
          db,
          build,
          slotId,
          context ? context.counts : copyCounts(db, build),
        )
      : null;
  const equipped = build.choices?.[slotId];
  let names: Map<string, string> | null = null;
  let preferredHalves: ReadonlySet<string> | null = null;
  const spec = specForSlot(db, build, slotId);

  return db.forSlot(slotId).map((item) => {
    let hidden: string | null = null;
    if (!stillOffered(item, item.id === equipped)) {
      hidden = "retired";
    } else if (item.allowedClass && cls && !item.allowedClass.includes(cls)) {
      names ??= classNames(db);
      hidden = `${item.allowedClass.map((id) => names!.get(id) ?? id).join(" or ")} only`;
    } else {
      if (spec && item.insigniaShape && item.id !== equipped) {
        // A mount decides both which shape a slot takes and whether it upgrades what goes in
        // it, so the other half of a pair would only be swapped away on pick. Never withholds
        // what the slot already holds, or a mount swap would strand it.
        if (!slotAccepts(spec, item.insigniaShape)) {
          hidden = `slot takes ${spec.shape}`;
        } else if (isPreferredSlot(spec, item.insigniaShape)) {
          if (item.preferredVariant) hidden = "this slot upgrades it";
        } else {
          preferredHalves ??= preferredVariantIds(db);
          if (preferredHalves.has(item.id))
            hidden = `only in a slot preferring ${item.insigniaShape}`;
        }
      }
      // Not chained after the shape rules: an insignia the slot happily takes is still
      // subject to its own copy cap.
      if (!hidden && counts) {
        const max = db.maxCopies(item);
        const used = counts.get(item.id) ?? 0;
        if (max && used >= max) hidden = `${used}/${max} copies`;
      }
    }
    return { item, hidden };
  });
}

/** Every candidate the slot offers, plus the reason each withheld one is normally kept back.
 * The build editor's picker decides for itself which to draw (its "show unavailable" option,
 * and the exact-id override), so it needs both in hand. */
export function slotCandidateList(
  db: Db,
  slotId: string,
  build: Build,
  context?: SlotCandidateContext,
): { items: Item[]; reasons: Map<string, string> } {
  const items: Item[] = [];
  const reasons = new Map<string, string>();
  for (const { item, hidden } of slotCandidates(db, slotId, build, context)) {
    items.push(item);
    if (hidden) reasons.set(item.id, hidden);
  }
  return { items, reasons };
}

/** Just what the slot offers, for a caller with no way to show a withheld candidate. A caller
 *  resolving several slots for one build shares a `context`, as the list above takes. */
export function forSlotAndBuild(
  db: Db,
  slotId: string,
  build: Build,
  context?: SlotCandidateContext,
): Item[] {
  const { items, reasons } = slotCandidateList(db, slotId, build, context);
  return items.filter((item) => !reasons.has(item.id));
}

/** One slot whose stored item id has been superseded, and what it now resolves to. */
export interface RetiredChoice {
  slotId: string;
  /** The id the build still holds. */
  from: string;
  /** The item `from` resolves to now. */
  to: Item;
}

/** Every `item_picker` choice naming a superseded item. Drives the offer only; the build
 *  holds and calculates as the saved item until someone accepts. */
export function retiredChoices(db: Db, build: Build): RetiredChoice[] {
  const retired: RetiredChoice[] = [];
  for (const [slotId, itemId] of Object.entries(build.choices ?? {})) {
    if (!itemId) continue;
    const to = db.replacementFor(itemId);
    if (to) retired.push({ slotId, from: itemId, to });
  }
  return retired;
}

/** Withheld from new picks (`hideFromPicker`) or superseded (`replacedBy`). */
export const isRetired = (db: Db, id: string): boolean =>
  !!db.get(id)?.hideFromPicker || !!db.replacementFor(id);

/** Every slot whose stored value names a retired item, slot id to those item ids. Unlike
 *  `retiredChoices` this includes a retirement with no replacement, and reaches
 *  point_assignment rows (at a nonzero count) and `optionsFrom` params. */
export function retiredSlots(db: Db, build: Build): Map<string, string[]> {
  const found = new Map<string, string[]>();
  const note = (slotId: string, id: unknown) => {
    if (typeof id !== "string" || !id || !isRetired(db, id)) return;
    if (!db.slotFor(slotId)) return;
    const ids = found.get(slotId);
    if (ids) ids.push(id);
    else found.set(slotId, [id]);
  };
  for (const [slotId, id] of Object.entries(build.choices ?? {}))
    note(slotId, id);
  for (const [slotId, counts] of Object.entries(build.assignments ?? {}))
    for (const [id, count] of Object.entries(counts))
      if (count > 0) note(slotId, id);
  for (const slot of db.slots)
    if (slot.type === "build_parameter" && slot.optionsFrom)
      note(slot.id, getPath(build.context, slot.path));
  return found;
}
