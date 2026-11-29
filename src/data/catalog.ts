// The catalog (items, bonuses, filter metadata and the slot layout) as composable layers.
//
// The catalog is a base (the shipped data files) plus an ordered list of overlays, folded
// together on demand. The editor changes it through a workspace layer, and a build downloaded
// with custom gear carries its own overlay, so both are one more entry in the fold:
//
//     effective = base  <-  workspace overlay  <-  build overlay
//
// An overlay is one `{ [id]: entry | null }` record per catalog group, where the value
// replaces whatever the layers below it had and `null` is a tombstone hiding a base entry.
// Layout is data too: a section entry carries its `slotIds`, and an optional `sectionOrder`
// reorders the sections, so `compose` returns slots in render order.
//
// Nothing here touches the DOM or the engine. `makeDb` hands the composed arrays to the
// existing `db.build`, so the engine cannot tell the difference.

import {
  NW_ITEMS,
  NW_BONUSES,
  NW_SCHEMA,
  NW_SLOTS,
  NW_FILTERS,
  NW_TAGS,
} from "./data";
import * as db from "./db";
import { findParamSlot } from "../lib/build-path";
import { isListValue, resolvedOptions } from "../lib/param-options";
import { deepEqual } from "../lib/deep-equal";
import { isQuality } from "../lib/item-quality";
import { isBadgeTone } from "../lib/tag-badges";
import {
  replacementBonusValuesOf,
  isAutoReplacement,
  replacementIdOf,
  replacementValuesOf,
} from "../lib/item-replacement";
import { parseRowSlotId, rowSlot } from "../lib/item-picker-list";
import { readerTags, readsCandidates } from "./shared-readers";
import {
  groupUnderParents,
  nestedParentId,
  parentOf,
} from "../lib/slot-parent";
import { REQUIRED_SLOT_IDS, gameImportReferences } from "../lib/demo-slots";
import { BADGE_TONES, INSIGNIA_SHAPES, ROW_LABEL_TYPES } from "../types";
import { bonusStatConfigs, canStep } from "../engine/inputs";
import {
  sharedInputsOf,
  isSharedInputSlot,
  isSharedRef,
  withInputDefs,
  type WithInputDefs,
} from "../engine/shared-inputs";
import {
  formulaSites,
  inputFormulaClashes,
  isFormulaName,
  lintFormula,
  namedCycles,
  ownerScope,
  parseFormula,
  perSourceScaleWarning,
  scalerFormula,
  stepsProblem,
  stepsRangeWarning,
  splitNamed,
  type FormulaSite,
  type FormulaVocabulary,
  type NamedScope,
} from "../engine/formula";

import type {
  Item,
  Bonus,
  BonusValues,
  Schema,
  CatalogOverlay,
  CatalogGroup,
  ConditionWhen,
  FormulaCondition,
  Grant,
  SharedInputRef,
  InputCondition,
  InputDecl,
  InputDef,
  ParamCondition,
  LintFinding,
  Slot,
  Authored,
  AuthoredSlot,
  SlotSection,
  StableRole,
  SectionPreset,
  BuildParameterSlot,
  ItemPickerSlot,
  ItemPickerListSlot,
  Db,
  Build,
  FilterDef,
  TagDef,
  FilterDefaultsMap,
  FilterFieldsMap,
} from "../types";
import { outOfRangeErrorMessage } from "../lib/format";

/** Any entry an overlay group holds. */
export type CatalogEntry =
  | Item
  | Bonus
  | SectionPreset
  | AuthoredSlot
  | SlotSection
  | FilterDef
  | TagDef;

export const emptyOverlay = (): CatalogOverlay => ({
  items: {},
  bonuses: {},
  sectionPresets: {},
  slots: {},
  sections: {},
  filters: {},
  tags: {},
});

/** Every record group an overlay carries. `sectionOrder` is not a record and is handled by name. */
export const GROUPS = [
  "items",
  "bonuses",
  "sectionPresets",
  "slots",
  "sections",
  "filters",
  "tags",
] as const;

export const isEmpty = (overlay: CatalogOverlay | null | undefined) =>
  !overlay ||
  (!overlay.sectionOrder &&
    GROUPS.every((group) => !Object.keys(overlay[group] ?? {}).length));

const isStringList = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every((entry) => typeof entry === "string");

/** Anything persisted or pasted has to survive being wrong. A missing group gets an empty record. */
export function normalizeOverlay(raw: unknown): CatalogOverlay {
  const overlay = emptyOverlay();
  if (!raw || typeof raw !== "object") return overlay;
  const source = raw as Record<string, unknown>;
  for (const group of GROUPS) {
    const entries = source[group];
    if (!entries || typeof entries !== "object") continue;
    for (const [key, value] of Object.entries(entries)) {
      if (value === null)
        overlay[group][key] = null; // tombstone
      else if (value && typeof value === "object")
        overlay[group][key] = value as Item &
          Bonus &
          SectionPreset &
          Slot &
          SlotSection &
          FilterDef &
          TagDef;
    }
  }
  // A section entry always has an order list.
  for (const [id, section] of Object.entries(overlay.sections)) {
    if (section && !isStringList(section.slotIds))
      overlay.sections[id] = { ...section, slotIds: [] };
  }
  // An old overlay's display-only `visibleWhen` is dropped, never read as `availableWhen`:
  // it was written for a slot that kept its value while hidden.
  for (const [id, slot] of Object.entries(overlay.slots)) {
    if (slot && "visibleWhen" in slot) {
      const { visibleWhen: _dropped, ...rest } = slot as Slot & {
        visibleWhen?: unknown;
      };
      overlay.slots[id] = rest as Slot;
    }
  }
  // An item's bonuses are ids; an old typed occurrence config reduces to its bonus id.
  for (const [id, item] of Object.entries(overlay.items)) {
    if (!item || !Array.isArray(item.bonuses) || isStringList(item.bonuses))
      continue;
    const bonuses = (item.bonuses as unknown[]).flatMap((entry) => {
      if (typeof entry === "string") return [entry];
      const bonus = (entry as { bonus?: unknown } | null)?.bonus;
      return typeof bonus === "string" ? [bonus] : [];
    });
    overlay.items[id] = { ...item, bonuses };
  }
  // Presets no longer carry occurrence counts; an old overlay's are dropped.
  for (const [id, preset] of Object.entries(overlay.sectionPresets)) {
    if (preset && "occurrences" in preset) {
      const { occurrences: _dropped, ...rest } = preset as SectionPreset & {
        occurrences?: unknown;
      };
      overlay.sectionPresets[id] = rest as SectionPreset;
    }
  }
  // A filter's per-item default was once stored as `maxCopies`. Where both are present the
  // current key wins.
  for (const [id, filter] of Object.entries(overlay.filters)) {
    if (filter && "maxCopies" in filter) {
      const { maxCopies, ...rest } = filter as FilterDef & {
        maxCopies?: number;
      };
      overlay.filters[id] = {
        ...rest,
        defaultMaxCopies: rest.defaultMaxCopies ?? maxCopies,
      };
    }
  }
  // Class items once had the `build_param_linked_item` category and the class slot selected
  // them by the `class` tag. Both now use the `class` category, so a `class` tagged item no
  // other slot picks, by category or by tag, moves there too.
  const knownSlots = [
    ...(NW_SLOTS.slots ?? []),
    ...Object.values(overlay.slots).filter((slot) => slot !== null),
  ];
  const pickedFilters = slotSelectorFilters(knownSlots);
  const pickedTags = new Set(
    knownSlots.flatMap((slot) =>
      (slot.type === "item_picker" || slot.type === "item_picker_list") &&
      slot.id !== "options.class"
        ? (slot.tags ?? [])
        : [],
    ),
  );
  const unpickedClassItem = (item: Item) =>
    item.tags?.includes("class") &&
    !item.tags.some((tag) => pickedTags.has(tag)) &&
    (!item.filter ||
      (item.filter !== NO_CATEGORY && !pickedFilters.has(item.filter)));
  for (const [id, item] of Object.entries(overlay.items)) {
    if (!item) continue;
    if (item.filter === "build_param_linked_item" || unpickedClassItem(item))
      overlay.items[id] = { ...item, filter: "class" };
  }
  const classSlot = overlay.slots["options.class"];
  if (
    classSlot?.type === "item_picker" &&
    !classSlot.filter &&
    classSlot.tags?.length === 1 &&
    classSlot.tags[0] === "class"
  ) {
    const { tags: _dropped, ...rest } = classSlot;
    overlay.slots["options.class"] = { ...rest, filter: "class" };
  }
  // A list param once offered "" as an authored option; that is now `allowEmpty`.
  for (const [id, slot] of Object.entries(overlay.slots)) {
    if (
      slot?.type === "build_parameter" &&
      slot.options?.some((option) => option.value === "")
    ) {
      overlay.slots[id] = {
        ...slot,
        options: slot.options.filter((option) => option.value !== ""),
        allowEmpty: true,
      };
    }
  }
  if (isStringList(source.sectionOrder))
    overlay.sectionOrder = [...source.sectionOrder];
  return overlay;
}

type GroupEntry<G extends CatalogGroup> = NonNullable<
  CatalogOverlay[G][string]
>;

/** The shipped catalog, one list per overlay group. */
export type CatalogBase = { [G in CatalogGroup]: GroupEntry<G>[] };

export const base = (): CatalogBase => ({
  items: NW_ITEMS ?? [],
  bonuses: NW_BONUSES ?? [],
  sectionPresets: NW_SLOTS.presets ?? [],
  slots: NW_SLOTS.slots ?? [],
  sections: NW_SLOTS.sections ?? [],
  filters: NW_FILTERS ?? [],
  tags: NW_TAGS ?? [],
});

/** Ids are machine identifiers, so they sort by codepoint: deterministic on every machine,
 *  where collation depends on the locale, and cheap enough for the front of every `makeDb`. */
const byId = (a: { id: string }, b: { id: string }) =>
  a.id < b.id ? -1 : a.id > b.id ? 1 : 0;

/** One group folded over its base list, later layers winning. Keeps base order and appends
 *  added entries. */
function foldGroup<T extends { id: string }>(
  baseEntries: readonly T[],
  layers: readonly (Record<string, T | null> | undefined)[],
): Map<string, T> {
  const out = new Map(baseEntries.map((entry) => [entry.id, entry]));
  for (const layer of layers) {
    for (const [id, entry] of Object.entries(layer ?? {})) {
      if (entry === null) out.delete(id);
      else out.set(id, entry);
    }
  }
  return out;
}

/** Sections in `order` first (unknown ids skipped), then the rest in the order given. */
function orderSections(
  sections: SlotSection[],
  order: readonly string[] | undefined,
): SlotSection[] {
  if (!order) return sections;
  const byId = new Map(sections.map((section) => [section.id, section]));
  const listed: SlotSection[] = [];
  for (const id of order) {
    const section = byId.get(id);
    if (section) {
      listed.push(section);
      byId.delete(id);
    }
  }
  return [...listed, ...byId.values()];
}

/**
 * Slots in render order: per section, its `slotIds` first (ignoring ids that aren't its
 * members), then its other members, each nested slot pulled right after its parent. Slots of
 * a missing section go last, so the engine and lint still see them.
 */
function layoutSlots(
  slots: AuthoredSlot[],
  sections: SlotSection[],
): AuthoredSlot[] {
  const members = new Map<string, AuthoredSlot[]>();
  for (const slot of slots) {
    const list = members.get(slot.section);
    if (list) list.push(slot);
    else members.set(slot.section, [slot]);
  }
  const out: AuthoredSlot[] = [];
  for (const section of sections) {
    const own = members.get(section.id) ?? [];
    members.delete(section.id);
    const ownById = new Map(own.map((slot) => [slot.id, slot]));
    const ordered: AuthoredSlot[] = [];
    for (const id of section.slotIds) {
      const slot = ownById.get(id);
      if (!slot) continue;
      ordered.push(slot);
      ownById.delete(id);
    }
    ordered.push(...ownById.values());
    out.push(...groupUnderParents(ordered));
  }
  for (const orphans of members.values()) out.push(...orphans);
  return out;
}

/**
 * Fold overlays over the base, later layers winning. Items, bonuses, presets, filters and tags
 * come out sorted by id so the export is stable. Sections and slots come out in layout order:
 * `sectionOrder` (the last layer's wins) then the unlisted sections in base order, and slots
 * per `layoutSlots`.
 */
export function compose(
  overlays: readonly (CatalogOverlay | null | undefined)[] = [],
) {
  const catalogBase = base();
  const present = overlays.filter(
    (overlay): overlay is CatalogOverlay => !!overlay,
  );
  const group = <G extends CatalogGroup>(name: G) =>
    foldGroup(
      catalogBase[name],
      present.map(
        (overlay) => overlay[name] as Record<string, GroupEntry<G> | null>,
      ),
    );

  let sectionOrder: string[] | undefined;
  for (const overlay of present) {
    if (overlay.sectionOrder) sectionOrder = overlay.sectionOrder;
  }

  const sections = orderSections([...group("sections").values()], sectionOrder);
  return {
    items: [...group("items").values()].sort(byId),
    bonuses: [...group("bonuses").values()].sort(byId),
    sectionPresets: [...group("sectionPresets").values()].sort(byId),
    slots: layoutSlots([...group("slots").values()], sections),
    sections,
    filters: [...group("filters").values()].sort(byId),
    tags: [...group("tags").values()].sort(byId),
  };
}

/** A db the engine accepts, built from the composed catalog. */
export function makeDb(
  overlays: readonly (CatalogOverlay | null | undefined)[] = [],
) {
  const { items, bonuses, sectionPresets, slots, sections, filters, tags } =
    compose(overlays);
  return db.build(
    items,
    bonuses,
    NW_SCHEMA,
    { sections, slots, presets: sectionPresets },
    filters,
    tags,
  );
}

// --- editing (pure: every helper returns a new overlay) ---------------------------------

const clone = (overlay: CatalogOverlay): CatalogOverlay => ({
  items: { ...overlay.items },
  bonuses: { ...overlay.bonuses },
  sectionPresets: { ...overlay.sectionPresets },
  slots: { ...overlay.slots },
  sections: { ...overlay.sections },
  filters: { ...overlay.filters },
  tags: { ...overlay.tags },
  ...(overlay.sectionOrder ? { sectionOrder: [...overlay.sectionOrder] } : {}),
});

const inBase = (group: CatalogGroup, key: string) =>
  base()[group].some((entry) => entry.id === key);

/** Overlay entries in any group, tombstones excluded. */
export function entryCount(overlay: CatalogOverlay): number {
  let count = 0;
  for (const group of GROUPS) {
    for (const value of Object.values(overlay[group] ?? {})) {
      if (value !== null) count += 1;
    }
  }
  return count;
}

/** Everything the overlay says: entries, tombstones and a section reorder. */
export function changedCount(overlay: CatalogOverlay): number {
  let count = overlay.sectionOrder ? 1 : 0;
  for (const group of GROUPS) count += Object.keys(overlay[group] ?? {}).length;
  return count;
}

/** Save an entry under its id. Ids are frozen at creation (`nextId`, below) and never
 * user-edited afterwards, so the key an entry is saved under never changes across its
 * lifetime. */
export function upsert(
  overlay: CatalogOverlay,
  group: CatalogGroup,
  key: string,
  value: CatalogEntry,
) {
  const next = clone(overlay);
  (next[group] as Record<string, CatalogEntry | null>)[key] = value;
  return next;
}

const slugify = (text: string) =>
  String(text)
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");

/**
 * A stable id for a brand-new item or bonus, derived from its name at the moment of first
 * save and never regenerated afterwards (see `Item.id`'s own comment on why). Disambiguates
 * against `existingIds` (every id already in use) by appending `-2`, `-3`, ... so two entries
 * whose names happen to slugify the same still get distinct ids with no user action needed.
 */
export function nextId(
  name: string,
  existingIds: string[],
  fallback = "item",
): string {
  const base = slugify(name) || fallback;
  const taken = new Set(existingIds);
  if (!taken.has(base)) return base;
  let n = 2;
  while (taken.has(`${base}-${n}`)) n += 1;
  return `${base}-${n}`;
}

/** The stem a new slot's id uses when its label slugifies to nothing, as for a separator. */
const SLOT_ID_FALLBACK: Record<Slot["type"], string> = {
  build_parameter: "param",
  item_picker: "slot",
  item_picker_list: "list",
  point_assignment: "points",
  separator: "sep",
  text: "text",
};

/**
 * A new slot's id, namespaced by its section (`options.magnitude`, `gear.head`) and
 * disambiguated against the full prefixed form.
 */
export function nextSlotId(
  section: string,
  label: string,
  existingIds: string[],
  type: Slot["type"] = "build_parameter",
): string {
  const prefix = section ? `${section}.` : "";
  const stem = slugify(label) || SLOT_ID_FALLBACK[type];
  const taken = new Set(existingIds);
  if (!taken.has(`${prefix}${stem}`)) return `${prefix}${stem}`;
  let n = 2;
  while (taken.has(`${prefix}${stem}-${n}`)) n += 1;
  return `${prefix}${stem}-${n}`;
}

/**
 * A new filter's id, in snake_case like the shipped ones (`insignia_bonus`). Runs of
 * characters outside `[a-z0-9_]` become one `_`, and the disambiguating suffix uses `_` too.
 */
export function nextFilterId(name: string, existingIds: string[]): string {
  const stem =
    String(name)
      .toLowerCase()
      .trim()
      .replace(/[^a-z0-9_]+/g, "_")
      .replace(/^_+|_+$/g, "") || "filter";
  const taken = new Set(existingIds);
  if (!taken.has(stem)) return stem;
  let n = 2;
  while (taken.has(`${stem}_${n}`)) n += 1;
  return `${stem}_${n}`;
}

/** Hide a base entry, or drop an added one outright. */
export function remove(
  overlay: CatalogOverlay,
  group: CatalogGroup,
  key: string,
) {
  const next = clone(overlay);
  if (inBase(group, key)) next[group][key] = null;
  else delete next[group][key];
  return next;
}

/** Forget an override so the base entry shows through again. */
export function revert(
  overlay: CatalogOverlay,
  group: CatalogGroup,
  key: string,
) {
  const next = clone(overlay);
  delete next[group][key];
  return next;
}

/** The composed layout a move is resolved against. Slots must be authored, not resolved,
 *  since a moved slot is written back into the overlay as-is. */
export interface SlotLayout {
  sections: SlotSection[];
  slots: AuthoredSlot[];
}

/** `layout`'s members of `sectionId`, in render order. */
const membersOf = (layout: SlotLayout, sectionId: string) =>
  layout.slots
    .filter((slot) => slot.section === sectionId)
    .map((slot) => slot.id);

/** `ids` with `id` moved to `index` (clamped), counted after removing `id`. */
const withAt = (ids: string[], id: string, index: number) => {
  const rest = ids.filter((entry) => entry !== id);
  rest.splice(Math.max(0, Math.min(rest.length, index)), 0, id);
  return rest;
};

/**
 * Where `group` lands among `rest` (the members without it), given `index` counted after
 * removing only the moved slot, as `withAt` takes it. A nested slot stays among its siblings.
 * A top-level one never splits another parent from its children: landing inside a group
 * snaps to its start when moving up, else to its end.
 */
function groupIndex(
  slot: AuthoredSlot,
  group: string[],
  before: string[],
  rest: string[],
  index: number,
  byId: Map<string, AuthoredSlot>,
) {
  const from = before.indexOf(slot.id);
  const movingUp = from !== -1 && index < from;
  // The first member the slot ends up in front of, skipping its own group.
  const others = before.filter((id) => id !== slot.id);
  const anchor = others
    .slice(Math.max(0, index))
    .find((id) => !group.includes(id));
  const at = anchor === undefined ? rest.length : rest.indexOf(anchor);
  const parentOfId = (id: string) => {
    const entry = byId.get(id);
    return entry ? nestedParentId(entry, byId) : undefined;
  };
  const parentId = nestedParentId(slot, byId);
  if (parentId) {
    const first = rest.indexOf(parentId) + 1;
    let last = first;
    while (last < rest.length && parentOfId(rest[last]) === parentId) last += 1;
    return Math.max(first, Math.min(last, at));
  }
  const inside = at < rest.length ? parentOfId(rest[at]) : undefined;
  if (!inside) return at;
  if (movingUp) return rest.indexOf(inside);
  let end = at;
  while (end < rest.length && parentOfId(rest[end]) === inside) end += 1;
  return end;
}

/**
 * Put `slotId` at `index` among `toSection`'s members, writing the target section's full
 * `slotIds`, and for a cross-section move, the source section and the slot's new `section`.
 * A parent moves with its nested slots, and a nested slot only reorders among its siblings.
 * The slot id is kept, since build data is keyed by it. Unchanged when the slot or section is
 * not in `layout`, or the move is a no-op.
 */
export function moveSlot(
  overlay: CatalogOverlay,
  layout: SlotLayout,
  slotId: string,
  toSection: string,
  index: number,
): CatalogOverlay {
  const slot = layout.slots.find((entry) => entry.id === slotId);
  const target = layout.sections.find((section) => section.id === toSection);
  if (!slot || !target) return overlay;

  const byId = new Map(layout.slots.map((entry) => [entry.id, entry]));
  const crossSection = slot.section !== toSection;
  if (crossSection && nestedParentId(slot, byId)) return overlay;

  const children = layout.slots.filter(
    (entry) => nestedParentId(entry, byId) === slotId,
  );
  const group = [slotId, ...children.map((entry) => entry.id)];
  const before = membersOf(layout, toSection);
  const rest = before.filter((id) => !group.includes(id));
  const at = groupIndex(slot, group, before, rest, index, byId);
  const after = [...rest.slice(0, at), ...group, ...rest.slice(at)];
  if (!crossSection && deepEqual(before, after)) return overlay;

  let next = upsert(overlay, "sections", toSection, {
    ...target,
    slotIds: after,
  });
  if (crossSection) {
    const source = layout.sections.find(
      (section) => section.id === slot.section,
    );
    if (source) {
      next = upsert(next, "sections", source.id, {
        ...source,
        slotIds: membersOf(layout, source.id).filter(
          (id) => !group.includes(id),
        ),
      });
    }
    for (const entry of [slot, ...children])
      next = upsert(next, "slots", entry.id, { ...entry, section: toSection });
  }
  return next;
}

/** Put `sectionId` at `index`, writing the full `sectionOrder`. Unchanged when the section is
 *  not in `layout` or is already there. */
export function moveSection(
  overlay: CatalogOverlay,
  layout: SlotLayout,
  sectionId: string,
  index: number,
): CatalogOverlay {
  const before = layout.sections.map((section) => section.id);
  if (!before.includes(sectionId)) return overlay;
  const after = withAt(before, sectionId, index);
  if (deepEqual(before, after)) return overlay;
  return { ...clone(overlay), sectionOrder: after };
}

/** Drop every slot and preset belonging to `sectionId`, returning a new overlay. Offered as an
 *  option when deleting a section, like `unlinkBonus`. */
export function removeSectionMembers(
  overlay: CatalogOverlay,
  slots: AuthoredSlot[],
  presets: SectionPreset[],
  sectionId: string,
): CatalogOverlay {
  let next = overlay;
  for (const slot of slots) {
    if (slot.section === sectionId) next = remove(next, "slots", slot.id);
  }
  for (const preset of presets) {
    if (preset.section === sectionId)
      next = remove(next, "sectionPresets", preset.id);
  }
  return next;
}

/** Drop `bonusId` from every item that attaches it, returning a new overlay. Each changed item
 *  is written as an overlay entry, so a base item becomes an "edited" override while an added
 *  one keeps the rest of its fields. Used when deleting a bonus that is still attached, so the
 *  delete leaves no dangling references behind. */
export function unlinkBonus(
  overlay: CatalogOverlay,
  items: Item[],
  bonusId: string,
): CatalogOverlay {
  let next = overlay;
  for (const item of items) {
    const attachments = item.bonuses ?? [];
    if (!attachments.includes(bonusId)) continue;
    next = upsert(next, "items", item.id, {
      ...item,
      bonuses: attachments.filter((entry) => entry !== bonusId),
    });
  }
  return next;
}

export type EntryStatus = "base" | "added" | "edited" | "removed";

/** How an entry differs from what shipped, which drives the badges in the editor list. */
export function statusOf(
  overlay: CatalogOverlay | null | undefined,
  group: CatalogGroup,
  key: string,
): EntryStatus {
  const override = overlay?.[group]?.[key];
  const shipped = inBase(group, key);
  if (override === null) return "removed";
  if (override === undefined) return "base";
  return shipped ? "edited" : "added";
}

/** Every id `group` tombstones in `overlay`, the ids `statusOf` calls "removed". An editor
 *  entry list shows these alongside the group's present entries, so a deletion stays
 *  reversible from the list. */
export function tombstoneIds(
  overlay: CatalogOverlay,
  group: CatalogGroup,
): string[] {
  return Object.entries(overlay[group] ?? {})
    .filter(([, value]) => value === null)
    .map(([id]) => id);
}

// --- portable files (phase 7) -------------------------------------------------------------

/** The entries of `composed` absent from `shipped` or not deep-equal to it, keyed by their own
 *  `id`, which db.ts relies on when re-indexing. */
function divergent<T extends { id: string }>(
  composed: readonly T[],
  shipped: readonly T[],
): Record<string, T> {
  const byId = new Map(shipped.map((entry) => [entry.id, entry]));
  const out: Record<string, T> = {};
  for (const entry of composed) {
    const baseEntry = byId.get(entry.id);
    if (!baseEntry || !deepEqual(entry, baseEntry)) out[entry.id] = entry;
  }
  return out;
}

/** Everything in the composed catalog this build depends on that base does not already
 *  provide - what a download has to carry to resolve identically elsewhere. */
export function referencedOverlay(db: Db, build: Build): CatalogOverlay {
  const itemIds = new Set<string>();
  const bonusIds = new Set<string>();

  // Seed items from choices
  for (const id of Object.values(build.choices)) {
    if (id && id !== "-" && id !== "") itemIds.add(id);
  }

  // Both ends of a `replacedBy` travel: without the stored id the choice dangles on the other
  // side, without the replacement the offer points at nothing.
  for (const id of [...itemIds]) {
    const replacement = db.replacementFor(id);
    if (replacement) itemIds.add(replacement.id);
  }

  // Resolve items to find referenced bonus ids
  const visitedItems = new Set<string>();
  const stack = [...itemIds];
  while (stack.length > 0) {
    const id = stack.pop()!;
    if (visitedItems.has(id)) continue;
    visitedItems.add(id);
    const item = db.get(id);
    if (!item) continue;
    for (const bonusId of item.bonuses ?? []) bonusIds.add(bonusId);
  }

  // Follow bonus excludes transitively - bonuses can chain through excludes
  const visitedBonuses = new Set<string>();
  const bonusStack = [...bonusIds];
  while (bonusStack.length > 0) {
    const id = bonusStack.pop()!;
    if (visitedBonuses.has(id)) continue;
    visitedBonuses.add(id);
    const bonus = db.bonusById.get(id);
    if (!bonus) continue;
    for (const exId of bonus.excludes ?? []) {
      if (!visitedBonuses.has(exId)) bonusStack.push(exId);
    }
  }

  const catalogBase = base();
  const overlay = emptyOverlay();

  // Of the items and bonuses this build reaches, only the ones absent from base or not
  // deep-equal to it.
  const items: Item[] = [];
  for (const id of itemIds) {
    const item = db.get(id);
    if (item) items.push(item);
  }
  overlay.items = divergent(items, catalogBase.items);
  const bonuses: Bonus[] = [];
  for (const id of visitedBonuses) {
    const bonus = db.bonusById.get(id);
    if (bonus) bonuses.push(bonus);
  }
  overlay.bonuses = divergent(bonuses, catalogBase.bonuses);

  // Every slot, section, filter and tag that differs from base, used by this build or not:
  // the engine reads every slot's param, slots need their sections, picks need their
  // category's `defaultMaxCopies`, and conditions read tag labels. Authored slots, so derived options are never frozen in.
  //
  // Added/edited only. Removed entries don't travel, since "missing from the db" can't be
  // told apart from "never built from base" here.
  overlay.slots = divergent(db.authoredSlots, catalogBase.slots);
  overlay.sections = divergent(db.sections, catalogBase.sections);
  overlay.filters = divergent(db.filters, catalogBase.filters);
  overlay.tags = divergent(db.tags, catalogBase.tags);

  // The section order travels only when it differs from `compose`'s default order.
  const composedOrder = db.sections.map((section) => section.id);
  const present = new Set(composedOrder);
  const baseOrder = catalogBase.sections
    .map((section) => section.id)
    .filter((id) => present.has(id));
  const natural = [
    ...baseOrder,
    ...composedOrder.filter((id) => !baseOrder.includes(id)),
  ];
  if (!deepEqual(composedOrder, natural)) overlay.sectionOrder = composedOrder;

  return overlay;
}

export { inBase };

// --- validation --------------------------------------------------------------------------

const CONDITION_KEYS = new Set([
  "toggle",
  "role",
  "class",
  "damageType",
  "duration",
  "enemies",
  "bonusOccurrences",
  "equipped",
  "param",
  "input",
  "formula",
  "all",
  "any",
  "not",
]);

// Every non-stat key an item may legitimately carry. Anything else is a typo, and a
// misspelled stat (`sevrity: 5000`) is invisible otherwise -- it simply never applies.
const ITEM_FIELDS = new Set([
  "id",
  "name",
  "filter",
  "quality",
  "tags",
  "maxCopies",
  "allowedClass",
  "dynamicStats",
  "inlineRepetition",
  "bonuses",
  "shortDescription",
  "longDescription",
  "gameIds",
  "defaultParams",
  "publishes",
  "hideFromPicker",
  "replacedBy",
  "insigniaSlots",
  "insigniaShape",
  "preferredVariant",
  "insigniaRecipe",
]);

const SHAPES = new Set<string>(INSIGNIA_SHAPES);
const isShape = (value: unknown) =>
  typeof value === "string" && SHAPES.has(value);

// A `param` condition addressing one of these paths duplicates a dedicated leaf that already
// exists for it -- not wrong (conditions.ts happily evaluates either), but worth steering
// authors toward the leaf that reads better and is what every shipped bonus already uses.
const DEDICATED_LEAF_FOR_PATH: Record<string, string> = {
  role: "role",
  class: "class",
  damageType: "damageType",
  duration: "duration",
  enemies: "enemies",
};

function checkParamCondition(
  spec: ParamCondition | undefined,
  path: string,
  report: (level: "error" | "warn", message: string) => void,
  paramSlots: Map<string, Authored<BuildParameterSlot>>,
) {
  if (!spec || typeof spec !== "object" || !spec.key) {
    report("error", `${path}: param condition has no "key"`);
    return;
  }

  const dedicated =
    DEDICATED_LEAF_FOR_PATH[spec.key] ??
    (spec.key.startsWith("toggles.") ? "toggle" : null);
  if (dedicated) {
    report(
      "warn",
      `${path}: param "${spec.key}" has a dedicated "${dedicated}" condition; prefer that`,
    );
  }

  const slot = paramSlots.get(spec.key);
  if (!slot) {
    // conditions.ts's param leaf fails closed on an unresolvable key, same as an unknown
    // condition key -- the bonus would silently never apply.
    report(
      "error",
      `${path}: param "${spec.key}" is not a build_parameter's path; the condition can never be active`,
    );
    return;
  }

  if (slot.sharedInput) {
    report(
      "error",
      `${path}: param "${spec.key}" is a shared input; declare it in the bonus's inputs and read it with an "input" condition`,
    );
    return;
  }

  const numeric = slot.paramType === "number" || slot.paramType === "percent";
  if (
    numeric &&
    spec.atLeast === undefined &&
    spec.below === undefined &&
    spec.exactly === undefined
  ) {
    report(
      "error",
      `${path}: param "${spec.key}" is a number; use atLeast/below/exactly`,
    );
  } else if (slot.paramType === "boolean" && spec.is === undefined) {
    report("error", `${path}: param "${spec.key}" is a boolean; use "is"`);
  } else if (slot.paramType === "list" && spec.equals === undefined) {
    report("error", `${path}: param "${spec.key}" is a list; use "equals"`);
  }

  if (slot.paramType === "list" && spec.equals !== undefined) {
    for (const value of Array.isArray(spec.equals)
      ? spec.equals
      : [spec.equals]) {
      if (!isListValue(slot, value)) {
        report(
          "error",
          `${path}: param "${spec.key}" equals "${value}", which is not one of its declared options`,
        );
      }
    }
  }
}

function checkInputCondition(
  spec: InputCondition | undefined,
  path: string,
  report: (level: "error" | "warn", message: string) => void,
  inputs: Record<string, InputDef>,
) {
  if (!spec || typeof spec !== "object" || !spec.key) {
    report("error", `${path}: input condition has no "key"`);
    return;
  }
  const def = Object.hasOwn(inputs, spec.key) ? inputs[spec.key] : null;
  if (!def) {
    report(
      "error",
      `${path}: input "${spec.key}" is not declared by this bonus; the condition can never be active`,
    );
    return;
  }
  const ranged =
    spec.atLeast !== undefined ||
    spec.below !== undefined ||
    spec.exactly !== undefined;
  if (def.type === "boolean" && (spec.is === undefined || ranged))
    report("error", `${path}: input "${spec.key}" is a boolean; use "is"`);
  else if (def.type !== "boolean" && (!ranged || spec.is !== undefined))
    report(
      "error",
      `${path}: input "${spec.key}" is a number; use atLeast/below/exactly`,
    );
}

function checkConditions(
  when: ConditionWhen | undefined,
  path: string,
  report: (level: "error" | "warn", message: string) => void,
  paramSlots: Map<string, Authored<BuildParameterSlot>>,
  inputs: Record<string, InputDef> = {},
) {
  if (!when || typeof when !== "object") return;
  for (const [key, spec] of Object.entries(when)) {
    if (!CONDITION_KEYS.has(key)) {
      // conditions.ts fails closed on an unknown key, so this would silently never apply.
      report(
        "error",
        `${path}: unknown condition "${key}"; the bonus can never be active`,
      );
      continue;
    }
    if (key === "all" || key === "any") {
      if (Array.isArray(spec))
        spec.forEach((sub) =>
          checkConditions(sub, path, report, paramSlots, inputs),
        );
      else report("error", `${path}: "${key}" must be a list`);
    } else if (key === "not") {
      checkConditions(spec as ConditionWhen, path, report, paramSlots, inputs);
    } else if (key === "param") {
      checkParamCondition(spec as ParamCondition, path, report, paramSlots);
    } else if (key === "input") {
      checkInputCondition(spec as InputCondition, path, report, inputs);
    } else if (key === "equipped") {
      const s = spec as { tag?: unknown; item?: unknown } | null;
      // conditions.ts reads only `tag` then, so the item would be ignored without a trace.
      if (s && typeof s === "object" && s.tag != null && s.item != null)
        report(
          "error",
          `${path}: equipped condition sets both "tag" and "item"; it matches one of them`,
        );
    } else if (key === "formula") {
      // The formula itself is checked with the bonus's other formula sites.
      const s = spec as FormulaCondition;
      if (
        s &&
        typeof s === "object" &&
        s.atLeast === undefined &&
        s.below === undefined &&
        s.exactly === undefined
      )
        report(
          "error",
          `${path}: formula condition needs atLeast/below/exactly`,
        );
    }
  }
}

// BuildContext's own field names (types.ts). A path colliding with one of these would corrupt
// engine state on write: a bare "forte"/"toggles" replaces the whole object, and a path nested
// under a scalar field ("class.tier") overwrites that scalar with an object.
const CONTEXT_SCALAR_KEYS = new Set([
  "class",
  "role",
  "damageType",
  "duration",
  "enemies",
  "magnitude",
  "m32Forte",
]);
const CONTEXT_CONTAINER_KEYS = new Set(["forte", "toggles"]);

// Param paths the engine reads directly off `BuildContext`, each with the reader that needs
// it. Without a `build_parameter` slot at the path, the value cannot be changed.
const ENGINE_PARAM_PATHS: Record<string, string> = {
  role: "the engine picks the role's stat weights from it",
  damageType: "the engine picks physical or magical damage from it",
  duration: "duration conditions read it",
  enemies: "enemy-count conditions read it",
  magnitude: "the engine scales damage by it",
  m32Forte: "the engine picks how forte contributes from it",
  "forte.primary": "the engine splits forte by it",
  "forte.secondaryA": "the engine splits forte by it",
  "forte.secondaryB": "the engine splits forte by it",
};

function shadowsBuildContext(path: string): boolean {
  const [head, ...rest] = path.split(".");
  return rest.length === 0
    ? CONTEXT_CONTAINER_KEYS.has(head)
    : CONTEXT_SCALAR_KEYS.has(head);
}

/** Every param path a condition reads, flattened out of its combinators: the `param` leaf's
 * `key` plus the dedicated leaves that are really a param under another name. */
function conditionPaths(when: ConditionWhen | undefined, out: Set<string>) {
  if (!when || typeof when !== "object") return;
  for (const [key, spec] of Object.entries(when)) {
    if (key === "all" || key === "any") {
      if (Array.isArray(spec))
        for (const sub of spec) conditionPaths(sub as ConditionWhen, out);
    } else if (key === "not") {
      conditionPaths(spec as ConditionWhen, out);
    } else if (key === "param") {
      const paramKey = (spec as ParamCondition)?.key;
      if (paramKey) out.add(paramKey);
    } else if (key === "toggle") {
      for (const name of Array.isArray(spec) ? spec : [spec])
        out.add(`toggles.${name}`);
    } else if (DEDICATED_LEAF_FOR_PATH[key] === key) {
      // `role`/`class`/`damageType`/`duration`/`enemies`: leaves whose name *is* the path they
      // read, so the key doubles as the param path. The `toggle` leaf above is the one that
      // isn't, hence its own branch.
      out.add(key);
    }
  }
}

/** Every input name a `when`'s input leaves read, flattened out of its combinators. */
function inputNames(when: ConditionWhen | undefined, out: Set<string>) {
  if (!when || typeof when !== "object") return;
  if (when.input?.key) out.add(when.input.key);
  for (const sub of [...(when.all ?? []), ...(when.any ?? [])])
    inputNames(sub, out);
  inputNames(when.not, out);
}

const INPUT_TYPES = new Set(["boolean", "number", "percent"]);
const NUMBER_CONTROLS = new Set(["stepper", "field"]);

/** A declared `control` is a known one, and a stepper has a bounded number to step. Shared by
 *  bonus inputs and build parameters. */
function controlProblem(
  value: { type: string; min?: number; max?: number; control?: unknown },
  label: string,
): string | null {
  if (value.control === undefined) return null;
  if (!NUMBER_CONTROLS.has(value.control as string))
    return `${label}: control must be "stepper" or "field"`;
  if (value.control === "stepper" && !canStep(value))
    return `${label}: a stepper needs a number with both min and max`;
  return null;
}
const INPUT_NAME = /^[a-zA-Z_]\w*$/;

/** A bonus's input declarations: a valid name and type, a boolean default on a boolean, and
 *  bounds on a number or percent. A reference names a shared input and nothing else. */
function checkInputDefs(
  inputs: Record<string, InputDecl>,
  paramSlotsById: ReadonlyMap<string, Authored<BuildParameterSlot>>,
  report: (level: "error" | "warn", message: string) => void,
) {
  for (const [name, def] of Object.entries(inputs)) {
    const label = `input "${name}"`;
    if (!INPUT_NAME.test(name))
      report(
        "error",
        `${label}: a name is a letter or _ then letters, digits or _`,
      );
    if (isSharedRef(def)) {
      const problem = sharedRefProblem(def, paramSlotsById);
      if (problem) report("error", `${label}: ${problem}`);
      continue;
    }
    if (!def || typeof def !== "object" || !INPUT_TYPES.has(def.type)) {
      report("error", `${label}: type must be boolean, number or percent`);
      continue;
    }
    const control = controlProblem(def, label);
    if (control) report("error", control);
    if (def.valueLabels !== undefined)
      report(
        "error",
        `${label}: value labels belong on a shared input's slot, not a bonus's own input`,
      );
    if (def.type === "boolean") {
      if (typeof def.default !== "boolean")
        report("error", `${label}: a boolean's default is true or false`);
      continue;
    }
    const problem = checkBounds(
      { min: def.min, max: def.max, default: def.default },
      label,
    );
    if (problem) report("error", problem);
  }
}

/** What is wrong with a reference to a shared input, or null. */
function sharedRefProblem(
  ref: SharedInputRef,
  paramSlotsById: ReadonlyMap<string, Authored<BuildParameterSlot>>,
): string | null {
  const extra = Object.keys(ref).filter((key) => key !== "shared");
  if (extra.length)
    return `a reference to a shared input takes no other field (${extra.join(", ")})`;
  if (typeof ref.shared !== "string" || !ref.shared)
    return `"shared" names a shared input's slot id`;
  const slot = paramSlotsById.get(ref.shared);
  if (!slot) return `"${ref.shared}" is not a build_parameter slot`;
  if (!slot.sharedInput)
    return `"${ref.shared}" is not a shared input; flag the slot with sharedInput`;
  return null;
}

/** One formula site: its shape, its text, and every id, path and input it reads. Input names
 *  it reads (`$name` in `scope`) are added to `readInputs`. */
function checkFormulaSite(
  site: FormulaSite,
  bonus: WithInputDefs<Bonus>,
  scope: NamedScope,
  vocabulary: FormulaVocabulary,
  report: (level: "error" | "warn", message: string) => void,
  readInputs: Set<string>,
) {
  const { ref, where } = site;
  if (!ref || typeof ref !== "object" || typeof ref.formula !== "string") {
    report("error", `${where}: needs a "formula" string`);
    return;
  }
  if (
    ref.label !== undefined &&
    (typeof ref.label !== "string" || !ref.label.trim())
  )
    report("error", `${where}: label must be a non-empty string`);

  for (const issue of lintFormula(ref.formula, bonus, vocabulary))
    report(
      issue.level,
      issue.syntax
        ? `${where}: ${issue.message} (column ${issue.start + 1} of "${ref.formula}")`
        : `${where}: ${issue.message}`,
    );
  for (const name of splitNamed(parseFormula(ref.formula).reads, scope).inputs)
    readInputs.add(name);
}

/** Every formula `bonus` declares or uses, plus reference cycles among its named formulas and
 *  names it declares both as a formula and as an input. */
function checkBonusFormulas(
  bonus: WithInputDefs<Bonus>,
  vocabulary: FormulaVocabulary,
  report: (level: "error" | "warn", message: string) => void,
  readInputs: Set<string>,
) {
  const named = bonus.formulas ?? {};
  for (const name of Object.keys(named)) {
    if (!isFormulaName(name))
      report(
        "error",
        `formula "${name}": a name is a letter or _ then letters, digits or _`,
      );
  }
  for (const name of inputFormulaClashes(bonus))
    report(
      "error",
      `formula "${name}": "$${name}" is also an input of this bonus; rename the formula`,
    );
  for (const cycle of namedCycles(named))
    report(
      "error",
      `formulas refer to each other in a loop: ${cycle.map((name) => `$${name}`).join(" → ")}`,
    );
  const scope = ownerScope(bonus);
  for (const site of formulaSites(bonus))
    checkFormulaSite(site, bonus, scope, vocabulary, report, readInputs);
}

/** A grant's tier ladder and the fields that shape how it is scaled or counted. */
function checkGrantShape(
  grant: Grant,
  label: string,
  bonus: WithInputDefs<Bonus>,
  report: (level: "error" | "warn", message: string) => void,
) {
  const legacy = (grant as { scaledBy?: unknown }).scaledBy;
  if (legacy !== undefined)
    report(
      "error",
      `${label}: "scaledBy" is not read; use "scale": { "formula": ${JSON.stringify(scalerFormula(String(legacy)))} }`,
    );
  if (grant.tierBy && !grant.tiers)
    report("warn", `${label}: tierBy does nothing without tiers`);

  if (grant.tiers) {
    const seen = new Set<number>();
    grant.tiers.forEach((tier, index) => {
      if (typeof tier.atLeast !== "number" || !Number.isFinite(tier.atLeast)) {
        report(
          "error",
          `${label} tier ${index + 1}: needs a numeric "atLeast" (a tier is { atLeast, stats }); the tier never applies`,
        );
        return;
      }
      if (seen.has(tier.atLeast))
        report(
          "error",
          `${label}: two tiers start at ${tier.atLeast}; only one can apply`,
        );
      seen.add(tier.atLeast);
    });
    const lowest = Math.min(...seen);
    if (!grant.tierBy && seen.size && lowest > 1)
      report(
        "warn",
        `${label}: the lowest tier starts at ${lowest} occurrences, so fewer grant nothing`,
      );
  }

  const perSource =
    grant.scale && perSourceScaleWarning(grant.scale.formula, bonus);
  if (perSource) report("warn", `${label}: ${perSource}`);

  const steps = grant.scale?.steps;
  if (steps !== undefined) {
    if (grant.tiers || grant.variants || grant.problem)
      report(
        "warn",
        `${label}: scale steps lay out a flat payload; this grant shows none`,
      );
    const problem = stepsProblem(steps, grant.scale!.formula, bonus);
    const range = problem ? null : stepsRangeWarning(steps, bonus);
    if (problem) report("error", `${label}: ${problem}`);
    if (range) report("warn", `${label}: ${range}`);
  }
}

/** Every bonus id a `when`'s occurrence leaves name, flattened out of its combinators. */
function occurrenceTargets(when: ConditionWhen | undefined, out: string[]) {
  if (!when || typeof when !== "object") return;
  const named = when.bonusOccurrences?.bonus;
  if (named !== undefined) out.push(named);
  for (const sub of [...(when.all ?? []), ...(when.any ?? [])])
    occurrenceTargets(sub, out);
  occurrenceTargets(when.not, out);
}

/**
 * Lint every `build_parameter` slot's `path` (empty, duplicated -- two slots silently fighting
 * over one value -- or shadowing a `BuildContext` field outright), every `point_assignment`
 * slot's `filter`, and every `item_picker` slot's `filter`/`tags` selector. Standalone from
 * `validate()` below since it needs only the slot list, not a composed catalog.
 */
/** The load check every bounded declaration shares: `min`, `max` and `default` are finite
 * numbers and `min <= default <= max`. Returns the problem, labeled with `label`, or null. */
export function checkBounds(
  config: { min: unknown; max: unknown; default: unknown },
  label: string,
): string | null {
  const { min, max, default: def } = config;
  if (
    typeof min !== "number" ||
    typeof max !== "number" ||
    typeof def !== "number" ||
    ![min, max, def].every(Number.isFinite)
  )
    return `${label} has a non-numeric min/max/default`;
  if (min > max || def < min || def > max)
    return outOfRangeErrorMessage(`${label} default`, def, min, max);
  return null;
}

export function validateSlots(slots: AuthoredSlot[]): LintFinding[] {
  const findings: LintFinding[] = [];
  const seenPaths = new Map<string, string>();
  for (const slot of slots) {
    // Read off the raw object: the other variants do not declare the field, which is how a
    // file can still arrive carrying it.
    if (
      (slot as { toggleable?: unknown }).toggleable !== undefined &&
      slot.type !== "item_picker" &&
      slot.type !== "item_picker_list"
    ) {
      findings.push({
        level: "error",
        kind: "item",
        message: `${slot.id}: toggleable is only meaningful on an item_picker or item_picker_list, this is a ${slot.type}`,
      });
    }
    if (
      (slot as { rowLabel?: unknown }).rowLabel !== undefined &&
      !ROW_LABEL_TYPES.includes(slot.type)
    ) {
      findings.push({
        level: "error",
        kind: "item",
        message: `${slot.id}: rowLabel is only meaningful on a row slot, this is a ${slot.type}`,
      });
    }
    if (slot.type === "point_assignment") {
      if (!slot.filter) {
        findings.push({
          level: "error",
          kind: "item",
          message: `${slot.id}: point_assignment slot has no filter`,
        });
      }
      continue;
    }
    if (slot.type === "item_picker" || slot.type === "item_picker_list") {
      const hasFilter = !!slot.filter;
      const hasTags = !!slot.tags?.length;
      if (!hasFilter && !hasTags) {
        findings.push({
          level: "error",
          kind: "item",
          message: `${slot.id}: ${slot.type} slot has neither a filter nor tags`,
        });
      } else if (hasFilter && hasTags) {
        findings.push({
          level: "error",
          kind: "item",
          message: `${slot.id}: ${slot.type} slot has both a filter and tags; pick one, resolving both is ambiguous`,
        });
      }
      if (slot.type === "item_picker_list") {
        const rows = slot.defaultRows;
        if (rows !== undefined && (!Number.isInteger(rows) || rows < 0)) {
          findings.push({
            level: "error",
            kind: "item",
            message: `${slot.id}: defaultRows must be a whole number of rows, got ${rows}`,
          });
        }
        continue;
      }
      // With no `default` the only state `disallowEmpty` forbids is the one every fresh build
      // starts in.
      if (slot.disallowEmpty && !slot.default) {
        findings.push({
          level: "error",
          kind: "item",
          message: `${slot.id}: disallowEmpty needs a default; without one every fresh build starts in the state it forbids`,
        });
      }
      continue;
    }
    if (slot.type !== "build_parameter") continue;
    if (!slot.path) {
      findings.push({
        level: "error",
        message: `${slot.id}: build_parameter slot has no path`,
        kind: "item",
      });
      continue;
    }
    const owner = seenPaths.get(slot.path);
    if (owner) {
      findings.push({
        level: "error",
        kind: "item",
        message: `${slot.id}: path "${slot.path}" duplicates ${owner}'s; they would silently share one value`,
      });
    } else {
      seenPaths.set(slot.path, slot.id);
    }
    if (shadowsBuildContext(slot.path)) {
      findings.push({
        level: "error",
        kind: "item",
        message: `${slot.id}: path "${slot.path}" shadows a BuildContext field`,
      });
    }
    if (slot.optionsFrom) {
      if (slot.paramType !== "list") {
        findings.push({
          level: "error",
          kind: "slot",
          name: slot.id,
          message: `${slot.id}: optionsFrom is only meaningful on a list param; this is a ${slot.paramType}`,
        });
      }
      if (slot.options) {
        findings.push({
          level: "error",
          kind: "slot",
          name: slot.id,
          message: `${slot.id}: has both options and optionsFrom; pick one, resolving both is ambiguous`,
        });
      }
      // Same "exactly one selector" rule `item_picker` has: a slot
      // resolves its candidates one way or the other, never both.
      const hasFilter = !!slot.optionsFrom.filter;
      const hasTags = !!slot.optionsFrom.tags?.length;
      if (!hasFilter && !hasTags) {
        findings.push({
          level: "error",
          kind: "slot",
          name: slot.id,
          message: `${slot.id}: optionsFrom has neither a filter nor tags`,
        });
      } else if (hasFilter && hasTags) {
        findings.push({
          level: "error",
          kind: "slot",
          name: slot.id,
          message: `${slot.id}: optionsFrom has both a filter and tags; pick one, resolving both is ambiguous`,
        });
      }
    }
    if (slot.paramType === "list") {
      if (slot.options?.some((option) => option.value === "")) {
        findings.push({
          level: "error",
          kind: "slot",
          name: slot.id,
          message: `${slot.id}: has an option with an empty value; set allowEmpty instead, the picker draws its own empty row`,
        });
      }
      // Same rule as an item picker's `disallowEmpty`: a fresh build starts on the default.
      if (!slot.allowEmpty && !slot.default) {
        findings.push({
          level: "error",
          kind: "slot",
          name: slot.id,
          message: `${slot.id}: a list param without allowEmpty needs a default; without one every fresh build starts empty`,
        });
      }
    }
    const control = controlProblem({ ...slot, type: slot.paramType }, slot.id);
    if (control)
      findings.push({
        level: "error",
        kind: "slot",
        name: slot.id,
        message: control,
      });
    if (slot.scaler) {
      // A scaler's value becomes a multiplier, so only a numeric param can carry one; an
      // unknown `mode` would silently resolve as `absolute` in bonus.ts.
      if (slot.paramType !== "number" && slot.paramType !== "percent") {
        findings.push({
          level: "error",
          kind: "slot",
          name: slot.id,
          message: `${slot.id}: scaler is only meaningful on a number or percent param; this is a ${slot.paramType}`,
        });
      }
      const mode: unknown = slot.scaler.mode;
      if (mode !== "relative" && mode !== "absolute") {
        findings.push({
          level: "error",
          kind: "slot",
          name: slot.id,
          message: `${slot.id}: scaler mode must be "relative" or "absolute", got ${JSON.stringify(mode)}`,
        });
      }
    }
    if (slot.valueLabels !== undefined) {
      const problem = valueLabelsProblem(slot);
      if (problem)
        findings.push({
          level: "error",
          kind: "slot",
          name: slot.id,
          message: `${slot.id}: ${problem}`,
        });
    }
    if (slot.sharedInput)
      for (const problem of sharedInputSlotProblems(slot))
        findings.push({
          level: "error",
          kind: "slot",
          name: slot.id,
          message: `${slot.id}: ${problem}`,
        });
  }
  return findings;
}

/** What is wrong with a parameter's `valueLabels`, or null. Each key is a whole number
 *  within the bounds, as only those can be stepped to or picked. */
function valueLabelsProblem(slot: Authored<BuildParameterSlot>): string | null {
  if (slot.paramType !== "number")
    return "value labels are for a number parameter";
  const labels: unknown = slot.valueLabels;
  if (!labels || typeof labels !== "object" || Array.isArray(labels))
    return "value labels map values to labels";
  for (const [key, text] of Object.entries(labels)) {
    const value = Number(key);
    if (!Number.isInteger(value) || String(value) !== key)
      return `value label "${key}" is not a whole number`;
    if (
      (slot.min !== undefined && value < slot.min) ||
      (slot.max !== undefined && value > slot.max)
    )
      return `value label "${key}" is outside the bounds`;
    if (typeof text !== "string" || !text.trim())
      return `value label "${key}" is empty`;
  }
  return null;
}

/** What a `sharedInput` slot cannot carry. Its value is read only through the bonus inputs
 *  referencing it, and its row sits in the Shared inputs section, so it has no scaler and no
 *  reader of its own. */
function sharedInputSlotProblems(slot: Authored<BuildParameterSlot>): string[] {
  const out: string[] = [];
  if (!slot.label?.trim())
    out.push(
      "a shared input needs a label, or its row and every reader's control read as its id",
    );
  if (slot.quick)
    out.push(
      "a shared input has its row in the Shared inputs section, so it cannot be quick",
    );
  if (slot.scaler)
    out.push("a shared input is read through bonus inputs, not as a scaler");
  if (slot.paramType === "list" || slot.optionsFrom)
    out.push("a shared input is a boolean, number or percent");
  const engineRead =
    Object.hasOwn(ENGINE_PARAM_PATHS, slot.path) ||
    Object.hasOwn(DEDICATED_LEAF_FOR_PATH, slot.path) ||
    slot.path.startsWith("toggles.");
  if (engineRead)
    out.push(
      `path "${slot.path}" is read directly by the engine or a condition, not through bonus inputs`,
    );
  return out;
}

// The slot types a preset field may reference -- `validatePresets`' own check that e.g.
// `choices` only ever names an `item_picker` slot, not a `build_parameter` one wearing the
// wrong hat and silently doing nothing when applied. A list rather than one type because
// `assignments` addresses inline-repetition counts, which both instancing slot types carry.
const PRESET_FIELD_SLOT_TYPE = {
  params: ["build_parameter"],
  choices: ["item_picker"],
  values: ["item_picker"],
  assignments: ["point_assignment", "item_picker"],
} as const;

// The slot types `clears` can reset -- those that hold a build value, an `item_picker_list`
// included (naming the container resets every row it holds). A `separator`/`text` slot has
// nothing to clear, so naming one is an authoring mistake rather than a no-op.
const CLEARABLE_SLOT_TYPES: readonly Slot["type"][] = [
  "build_parameter",
  "item_picker",
  "item_picker_list",
  "point_assignment",
];

/** `slots` as a lookup that also answers for the row ids an `item_picker_list` expands into --
 *  db.ts's `slotFor`, for the validators, which have a slot list but no `Db`. */
function slotResolver(
  slots: AuthoredSlot[],
): (slotId: string) => AuthoredSlot | undefined {
  const byId = new Map(slots.map((slot) => [slot.id, slot]));
  return (slotId) => {
    const authored = byId.get(slotId);
    if (authored) return authored;
    const row = parseRowSlotId(slotId);
    const list = row ? byId.get(row.listId) : undefined;
    return list?.type === "item_picker_list"
      ? rowSlot(list, row!.index)
      : undefined;
  };
}

/**
 * Lint the layout. Errors for a slot whose section does not exist and for duplicate section
 * ids; warnings for stale ids in `slotIds`/`sectionOrder` (which `compose` ignores) and for
 * empty sections.
 */
export function validateSections(
  sections: SlotSection[],
  slots: AuthoredSlot[],
  sectionOrder?: readonly string[],
): LintFinding[] {
  const findings: LintFinding[] = [];
  const sectionIds = new Set<string>();
  const slotsById = new Map(slots.map((slot) => [slot.id, slot]));
  const memberCount = new Map<string, number>();
  for (const slot of slots)
    memberCount.set(slot.section, (memberCount.get(slot.section) ?? 0) + 1);

  for (const section of sections) {
    if (sectionIds.has(section.id)) {
      findings.push({
        level: "error",
        kind: "section",
        name: section.id,
        message: `section "${section.id}" is defined more than once`,
      });
      continue;
    }
    sectionIds.add(section.id);
    if (!memberCount.get(section.id)) {
      findings.push({
        level: "warn",
        kind: "section",
        name: section.id,
        message: `section "${section.id}" has no slots`,
      });
    }
    for (const slotId of section.slotIds) {
      const slot = slotsById.get(slotId);
      if (!slot) {
        findings.push({
          level: "warn",
          kind: "section",
          name: section.id,
          message: `section "${section.id}" orders "${slotId}", which is not a slot; the entry is ignored`,
        });
      } else if (slot.section !== section.id) {
        findings.push({
          level: "warn",
          kind: "section",
          name: section.id,
          message: `section "${section.id}" orders "${slotId}", which belongs to section "${slot.section}"; the entry is ignored`,
        });
      }
    }
  }

  for (const slot of slots) {
    if (sectionIds.has(slot.section)) continue;
    findings.push({
      level: "error",
      kind: "slot",
      name: slot.id,
      message: `${slot.id}: section "${slot.section}" does not exist, so the slot is never shown`,
    });
  }

  for (const sectionId of sectionOrder ?? []) {
    if (sectionIds.has(sectionId)) continue;
    findings.push({
      level: "warn",
      kind: "section",
      name: sectionId,
      message: `sectionOrder names "${sectionId}", which is not a section; the entry is ignored`,
    });
  }

  return findings;
}

/** What is wrong with `value` as `def`'s value, or null. */
function inputValueProblem(def: InputDef, value: unknown): string | null {
  if (def.type === "boolean")
    return typeof value === "boolean" ? null : "takes true or false";
  return typeof value === "number" && Number.isFinite(value)
    ? null
    : "takes a number";
}

/**
 * What is wrong with a `bonusValues` payload (a preset's, or a replacement's seeds) against the
 * catalog: a bonus that does not exist, a stat none of its grants make dynamic, an input it
 * does not declare, or a value that does not fit its input. Each would be dropped or misread
 * once written into a build.
 */
export function bonusValuesProblems(
  bonusValues: Record<string, BonusValues> | undefined,
  bonusById: ReadonlyMap<string, Bonus>,
): string[] {
  const out: string[] = [];
  for (const [bonusId, values] of Object.entries(bonusValues ?? {})) {
    const bonus = bonusById.get(bonusId);
    if (!bonus) {
      out.push(`bonusValues names "${bonusId}", which is not a bonus`);
      continue;
    }
    const stats = new Set(bonusStatConfigs(bonus).map((config) => config.stat));
    for (const stat of Object.keys(values.stat ?? {}))
      if (!stats.has(stat))
        out.push(
          `bonusValues "${bonusId}": "${stat}" is not one of its dynamic stats`,
        );
    for (const [name, value] of Object.entries(values.input ?? {})) {
      const def = bonus.inputs?.[name];
      const problem = !def
        ? "is not an input of it"
        : isSharedRef(def)
          ? "is a shared input, stored on the build rather than the bonus"
          : inputValueProblem(def, value);
      if (problem)
        out.push(`bonusValues "${bonusId}": input "${name}" ${problem}`);
    }
  }
  return out;
}

/**
 * Lint every `SectionPreset`: duplicate ids, a missing section, and slot references that are
 * missing, belong to another section, or have the wrong type for their field. With `bonuses`,
 * its `bonusValues` too (`bonusValuesProblems`).
 */
export function validatePresets(
  presets: SectionPreset[],
  slots: AuthoredSlot[],
  sections: SlotSection[] = NW_SLOTS.sections ?? [],
  bonuses?: Bonus[],
): LintFinding[] {
  const bonusById = bonuses && new Map(bonuses.map((b) => [b.id, b]));
  const findings: LintFinding[] = [];
  const resolve = slotResolver(slots);
  const sectionIds = new Set(sections.map((section) => section.id));
  const seenIds = new Set<string>();

  for (const preset of presets) {
    if (!preset.id) {
      findings.push({
        level: "error",
        kind: "sectionPreset",
        message: `a preset in section "${preset.section}" has no id`,
      });
    } else if (seenIds.has(preset.id)) {
      findings.push({
        level: "error",
        kind: "sectionPreset",
        name: preset.id,
        message: `preset "${preset.id}" is defined more than once`,
      });
    } else {
      seenIds.add(preset.id);
    }

    if (!sectionIds.has(preset.section)) {
      findings.push({
        level: "error",
        kind: "sectionPreset",
        name: preset.id,
        message: `preset "${preset.id}": section "${preset.section}" does not exist`,
      });
    }

    for (const [field, expectedTypes] of Object.entries(
      PRESET_FIELD_SLOT_TYPE,
    ) as [keyof typeof PRESET_FIELD_SLOT_TYPE, readonly Slot["type"][]][]) {
      for (const slotId of Object.keys(
        preset[field as keyof typeof PRESET_FIELD_SLOT_TYPE] ?? {},
      )) {
        const slot = resolve(slotId);
        if (!slot) {
          findings.push({
            level: "error",
            kind: "sectionPreset",
            name: preset.id,
            message: `preset "${preset.id}": "${slotId}" (in ${field}) is not a known slot`,
          });
        } else if (!expectedTypes.includes(slot.type)) {
          findings.push({
            level: "error",
            kind: "sectionPreset",
            name: preset.id,
            message: `preset "${preset.id}": "${slotId}" is a ${slot.type} slot, but ${field} only applies to ${expectedTypes.map((type) => `a ${type}`).join(" or ")} slot`,
          });
        } else if (slot.section !== preset.section) {
          findings.push({
            level: "error",
            kind: "sectionPreset",
            name: preset.id,
            message: `preset "${preset.id}" (section "${preset.section}"): "${slotId}" belongs to section "${slot.section}"`,
          });
        } else if (isSharedInputSlot(slot)) {
          findings.push({
            level: "warn",
            kind: "sectionPreset",
            name: preset.id,
            message: `preset "${preset.id}": "${slotId}" is a shared input; applying the preset overwrites the value its readers share`,
          });
        }
      }
    }

    if (bonusById)
      for (const message of bonusValuesProblems(preset.bonusValues, bonusById))
        findings.push({
          level: "error",
          kind: "sectionPreset",
          name: preset.id,
          message: `preset "${preset.id}": ${message}`,
        });

    // `clears` is a bare list rather than a keyed map, and it accepts any of the three
    // value-holding slot types, so it can't ride the PRESET_FIELD_SLOT_TYPE loop above.
    for (const slotId of preset.clears ?? []) {
      const slot = resolve(slotId);
      if (!slot) {
        findings.push({
          level: "error",
          kind: "sectionPreset",
          name: preset.id,
          message: `preset "${preset.id}": "${slotId}" (in clears) is not a known slot`,
        });
      } else if (!CLEARABLE_SLOT_TYPES.includes(slot.type)) {
        findings.push({
          level: "error",
          kind: "sectionPreset",
          name: preset.id,
          message: `preset "${preset.id}": "${slotId}" is a ${slot.type} slot, which holds no value to clear`,
        });
      } else if (slot.section !== preset.section) {
        findings.push({
          level: "error",
          kind: "sectionPreset",
          name: preset.id,
          message: `preset "${preset.id}" (section "${preset.section}"): "${slotId}" belongs to section "${slot.section}"`,
        });
      }
    }
  }
  return findings;
}

/** The category of an item no slot is meant to pick, so "matches no slot" skips it. */
export const NO_CATEGORY = "no_category";

// Engine-coupled list params whose option set is fixed by data/schema.json, not by the slot.
// `schema.json` is not overlayable, so an option the schema does not know resolves through a
// silent fallback (`?? schema.roles.dps`, or a stat key the vector simply has no column for) --
// wrong numbers, no error. The `allowedClass` lint below is the same shape: validate authored
// values against the vocabulary that actually decides them.
const SCHEMA_BACKED_PARAM_PATHS: Record<string, "role" | "statKey"> = {
  role: "role",
  "forte.primary": "statKey",
  "forte.secondaryA": "statKey",
  "forte.secondaryB": "statKey",
};

/**
 * Every option an engine-coupled list param offers has to be a value `schema.json` knows --
 * a real `schema.roles` key, or a real `StatKey`. An empty option is `validateSlots`' to
 * report.
 */
export function validateParamSchema(
  slots: AuthoredSlot[],
  schema: Schema = NW_SCHEMA,
): LintFinding[] {
  const findings: LintFinding[] = [];
  const vocabulary = {
    role: new Set(Object.keys(schema.roles ?? {})),
    statKey: new Set(schema.statKeys ?? []),
  };
  for (const slot of slots) {
    if (slot.type !== "build_parameter" || slot.paramType !== "list") continue;
    const kind = SCHEMA_BACKED_PARAM_PATHS[slot.path];
    if (!kind) continue;
    for (const option of slot.options ?? []) {
      if (!option.value || vocabulary[kind].has(option.value)) continue;
      findings.push({
        level: "error",
        kind: "slot",
        name: slot.id,
        message:
          `${slot.id}: option "${option.value}" is not a ` +
          `${kind === "role" ? "role in schema.roles" : "stat key in schema.statKeys"}; ` +
          `the engine would fall back silently and compute the wrong numbers`,
      });
    }
  }
  return findings;
}

/**
 * A shipped `build_parameter` removed by an overlay, while a bonus still gates on its path.
 * conditions.ts's `param` leaf fails closed on a key it cannot resolve, so the bonus does not
 * error -- it just quietly stops applying, which is the hardest kind of data bug to notice.
 * A warning rather than an error: removing the param may well be the point, and the fix
 * (dropping the condition too) is the author's call.
 */
export function validateParamReaders(
  slots: AuthoredSlot[],
  bonuses: Bonus[],
): LintFinding[] {
  const livePaths = new Set(
    slots
      .filter((slot) => slot.type === "build_parameter")
      .map((slot) => slot.path),
  );
  const missing = new Map<string, string>(); // path -> the shipped slot id that had it
  for (const slot of base().slots) {
    if (slot.type !== "build_parameter") continue;
    if (!livePaths.has(slot.path)) missing.set(slot.path, slot.id);
  }
  if (!missing.size) return [];

  const findings: LintFinding[] = [];
  for (const bonus of bonuses) {
    const read = new Set<string>();
    for (const grant of bonus.grants ?? []) {
      conditionPaths(grant.when, read);
      // Only `when` carries a condition leaf, and a `problem` rides on its grant's own
      // `when`. Formulas report their own reads below.
      for (const variant of grant.variants ?? [])
        conditionPaths(variant.when, read);
    }
    for (const { ref } of formulaSites(bonus)) {
      if (typeof ref?.formula !== "string") continue;
      const { reads } = parseFormula(ref.formula);
      for (const path of [...reads.params, ...reads.scalers]) read.add(path);
    }
    for (const path of read) {
      const slotId = missing.get(path);
      if (!slotId) continue;
      findings.push({
        level: "warn",
        kind: "bonus",
        name: bonus.id,
        message:
          `reads parameter "${path}", but ${slotId} has been removed; the condition ` +
          `fails closed, so this bonus silently never applies`,
      });
    }
  }
  return findings;
}

/**
 * A bonus definition that no item attaches to can never grant anything, and the only symptom
 * is its absence in game.
 */
export function validateBonusAttachments(
  items: Item[],
  bonuses: Bonus[],
): LintFinding[] {
  const attached = new Set<string>();
  for (const item of items) {
    for (const bonusId of item.bonuses ?? []) attached.add(bonusId);
  }
  return bonuses
    .filter((bonus) => bonus.id && !attached.has(bonus.id))
    .map((bonus) => ({
      level: "warn" as const,
      kind: "bonus" as const,
      name: bonus.id,
      message: "not attached to any item",
    }));
}

/**
 * A bonus whose tiers count its own occurrences reads an inline-repeating carrier's count as a
 * rank. A second carrier would add to that rank, so a bonus carried both ways is flagged.
 */
export function validateRankTiers(
  items: Item[],
  bonuses: Bonus[],
): LintFinding[] {
  const carriers = new Map<string, Item[]>();
  for (const item of items) {
    for (const bonusId of item.bonuses ?? []) {
      const list = carriers.get(bonusId);
      if (list) list.push(item);
      else carriers.set(bonusId, [item]);
    }
  }
  return bonuses.flatMap((bonus) => {
    const countsSelf = (bonus.grants ?? []).some(
      (grant) => grant.tiers && !grant.tierBy,
    );
    const carried = carriers.get(bonus.id) ?? [];
    const ranked = carried.find((item) => item.inlineRepetition);
    if (!countsSelf || !ranked || carried.length < 2) return [];
    const others = carried.filter((item) => item !== ranked);
    return [
      {
        level: "warn" as const,
        kind: "bonus" as const,
        name: bonus.id,
        message: `tiers count this bonus's occurrences, which "${ranked.id}" sets by its repetitions, but "${others[0].id}" carries it too and adds to that count`,
      },
    ];
  });
}

/** Every leaf of a `when`, combinators flattened. */
function eachLeaf(
  when: ConditionWhen | undefined,
  visit: (key: string, spec: unknown) => void,
) {
  if (!when || typeof when !== "object") return;
  for (const [key, spec] of Object.entries(when)) {
    if (key === "all" || key === "any") {
      if (Array.isArray(spec))
        for (const sub of spec) eachLeaf(sub as ConditionWhen, visit);
    } else if (key === "not") eachLeaf(spec as ConditionWhen, visit);
    else visit(key, spec);
  }
}

/** Leaves `availableWhen` cannot use: they read a bonus's own scope, and a slot has none. */
export const BONUS_ONLY_LEAVES: Record<string, string> = {
  input: "an input belongs to a bonus",
  formula: "a formula needs a bonus's scope",
};

/** What `checkSlotAvailability` resolves references against. */
export interface AvailabilityRefs {
  items: Item[];
  bonuses: Bonus[];
  slots: AuthoredSlot[];
}

/** Whether `item` is one of `slot`'s candidates, resolved as `Db.forSlot` does. */
function offeredBy(
  slot: Authored<ItemPickerSlot> | Authored<ItemPickerListSlot>,
  item: Item,
) {
  return slot.tags?.length
    ? (item.tags ?? []).some((tag) => slot.tags!.includes(tag))
    : item.filter === slot.filter;
}

/**
 * The authoring errors in one slot's `availableWhen`: a slot type that cannot carry one, a
 * `default` that would refill a hidden slot, leaves that need a bonus scope, references to
 * nothing, and a condition the slot's own pick can meet.
 */
export function checkSlotAvailability(
  slot: AuthoredSlot,
  refs: AvailabilityRefs,
): string[] {
  const when = (slot as { availableWhen?: ConditionWhen }).availableWhen;
  if (!when) return [];
  if (slot.type !== "item_picker" && slot.type !== "item_picker_list")
    return [
      `${slot.id}: availableWhen is only meaningful on an item_picker or item_picker_list, this is a ${slot.type}`,
    ];

  const errors: string[] = [];
  if (slot.type === "item_picker" && slot.default)
    errors.push(
      `${slot.id}: a slot with availableWhen cannot have a default; it would refill the slot while hidden`,
    );

  const paramSlots = new Map<string, Authored<BuildParameterSlot>>();
  for (const other of refs.slots)
    if (other.type === "build_parameter") paramSlots.set(other.path, other);
  checkConditions(
    when,
    `${slot.id} availableWhen`,
    (level, message) => {
      if (level === "error") errors.push(message);
    },
    paramSlots,
  );

  const itemIds = new Set(refs.items.map((item) => item.id));
  const tags = new Set(refs.items.flatMap((item) => item.tags ?? []));
  const bonusIds = new Set(refs.bonuses.map((bonus) => bonus.id));

  eachLeaf(when, (key, spec) => {
    const reason = BONUS_ONLY_LEAVES[key];
    if (reason) {
      errors.push(
        `${slot.id}: availableWhen cannot use "${key}"; ${reason}, not to a slot`,
      );
      return;
    }
    if (key === "equipped") {
      const { tag, item } = (spec ?? {}) as { tag?: string; item?: string };
      if (tag != null && !tags.has(tag))
        errors.push(
          `${slot.id}: availableWhen reads tag "${tag}", which no item carries`,
        );
      if (tag == null && item != null && !itemIds.has(item))
        errors.push(
          `${slot.id}: availableWhen reads item "${item}", which does not exist`,
        );
    }
    if (key === "bonusOccurrences") {
      const bonus = (spec as { bonus?: string } | null)?.bonus;
      if (bonus == null) {
        errors.push(
          `${slot.id}: availableWhen's bonusOccurrences needs a "bonus"; a slot has no bonus of its own`,
        );
        return;
      }
      if (!bonusIds.has(bonus))
        errors.push(
          `${slot.id}: availableWhen reads bonus "${bonus}", which does not exist`,
        );
    }
  });
  if (metByPick(when, refs.items, slot))
    errors.push(
      `${slot.id}: availableWhen can be met by this slot's own pick; once cleared, the slot could never be filled again`,
    );
  return [...new Set(errors)];
}

/** Whether a pick in `slot` could meet an `equipped` or `bonusOccurrences` leaf of `when`. */
function metByPick(
  when: ConditionWhen,
  items: Item[],
  slot: Authored<ItemPickerSlot> | Authored<ItemPickerListSlot>,
): boolean {
  const own = items.filter((item) => offeredBy(slot, item));
  let met = false;
  eachLeaf(when, (key, spec) => {
    if (key === "equipped") {
      const { tag, item } = (spec ?? {}) as { tag?: string; item?: string };
      met ||= own.some((candidate) =>
        tag != null
          ? (candidate.tags ?? []).includes(tag)
          : candidate.id === item,
      );
    }
    if (key === "bonusOccurrences") {
      const bonus = (spec as { bonus?: string } | null)?.bonus;
      met ||=
        bonus != null &&
        own.some((candidate) => !!candidate.bonuses?.includes(bonus));
    }
  });
  return met;
}

/**
 * The authoring errors in one slot's `parent`: a slot type that cannot carry one, a parent
 * that is missing, not a top-level `item_picker` of the same section, and a parent condition
 * the slot's own pick can meet. A parent cannot be nested itself.
 */
export function checkSlotParent(
  slot: AuthoredSlot,
  refs: AvailabilityRefs,
): string[] {
  const parentId = (slot as { parent?: string }).parent;
  if (parentId === undefined) return [];
  if (slot.type !== "item_picker")
    return [
      `${slot.id}: parent is only meaningful on an item_picker, this is a ${slot.type}`,
    ];
  if (parentId === slot.id)
    return [`${slot.id}: a slot cannot be its own parent`];
  const parent = refs.slots.find((other) => other.id === parentId);
  if (!parent) return [`${slot.id}: parent "${parentId}" does not exist`];
  if (parent.type !== "item_picker")
    return [
      `${slot.id}: parent "${parentId}" is a ${parent.type}; only an item_picker can have nested slots`,
    ];
  if (parent.section !== slot.section)
    return [
      `${slot.id}: parent "${parentId}" is in section "${parent.section}", not "${slot.section}"`,
    ];
  if (parent.parent)
    return [
      `${slot.id}: parent "${parentId}" is nested itself; slots nest one level deep`,
    ];

  const errors: string[] = [];
  if (refs.slots.some((other) => parentOf(other) === slot.id))
    errors.push(
      `${slot.id}: has nested slots, so it cannot be nested itself; slots nest one level deep`,
    );
  if (parent.availableWhen && metByPick(parent.availableWhen, refs.items, slot))
    errors.push(
      `${slot.id}: the availableWhen of parent "${parentId}" can be met by this slot's own pick; once cleared, the slot could never be filled again`,
    );
  return errors;
}

export function validateSlotParents(refs: AvailabilityRefs): LintFinding[] {
  return refs.slots.flatMap((slot) =>
    checkSlotParent(slot, refs).map((message): LintFinding => ({
      level: "error",
      kind: "slot",
      name: slot.id,
      message,
    })),
  );
}

export function validateSlotAvailability(
  refs: AvailabilityRefs,
): LintFinding[] {
  return refs.slots.flatMap((slot) =>
    checkSlotAvailability(slot, refs).map((message): LintFinding => ({
      level: "error",
      kind: "slot",
      name: slot.id,
      message,
    })),
  );
}

/**
 * Lint every `ItemPickerSlot.default` against the catalog: an id that does not exist, or is
 * not one of that slot's own candidates, leaves the slot quietly empty in every fresh build.
 * Split out of `validateSlots` because it is the one slot rule needing the item list too.
 */
export function validateSlotDefaults(
  slots: AuthoredSlot[],
  items: Item[],
): LintFinding[] {
  const findings: LintFinding[] = [];
  const byId = new Map(items.map((item) => [item.id, item]));

  for (const slot of slots) {
    if (slot.type !== "item_picker" || !slot.default) continue;
    const item = byId.get(slot.default);
    if (!item) {
      findings.push({
        level: "error",
        kind: "slot",
        name: slot.id,
        message: `${slot.id}: default "${slot.default}" does not exist`,
      });
      continue;
    }
    // Same `filter` XOR `tags` resolution `Db.forSlot` does: a default the slot would never
    // offer is silently no default at all.
    if (!offeredBy(slot, item)) {
      findings.push({
        level: "error",
        kind: "slot",
        name: slot.id,
        message: `${slot.id}: default "${slot.default}" is not one of this slot's own candidates`,
      });
    }
  }

  return findings;
}

/**
 * Every `Item.replacedBy` chain has to end somewhere real. A broken one never crashes -- it
 * just silently leaves builds on an item they were meant to move off, which only a lint finds.
 * Errors throughout: no reading of a self-reference, cycle or dangling target is intentional.
 */
export function validateReplacements(
  items: Item[],
  schema: Schema = NW_SCHEMA,
  bonuses: Bonus[] = [],
): LintFinding[] {
  const findings: LintFinding[] = [];
  const byId = new Map(items.map((item) => [item.id, item]));
  const bonusById = new Map(bonuses.map((bonus) => [bonus.id, bonus]));
  const statKeys = new Set(schema.statKeys);

  for (const item of items) {
    if (!item.replacedBy) continue;
    const target = replacementIdOf(item.replacedBy);
    if (target === item.id) {
      findings.push({
        level: "error",
        kind: "item",
        name: item.id,
        message: "replacedBy points at itself",
      });
      continue;
    }
    if (!byId.has(target)) {
      findings.push({
        level: "error",
        kind: "item",
        name: item.id,
        message: `replacedBy "${target}" does not exist`,
      });
      continue;
    }
    const auto = isAutoReplacement(item.replacedBy);
    findings.push(...autoReplaceProblems(item));
    // A seed reaches `Build.values` only through a `dynamicStats` entry on the item the
    // migration lands on, so one naming a stat that item lacks is silently dropped. An auto hop
    // lands where its run of auto hops ends; an offer at the end of the whole chain.
    const seeds = Object.entries(replacementValuesOf(item.replacedBy));
    if (seeds.length) {
      const final = endOfChain(byId, item, auto);
      const declared = new Set(
        (final?.dynamicStats ?? []).map((config) => config.stat),
      );
      for (const [stat, value] of seeds) {
        if (!statKeys.has(stat)) {
          findings.push({
            level: "error",
            kind: "item",
            name: item.id,
            message: `replacedBy seeds "${stat}", which is not a stat in the schema`,
          });
        } else if (typeof value !== "number" || !Number.isFinite(value)) {
          findings.push({
            level: "error",
            kind: "item",
            name: item.id,
            message: `replacedBy seeds ${stat} with a non-finite value`,
          });
        } else if (final && !declared.has(stat)) {
          findings.push({
            level: "error",
            kind: "item",
            name: item.id,
            message:
              `replacedBy seeds ${stat}, but "${final.id}" declares no dynamicStats ` +
              "entry for it; the value would be dropped on migration",
          });
        }
      }
    }

    // Bonus seeds land only on a bonus the item ending the chain carries.
    const bonusSeeds = replacementBonusValuesOf(item.replacedBy);
    if (Object.keys(bonusSeeds).length) {
      const carried = new Set(endOfChain(byId, item, auto)?.bonuses ?? []);
      const problems = [
        ...bonusValuesProblems(bonusSeeds, bonusById),
        ...Object.keys(bonusSeeds)
          .filter((id) => bonusById.has(id) && !carried.has(id))
          .map(
            (id) =>
              `bonusValues "${id}" is not on the replacement; it would be dropped on migration`,
          ),
      ];
      for (const problem of problems)
        findings.push({
          level: "error",
          kind: "item",
          name: item.id,
          message: `replacedBy ${problem}`,
        });
    }

    // One finding per cycle member: each is an item whose `replacedBy` needs fixing.
    const seen = new Set<string>([item.id]);
    let cursor: string | undefined = target;
    while (cursor && !seen.has(cursor)) {
      seen.add(cursor);
      const next: Item["replacedBy"] = byId.get(cursor)?.replacedBy;
      cursor = next ? replacementIdOf(next) : undefined;
    }
    if (cursor) {
      findings.push({
        level: "error",
        kind: "item",
        name: item.id,
        message: `replacedBy chain loops back to "${cursor}"`,
      });
    }
  }
  return findings;
}

/** Fields an `autoReplace` stub may carry: its identity, the hidden flag and the hop itself.
 *  Nothing reads anything else on it, so more would rot into a stale duplicate. */
const AUTO_STUB_FIELDS = new Set([
  "id",
  "name",
  "filter",
  "hideFromPicker",
  "replacedBy",
]);

/** What is wrong with `item` as an `autoReplace` stub; nothing when it is not one. */
function autoReplaceProblems(item: Item): LintFinding[] {
  const entry = item.replacedBy;
  if (!entry || typeof entry === "string" || entry.autoReplace === undefined)
    return [];
  const finding = (message: string): LintFinding => ({
    level: "error",
    kind: "item",
    name: item.id,
    message,
  });
  if (typeof entry.autoReplace !== "boolean")
    return [finding("replacedBy autoReplace must be true or false")];
  if (!entry.autoReplace) return [];
  const findings: LintFinding[] = [];
  if (item.hideFromPicker !== true)
    findings.push(
      finding(
        "an autoReplace stub needs hideFromPicker, or it is offered as a pick",
      ),
    );
  const extra = Object.keys(item).filter((key) => !AUTO_STUB_FIELDS.has(key));
  if (extra.length)
    findings.push(
      finding(
        `an autoReplace stub carries only its id, name, filter and hideFromPicker; ` +
          `remove ${extra.join(", ")}`,
      ),
    );
  return findings;
}

/** The item a chain ends on, or undefined if it cycles or dangles (reported separately).
 *  `autoOnly` stops before the first hop that is not `autoReplace`. */
function endOfChain(
  byId: Map<string, Item>,
  start: Item,
  autoOnly = false,
): Item | undefined {
  const seen = new Set<string>([start.id]);
  let item: Item | undefined = start;
  while (item?.replacedBy) {
    if (autoOnly && !isAutoReplacement(item.replacedBy)) break;
    const next = replacementIdOf(item.replacedBy);
    if (seen.has(next)) return undefined;
    seen.add(next);
    item = byId.get(next);
    if (!item) return undefined;
  }
  return item;
}

/** Rows that could hold `item` at once: one per `item_picker` offering it, unbounded for an
 *  `item_picker_list` or a `point_assignment`. Resolves candidates as `Db.forSlot` does. */
function rowsOffering(item: Item, slots: AuthoredSlot[]): number {
  let rows = 0;
  for (const slot of slots) {
    if (slot.type === "item_picker" || slot.type === "item_picker_list") {
      const candidate = slot.tags?.length
        ? (item.tags ?? []).some((tag) => slot.tags!.includes(tag))
        : !!slot.filter && slot.filter === item.filter;
      if (!candidate) continue;
      rows += slot.type === "item_picker" ? 1 : Number.POSITIVE_INFINITY;
    } else if (
      slot.type === "point_assignment" &&
      slot.filter === item.filter
    ) {
      rows += Number.POSITIVE_INFINITY;
    }
  }
  return rows;
}

/**
 * Within one filter a cap is either a category-wide fact or nobody's, so members carrying
 * `maxCopies` beside members that don't is an oversight. Quiet where a cap could never bind
 * (a filter one row alone can hold) or where the filter's own `defaultMaxCopies` (data/vocabulary.json)
 * already answers for every member. Warns rather than errors: unlimited is right for some
 * categories, and an item that means it says so with `maxCopies: 0`.
 */
export function validateMaxCopies(
  items: Item[],
  slots: AuthoredSlot[] = NW_SLOTS?.slots ?? [],
  filterDefaults: FilterDefaultsMap = db.filterDefaultsOf(NW_FILTERS),
): LintFinding[] {
  const findings: LintFinding[] = [];
  const byFilter = new Map<string, Item[]>();

  for (const item of items) {
    if (!item.filter) continue;
    if (filterDefaults[item.filter]?.defaultMaxCopies !== undefined) continue;
    if (rowsOffering(item, slots) < 2) continue;
    const group = byFilter.get(item.filter);
    if (group) group.push(item);
    else byFilter.set(item.filter, [item]);
  }

  for (const [filter, group] of byFilter) {
    const capped = group.filter((item) => item.maxCopies !== undefined);
    if (!capped.length || capped.length === group.length) continue;
    for (const item of group) {
      if (item.maxCopies !== undefined) continue;
      findings.push({
        level: "warn",
        kind: "item",
        name: item.id,
        message:
          `${capped.length} of ${group.length} "${filter}" items cap how many copies a ` +
          "build may hold and this one does not; set a max, or 0 to say it may repeat",
      });
    }
  }

  return findings;
}

/**
 * Every field a filter's `fields` names is a real item field. A misspelling would silently
 * hide a form group.
 */
export function validateFilterFields(
  filterFields: FilterFieldsMap = db.filterFieldsOf(NW_FILTERS),
): LintFinding[] {
  const findings: LintFinding[] = [];
  for (const [filter, fields] of Object.entries(filterFields)) {
    for (const field of fields) {
      if (ITEM_FIELDS.has(field)) continue;
      findings.push({
        level: "error",
        kind: "item",
        message:
          `category "${filter}" claims field "${field}", which is not an item field; ` +
          "no form group answers to it, so the entry does nothing",
      });
    }
  }
  return findings;
}

/** Every filter a slot selects by, including a list param's `optionsFrom.filter`. */
function slotSelectorFilters(slots: AuthoredSlot[]): Set<string> {
  const filters = new Set<string>();
  for (const slot of slots) {
    if (slot.type === "build_parameter") {
      if (slot.optionsFrom?.filter) filters.add(slot.optionsFrom.filter);
    } else if (slot.type !== "separator" && slot.type !== "text") {
      if (slot.filter) filters.add(slot.filter);
    }
  }
  return filters;
}

/**
 * Every category the catalog uses: items' `filter` plus every filter a slot selects by. A
 * declaration in data/vocabulary.json is optional metadata on top of these.
 */
export function usedFilters(items: Item[], slots: AuthoredSlot[]): Set<string> {
  const used = slotSelectorFilters(slots);
  for (const item of items) if (item.filter) used.add(item.filter);
  return used;
}

/**
 * Warns about a declared filter that nothing uses, likely a leftover or a typo.
 * `NO_CATEGORY` is declared for its label before any item needs it, so it never warns.
 */
export function validateFilters(
  filters: FilterDef[],
  items: Item[],
  slots: AuthoredSlot[],
): LintFinding[] {
  const used = usedFilters(items, slots);
  return filters
    .filter((filter) => !used.has(filter.id) && filter.id !== NO_CATEGORY)
    .map((filter) => ({
      level: "warn" as const,
      kind: "filter" as const,
      name: filter.id,
      message: `category "${filter.id}" is declared, but no item or slot uses it`,
    }));
}

/** Warns on a slot with neither a label nor a labeled category, since it would read as its id. */
export function validateSlotLabels(
  slots: AuthoredSlot[],
  filters: FilterDef[],
): LintFinding[] {
  const labels = db.labelMap(filters);
  return slots
    .filter(
      (slot) =>
        db.LABELED_SLOT_TYPES.includes(slot.type) &&
        !slot.label &&
        !db.categoryLabel(
          slot.type,
          "filter" in slot ? slot.filter : undefined,
          labels,
        ),
    )
    .map((slot) => ({
      level: "warn" as const,
      kind: "slot" as const,
      name: slot.id,
      message: `${slot.id}: has no label and no labeled category, so it reads as its id`,
    }));
}

/** What a shared picker cannot carry, and the readers it cannot have. Its readers are derived
 *  from the tags its candidates carry, so a tag that makes a bonus a reader must stay on
 *  those candidates: on ordinary gear it would make the bonus a reader for the wrong reason. */
export function validateSharedPickers(
  slots: AuthoredSlot[],
  items: Item[],
  bonuses: Bonus[],
  filters: FilterDef[],
): LintFinding[] {
  const findings: LintFinding[] = [];
  const report = (slot: AuthoredSlot, message: string) =>
    findings.push({
      level: "error",
      kind: "slot",
      name: slot.id,
      message: `${slot.id}: ${message}`,
    });
  const labels = db.labelMap(filters);
  for (const slot of slots) {
    if (!(slot as { sharedInput?: unknown }).sharedInput) continue;
    if (slot.type === "build_parameter") continue;
    if (slot.type !== "item_picker") {
      report(
        slot,
        `only a param or a single item_picker can be shared, this is a ${slot.type}`,
      );
      continue;
    }
    // A shared pick is always shown and always equipped, so nothing may prune or hide it.
    const banned: [keyof Authored<ItemPickerSlot>, string][] = [
      ["quick", "has its row in the Shared inputs section"],
      ["availableWhen", "is never pruned"],
      ["parent", "has no parent"],
      ["toggleable", "is never switched off"],
      ["list", "is a single pick"],
    ];
    for (const [field, reason] of banned)
      if (slot[field] !== undefined && slot[field] !== false)
        report(slot, `a shared picker ${reason}, so it cannot set ${field}`);
    if (!slot.label && !db.categoryLabel(slot.type, slot.filter, labels))
      report(
        slot,
        "a shared picker needs a label or a labeled category, or its row and every reader's control read as its id",
      );
    const candidates = items.filter((item) => offeredBy(slot, item));
    const candidateIds = new Set(candidates.map((item) => item.id));
    for (const bonus of bonuses) {
      if (!readsCandidates(bonus, candidates)) continue;
      for (const tag of readerTags(bonus, candidates)) {
        const stray = items.find(
          (item) => item.tags?.includes(tag) && !candidateIds.has(item.id),
        );
        if (stray)
          report(
            slot,
            `bonus "${bonus.id}" reads it through tag "${tag}", which "${stray.id}" also carries outside its candidates`,
          );
      }
    }
  }
  return findings;
}

/** Every tag an `equipped` leaf of `when` tests. */
function conditionTags(when: ConditionWhen | undefined, out: Set<string>) {
  eachLeaf(when, (key, spec) => {
    const tag = key === "equipped" ? (spec as { tag?: unknown }).tag : null;
    if (typeof tag === "string" && tag) out.add(tag);
  });
}

/**
 * Every tag a rule tests: `equipped` condition leaves in bonuses and slots, and `tagged()`
 * reads in bonus formulas. These read as their label wherever the rule is explained.
 */
export function testedTags(
  bonuses: Bonus[],
  slots: AuthoredSlot[],
): Set<string> {
  const tags = new Set<string>();
  for (const slot of slots)
    if ("availableWhen" in slot) conditionTags(slot.availableWhen, tags);
  for (const bonus of bonuses) {
    for (const grant of bonus.grants ?? []) {
      conditionTags(grant.when, tags);
      for (const variant of grant.variants ?? [])
        conditionTags(variant.when, tags);
    }
    for (const { ref } of formulaSites(bonus)) {
      if (typeof ref?.formula !== "string") continue;
      for (const tag of parseFormula(ref.formula).reads.tags) tags.add(tag);
    }
  }
  return tags;
}

/**
 * Every tag the catalog uses: items' `tags`, every tag a slot selects or scales by, and every
 * tag a rule tests. A declaration in data/vocabulary.json is optional metadata on top of these.
 */
export function usedTags(
  items: Item[],
  bonuses: Bonus[],
  slots: AuthoredSlot[],
): Set<string> {
  const used = testedTags(bonuses, slots);
  for (const item of items) for (const tag of item.tags ?? []) used.add(tag);
  for (const slot of slots) {
    const selected =
      slot.type === "build_parameter"
        ? [
            ...(slot.optionsFrom?.tags ?? []),
            ...(slot.scaler?.applies?.tags ?? []),
          ]
        : "tags" in slot
          ? (slot.tags ?? [])
          : [];
    for (const tag of selected) used.add(tag);
  }
  return used;
}

const knownTagsCache = new WeakMap<Db, readonly string[]>();

/** Every tag a catalog knows, sorted: the declared ones plus every one in use. It depends on
 *  the catalog alone, so it is built once per `Db`. */
export function knownTags(catalogDb: Db): readonly string[] {
  const memoized = knownTagsCache.get(catalogDb);
  if (memoized) return memoized;
  const tags = [
    ...new Set<string>([
      ...catalogDb.tags.map((tag) => tag.id),
      ...usedTags(catalogDb.items, catalogDb.bonuses, catalogDb.authoredSlots),
    ]),
  ].sort();
  knownTagsCache.set(catalogDb, tags);
  return tags;
}

/**
 * Warns about a tested tag with no label, which would read as raw tag text in an unmet
 * condition, and about a declared tag nothing uses, likely a leftover or a typo. Rejects a
 * badge with an unknown tone, which would render with no color.
 */
export function validateTags(
  tags: TagDef[],
  items: Item[],
  bonuses: Bonus[],
  slots: AuthoredSlot[],
): LintFinding[] {
  const labeled = db.labelMap(tags);
  const used = usedTags(items, bonuses, slots);
  const findings: LintFinding[] = [];
  for (const tag of tags) {
    if (!tag.badge || isBadgeTone(tag.badge.tone)) continue;
    findings.push({
      level: "error",
      kind: "tag",
      name: tag.id,
      message: `tag "${tag.id}" has a badge tone "${tag.badge.tone}", which is not one of ${BADGE_TONES.join(", ")}`,
    });
  }
  for (const tag of [...testedTags(bonuses, slots)].sort()) {
    if (labeled.has(tag)) continue;
    findings.push({
      level: "warn",
      kind: "tag",
      name: tag,
      message: `tag "${tag}" is tested by a condition but has no label; it reads as the raw tag`,
    });
  }
  for (const tag of tags) {
    if (used.has(tag.id)) continue;
    findings.push({
      level: "warn",
      kind: "tag",
      name: tag.id,
      message: `tag "${tag.id}" is declared, but no item, slot or condition uses it`,
    });
  }
  return findings;
}

/**
 * Warns about a scaler whose `applies` names a filter or tag no item carries. A renamed
 * category would otherwise leave its items silently unscaled.
 */
export function validateScalerTargets(
  slots: AuthoredSlot[],
  items: Item[],
): LintFinding[] {
  const filters = new Set(items.map((item) => item.filter));
  const tags = new Set(items.flatMap((item) => item.tags ?? []));
  const findings: LintFinding[] = [];
  for (const slot of slots) {
    if (slot.type !== "build_parameter" || !slot.scaler?.applies) continue;
    const { filter = [], tags: appliesTags = [] } = slot.scaler.applies;
    const missing = [
      ...filter
        .filter((id) => !filters.has(id))
        .map((id) => `category "${id}"`),
      ...appliesTags
        .filter((tag) => !tags.has(tag))
        .map((tag) => `tag "${tag}"`),
    ];
    for (const target of missing) {
      findings.push({
        level: "warn",
        kind: "slot",
        name: slot.id,
        message: `${slot.id}: scaler applies to ${target}, which no item carries; it scales nothing there`,
      });
    }
  }
  return findings;
}

/**
 * Warns when the composed layout lacks a slot or section that code depends on:
 * `ENGINE_PARAM_PATHS`, `REQUIRED_SLOT_IDS` and every id `data/game-import.json` names.
 */
export function validateRequiredSlots(
  slots: AuthoredSlot[],
  sections: SlotSection[],
): LintFinding[] {
  const findings: LintFinding[] = [];
  const paramPaths = new Set(
    slots
      .filter((slot) => slot.type === "build_parameter")
      .map((slot) => slot.path),
  );
  // Named after the shipped slot, so the finding points at the tombstone to restore.
  const shippedParam = (path: string) =>
    base().slots.find(
      (slot) => slot.type === "build_parameter" && slot.path === path,
    );
  for (const [path, reader] of Object.entries(ENGINE_PARAM_PATHS)) {
    if (paramPaths.has(path)) continue;
    findings.push({
      level: "warn",
      kind: "slot",
      name: shippedParam(path)?.id ?? path,
      message: `no build_parameter has the path "${path}", but ${reader}; builds keep whatever value they last stored`,
    });
  }

  const slotIds = new Set(slots.map((slot) => slot.id));
  for (const { id, writer } of Object.values(REQUIRED_SLOT_IDS)) {
    if (slotIds.has(id)) continue;
    findings.push({
      level: "warn",
      kind: "slot",
      name: id,
      message: `slot "${id}" is missing, but ${writer} writes to it; its picks end up in a slot that is never shown`,
    });
  }

  const sectionIds = new Set(sections.map((section) => section.id));
  const references = gameImportReferences();
  for (const [id, where] of references.slotIds) {
    if (slotIds.has(id)) continue;
    findings.push({
      level: "warn",
      kind: "slot",
      name: id,
      message: `slot "${id}" is missing, but game-import.json (${where}) names it; the import skips what it would have placed there`,
    });
  }
  for (const [id, where] of references.sectionIds) {
    if (sectionIds.has(id)) continue;
    findings.push({
      level: "warn",
      kind: "section",
      name: id,
      message: `section "${id}" is missing, but game-import.json (${where}) names it; the import report drops that group`,
    });
  }
  return findings;
}

/** The filter a stable row of each role must select, shared by lint and the slot form. */
export const STABLE_ROLE_FILTER: Record<StableRole, string> = {
  mount: "mount",
  insignia: "insignia",
  bonus: "insignia_bonus",
};

/**
 * Why code outside the catalog needs this slot, or null. Lets the editor warn before a delete.
 */
export function requiredSlotReason(slot: AuthoredSlot): string | null {
  if (slot.type === "build_parameter") {
    const reader = ENGINE_PARAM_PATHS[slot.path];
    if (reader)
      return `${reader}, and builds would keep whatever value they last stored`;
  }
  const required = Object.values(REQUIRED_SLOT_IDS).find(
    (entry) => entry.id === slot.id,
  );
  if (required)
    return `${required.writer} writes to it, and those picks would end up in a slot that is never shown`;
  return null;
}

/**
 * The stable's slot declarations are coherent.
 *
 * A group missing its mount row, two insignia claiming one position, or a row pointed at the
 * wrong filter all leave the resolver quietly doing nothing rather than failing.
 */
export function validateStableSlots(
  slots: AuthoredSlot[] = NW_SLOTS?.slots ?? [],
): LintFinding[] {
  const findings: LintFinding[] = [];
  const report = (name: string, message: string) =>
    findings.push({ level: "error", kind: "slot", name, message });

  const FILTER_FOR = STABLE_ROLE_FILTER;

  const groups = new Map<
    number,
    {
      mounts: string[];
      bonuses: string[];
      insignia: { id: string; index?: number }[];
    }
  >();

  for (const slot of slots) {
    if (slot.type !== "item_picker" || !slot.stable) continue;
    const { group, role, index } = slot.stable;
    if (!FILTER_FOR[role]) {
      report(slot.id, `stable.role "${role}" is not a stable role`);
      continue;
    }
    if (!Number.isInteger(group)) {
      report(slot.id, `stable.group must be a whole number, got ${group}`);
      continue;
    }
    if (slot.filter !== FILTER_FOR[role]) {
      report(
        slot.id,
        `a stable "${role}" row must select "${FILTER_FOR[role]}", not "${slot.filter ?? "nothing"}"`,
      );
    }
    let entry = groups.get(group);
    if (!entry) {
      entry = { mounts: [], bonuses: [], insignia: [] };
      groups.set(group, entry);
    }
    if (role === "mount") entry.mounts.push(slot.id);
    else if (role === "bonus") entry.bonuses.push(slot.id);
    else entry.insignia.push({ id: slot.id, index });
  }

  for (const [group, entry] of groups) {
    const at = `stable group ${group}`;
    if (entry.mounts.length !== 1)
      report(
        entry.mounts[0] ?? at,
        `${at} declares ${entry.mounts.length} mount rows, needs 1`,
      );
    if (entry.bonuses.length !== 1)
      report(
        entry.bonuses[0] ?? at,
        `${at} declares ${entry.bonuses.length} bonus rows, needs 1`,
      );

    // Three or four, matching what a mount can offer.
    if (entry.insignia.length < 3 || entry.insignia.length > 4) {
      report(
        at,
        `${at} declares ${entry.insignia.length} insignia rows, needs 3 or 4`,
      );
    }
    // A gap or repeat shifts every slot after it onto the wrong shape.
    const seen = new Set<number>();
    for (const { id, index } of entry.insignia) {
      if (index === undefined) {
        report(id, "a stable insignia row needs a stable.index");
      } else if (index < 1 || index > entry.insignia.length) {
        report(
          id,
          `stable.index ${index} is outside 1-${entry.insignia.length}`,
        );
      } else if (seen.has(index)) {
        report(id, `stable.index ${index} is already taken in ${at}`);
      } else {
        seen.add(index);
      }
    }
  }

  return findings;
}

/**
 * Lint the composed catalog. Warnings are things that are probably a mistake; errors are
 * things the engine will misread or silently drop. `sectionOrder` is the layer's own, since
 * the composed layout has already applied it.
 */
export function validate(
  items: Item[],
  bonuses: Bonus[],
  schema: Schema = NW_SCHEMA,
  presets: SectionPreset[] = NW_SLOTS.presets ?? [],
  slots: AuthoredSlot[] = NW_SLOTS?.slots ?? [],
  sections: SlotSection[] = NW_SLOTS?.sections ?? [],
  filters: FilterDef[] = NW_FILTERS,
  sectionOrder?: readonly string[],
  tags: TagDef[] = NW_TAGS,
): LintFinding[] {
  const findings: LintFinding[] = [
    ...validateSlots(slots),
    ...validateSlotDefaults(slots, items),
    ...validateSlotAvailability({ items, bonuses, slots }),
    ...validateSlotParents({ items, bonuses, slots }),
    ...validateSections(sections, slots, sectionOrder),
    ...validatePresets(presets, slots, sections, bonuses),
    ...validateParamSchema(slots, schema),
    ...validateParamReaders(slots, bonuses),
    ...validateBonusAttachments(items, bonuses),
    ...validateRankTiers(items, bonuses),
    ...validateReplacements(items, schema, bonuses),
    ...validateMaxCopies(items, slots, db.filterDefaultsOf(filters)),
    ...validateStableSlots(slots),
    ...validateFilterFields(db.filterFieldsOf(filters)),
    ...validateFilters(filters, items, slots),
    ...validateSlotLabels(slots, filters),
    ...validateSharedPickers(slots, items, bonuses, filters),
    ...validateTags(tags, items, bonuses, slots),
    ...validateScalerTargets(slots, items),
    ...validateRequiredSlots(slots, sections),
  ];
  const report = (
    level: "error" | "warn",
    message: string,
    name?: string,
    kind: "item" | "bonus" = "item",
  ) => findings.push({ level, message, name, kind });

  const statKeys = new Set(schema.statKeys);
  const byId = new Map(items.map((item) => [item.id, item]));
  const percentKinds = new Set(["percent", "mult"]);
  const allSlots = slots;
  const itemPickerFilters = new Set<string>(
    allSlots
      .filter(
        (
          slot,
        ): slot is (ItemPickerSlot | ItemPickerListSlot) & {
          filter: string;
        } =>
          (slot.type === "item_picker" || slot.type === "item_picker_list") &&
          !!slot.filter,
      )
      .map((slot) => slot.filter),
  );
  // Tags claimed by an item_picker slot instead of a filter -- an item carrying one of these
  // resolves into a slot the same way a matching `filter` would, so it counts as "in a slot"
  // for the checks below even though it has no `filter` of its own.
  const itemPickerTags = new Set<string>(
    allSlots
      .filter(
        (slot) =>
          slot.type === "item_picker" || slot.type === "item_picker_list",
      )
      .flatMap((slot) => slot.tags ?? []),
  );
  const pointAssignmentFilters = new Set<string>(
    allSlots
      .filter((slot) => slot.type === "point_assignment")
      .map((slot) => slot.filter),
  );
  const slotFilters = new Set<string>([
    ...itemPickerFilters,
    ...pointAssignmentFilters,
  ]);
  // The class vocabulary is whatever the catalog publishes at `class` -- there is no
  // class param to read options off any more. Falls back to a class *param*'s options when one
  // exists, so an overlay that still declares the old shape keeps linting sensibly.
  // Blank values are excluded either way: "" is not a class an item may be restricted to, and
  // accepting it would let a typo'd allowedClass pass silently.
  const classSlot = findParamSlot(allSlots, "class");
  const classes = new Set(
    [
      ...items.map((item) => item.publishes?.class),
      ...(classSlot ? (resolvedOptions(classSlot, items) ?? []) : []).map(
        (option) => option.value,
      ),
    ].filter((value): value is string => typeof value === "string" && !!value),
  );
  const bonusIds = new Set(bonuses.map((bonus) => bonus.id));
  const formulaVocabulary = (): FormulaVocabulary => ({
    params: paramSlots,
    bonusIds,
    itemIds: new Set(byId.keys()),
    tags: new Set(items.flatMap((item) => item.tags ?? [])),
  });
  const seenIds = new Set();
  const gameIdOwners = new Map<string, Set<string>>();
  const paramSlots = new Map<string, Authored<BuildParameterSlot>>();
  const paramSlotsById = new Map<string, Authored<BuildParameterSlot>>();
  for (const slot of allSlots) {
    if (slot.type === "build_parameter") {
      paramSlots.set(slot.path, slot);
      paramSlotsById.set(slot.id, slot);
    }
  }
  const sharedInputs = sharedInputsOf(allSlots);
  const checkStats = (
    stats: Record<string, unknown> | undefined,
    label: string,
    name?: string,
    kind: "item" | "bonus" = "item",
  ) => {
    for (const [key, value] of Object.entries(stats ?? {})) {
      if (!statKeys.has(key)) {
        report(
          "error",
          `${label}: "${key}" is not a stat in the schema`,
          name,
          kind,
        );
        continue;
      }
      if (typeof value !== "number" || !Number.isFinite(value)) {
        report("error", `${label}: ${key} is not a finite number`, name, kind);
        continue;
      }
      // Percentages are decimals: 0.09 is 9%. Typing 9 means 900%, which is the single
      // easiest mistake to make in this data and impossible to spot in the totals.
      if (
        percentKinds.has(schema.statByKey[key]?.kind) &&
        Math.abs(value) > 1.5
      ) {
        report(
          "warn",
          `${label}: ${key} = ${value} means ${value * 100}%; this field takes decimals ` +
            "(0.09 is 9%)",
          name,
          kind,
        );
      }
    }
  };

  /** Shared by an item's own `dynamicStats` and a grant/variant's: the stat exists and its
   *  bounds pass `checkBounds`. */
  const checkDynamicStats = (
    configs:
      | { stat: string; min: unknown; max: unknown; default: unknown }[]
      | undefined,
    label: string,
    name?: string,
    kind: "item" | "bonus" = "item",
  ) => {
    for (const config of configs ?? []) {
      if (!statKeys.has(config.stat)) {
        report(
          "error",
          `${label} stat "${config.stat}" is not a stat`,
          name,
          kind,
        );
        continue;
      }
      const problem = checkBounds(config, `${label} "${config.stat}"`);
      if (problem) report("error", problem, name, kind);
    }
  };

  for (const item of items) {
    if (!item.id) {
      report("error", "an item has no id", item.name);
      continue;
    }
    if (seenIds.has(item.id)) report("error", "duplicate item id", item.id);
    seenIds.add(item.id);

    // A tag-selected item_picker slot needs no `filter` at all -- an item matching one of its
    // tags is just as "in a slot" as one matching a `filter` exactly.
    const matchesPickerTag = (item.tags ?? []).some((tag) =>
      itemPickerTags.has(tag),
    );

    if (!item.filter) {
      if (!matchesPickerTag) {
        report(
          "error",
          "no category or tag; the item appears in no slot",
          item.id,
        );
      }
    } else if (!slotFilters.has(item.filter)) {
      if (!matchesPickerTag && item.filter !== NO_CATEGORY) {
        report(
          "warn",
          `category "${item.filter}" matches no slot, so nothing can equip it ` +
            `(use "${NO_CATEGORY}" for an item no slot picks)`,
          item.id,
        );
      }
    } else if (
      itemPickerFilters.has(item.filter) &&
      pointAssignmentFilters.has(item.filter)
    ) {
      report(
        "error",
        `category "${item.filter}" is claimed by both an item_picker slot and a ` +
          "point_assignment slot; which one resolves it is ambiguous",
        item.id,
      );
    } else if (
      pointAssignmentFilters.has(item.filter) &&
      !item.inlineRepetition
    ) {
      report(
        "warn",
        `category "${item.filter}" is a point_assignment slot's category, but this ` +
          "item has no inlineRepetition config, so it never appears as a row",
        item.id,
      );
    }

    if (item.inlineRepetition) {
      const problem = checkBounds(item.inlineRepetition, "inlineRepetition");
      if (problem) report("error", problem, item.id);
    }

    if (item.quality && !isQuality(item.quality))
      report("error", `quality "${item.quality}" is not a quality`, item.id);

    // A typo in any of these fails silently: the resolver simply never matches.
    if (item.insigniaShape && !isShape(item.insigniaShape))
      report(
        "error",
        `insigniaShape "${item.insigniaShape}" is not a shape`,
        item.id,
      );

    if (item.insigniaSlots) {
      if (item.insigniaSlots.length < 3 || item.insigniaSlots.length > 4) {
        report(
          "error",
          `insigniaSlots has ${item.insigniaSlots.length} entries; a mount has 3 or 4`,
          item.id,
        );
      }
      item.insigniaSlots.forEach((spec, i) => {
        const where = `insigniaSlots[${i}]`;
        if (spec.universal) {
          if (spec.shape)
            report(
              "error",
              `${where} is universal and also names a shape`,
              item.id,
            );
          if (spec.preferred && !isShape(spec.preferred))
            report(
              "error",
              `${where} preferred "${spec.preferred}" is not a shape`,
              item.id,
            );
        } else if (!spec.shape) {
          report("error", `${where} is neither universal nor shaped`, item.id);
        } else {
          if (!isShape(spec.shape))
            report(
              "error",
              `${where} shape "${spec.shape}" is not a shape`,
              item.id,
            );
          if (spec.preferred)
            report(
              "error",
              `${where} is a fixed slot, so its preferred shape does nothing`,
              item.id,
            );
        }
      });
    }

    if (item.insigniaRecipe) {
      if (item.insigniaRecipe.length < 3 || item.insigniaRecipe.length > 4) {
        report(
          "error",
          `insigniaRecipe has ${item.insigniaRecipe.length} shapes; a bonus takes 3 or 4`,
          item.id,
        );
      }
      for (const shape of item.insigniaRecipe) {
        if (!isShape(shape))
          report(
            "error",
            `insigniaRecipe shape "${shape}" is not a shape`,
            item.id,
          );
      }
    }

    if (item.preferredVariant) {
      const twin = byId.get(item.preferredVariant);
      if (!twin) {
        report(
          "error",
          `preferredVariant "${item.preferredVariant}" is not an item`,
          item.id,
        );
      } else {
        if (twin.insigniaShape !== item.insigniaShape)
          report(
            "error",
            `preferredVariant "${twin.id}" is ${twin.insigniaShape ?? "shapeless"}, not ${item.insigniaShape ?? "shapeless"}`,
            item.id,
          );
        if (twin.preferredVariant)
          report(
            "error",
            `preferredVariant "${twin.id}" declares one of its own`,
            item.id,
          );
      }
    }

    const stats: Record<string, unknown> = {};
    for (const key of Object.keys(item)) {
      if (statKeys.has(key)) stats[key] = item[key];
      else if (!ITEM_FIELDS.has(key)) {
        report(
          "error",
          `"${key}" is neither a stat nor an item field; it is ignored ` +
            "entirely, so a misspelled stat name silently does nothing",
          item.id,
        );
      }
    }
    checkStats(stats, "stat", item.id);

    for (const cls of item.allowedClass ?? []) {
      if (!classes.has(cls))
        report("error", `allowedClass "${cls}" is not a class`, item.id);
    }
    for (const [path, value] of Object.entries(item.publishes ?? {})) {
      if (!path) {
        report("error", "publishes has an empty path", item.id);
      } else if (paramSlots.has(path)) {
        // Two declarations of one value: the param's own control would show a value the
        // engine then overwrote from this item, with no hint on screen that it had.
        report(
          "error",
          `publishes "${path}" is already a build_parameter's path (${paramSlots.get(path)!.id}); the parameter's own value would be silently overridden`,
          item.id,
        );
      }
      if (value !== null && typeof value === "object") {
        report(
          "error",
          `publishes "${path}" must be a string, number or boolean`,
          item.id,
        );
      }
    }
    for (const [slotId, value] of Object.entries(item.defaultParams ?? {})) {
      const slot = paramSlotsById.get(slotId);
      if (!slot) {
        report(
          "error",
          `defaultParams "${slotId}" is not a build_parameter slot`,
          item.id,
        );
      } else if (slot.sharedInput) {
        report(
          "warn",
          `defaultParams "${slotId}" is a shared input; picking the item overwrites the value its readers share`,
          item.id,
        );
      } else if (slot.paramType === "list" && !isListValue(slot, value)) {
        report(
          "error",
          `defaultParams "${slotId}": "${value}" is not one of its options`,
          item.id,
        );
      }
    }
    for (const bonusId of item.bonuses ?? []) {
      if (!bonusIds.has(bonusId)) {
        report("warn", `bonus "${bonusId}" has no definition`, item.id);
      }
    }
    checkDynamicStats(item.dynamicStats, "dynamicStats", item.id);

    if (item.gameIds) {
      const seenInItem = new Set<string>();
      for (const gameId of item.gameIds) {
        if (typeof gameId !== "string" || !gameId) {
          report("error", "gameIds entry is not a non-empty string", item.id);
          continue;
        }
        if (seenInItem.has(gameId)) {
          report("warn", `gameIds has a duplicate entry "${gameId}"`, item.id);
        }
        seenInItem.add(gameId);
        const owners = gameIdOwners.get(gameId) ?? new Set<string>();
        owners.add(item.id);
        gameIdOwners.set(gameId, owners);
      }
    }
  }

  // Several items may claim one game id -- that is how an in-game item whose stats depend on
  // its slot is modelled (an enchantment's offense / defense / utility forms are three entries
  // but one `Hitem`). The importer tells them apart by which slot accepts which item, so the
  // claimants have to differ by `filter`; two sharing one is the case nothing can resolve.
  const filterOf = new Map(items.map((item) => [item.id, item.filter]));
  for (const [gameId, owners] of gameIdOwners) {
    if (owners.size < 2) continue;
    const byFilter = new Map<string | undefined, string[]>();
    for (const owner of owners) {
      const key = filterOf.get(owner);
      const list = byFilter.get(key);
      if (list) list.push(owner);
      else byFilter.set(key, [owner]);
    }
    for (const [filter, clash] of byFilter) {
      if (clash.length < 2) continue;
      report(
        "error",
        `gameId "${gameId}" is claimed by multiple "${filter ?? "(no filter)"}" items: ` +
          `${clash.join(", ")}. No slot could tell them apart, so the map would be ambiguous`,
      );
    }
  }

  let vocabulary: FormulaVocabulary | undefined;
  for (const bonus of bonuses) {
    if (!bonus.id) {
      report("error", "a bonus has no id");
      continue;
    }
    const bonusReport = (level: "error" | "warn", message: string) =>
      report(level, message, bonus.id, "bonus");
    checkInputDefs(bonus.inputs ?? {}, paramSlotsById, bonusReport);
    const owner = withInputDefs(bonus, sharedInputs);
    const inputs = owner.inputs;
    const readInputs = new Set<string>();
    if (bonus.formulas || formulaSites(bonus).length) {
      vocabulary ??= formulaVocabulary();
      checkBonusFormulas(owner, vocabulary, bonusReport, readInputs);
    }
    bonus.grants?.forEach((grant, index) => {
      const label = `grant ${index + 1}`;
      checkGrantShape(grant, label, owner, bonusReport);
      checkConditions(grant.when, label, bonusReport, paramSlots, inputs);
      inputNames(grant.when, readInputs);
      for (const variant of grant.variants ?? []) {
        checkConditions(
          variant.when,
          `${label} variant`,
          bonusReport,
          paramSlots,
          inputs,
        );
        inputNames(variant.when, readInputs);
      }
      checkStats(grant.stats, label, bonus.id, "bonus");
      checkDynamicStats(
        grant.dynamicStats,
        `${label} dynamicStats`,
        bonus.id,
        "bonus",
      );
      for (const tier of grant.tiers ?? []) {
        checkStats(tier.stats, `${label} tier`, bonus.id, "bonus");
      }
      for (const variant of grant.variants ?? []) {
        checkDynamicStats(
          variant.dynamicStats,
          `${label} variant dynamicStats`,
          bonus.id,
          "bonus",
        );
      }

      const targets: string[] = [];
      occurrenceTargets(grant.when, targets);
      for (const variant of grant.variants ?? [])
        occurrenceTargets(variant.when, targets);
      for (const target of new Set(targets)) {
        if (target === bonus.id) {
          report(
            "warn",
            `${label}: bonusOccurrences names this bonus itself; omit "bonus"`,
            bonus.id,
            "bonus",
          );
        } else if (!bonusIds.has(target)) {
          report(
            "error",
            `${label}: bonusOccurrences names "${target}", which does not exist`,
            bonus.id,
            "bonus",
          );
        }
      }
    });
    for (const name of Object.keys(inputs)) {
      if (!readInputs.has(name))
        bonusReport(
          "warn",
          `input "${name}" is never read by a condition or formula`,
        );
    }
  }

  return findings;
}

// The data file exporters live in `catalogExport.ts`, so that maintainer-only code is only
// loaded in maintainer mode.
