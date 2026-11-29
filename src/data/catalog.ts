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
//
// Linting the composed catalog lives in `catalog-lint/`.

import {
  NW_ITEMS,
  NW_BONUSES,
  NW_SCHEMA,
  NW_SLOTS,
  NW_FILTERS,
  NW_TAGS,
} from "./data";
import * as db from "./db";
import { deepEqual } from "../lib/deep-equal";
import { groupUnderParents, nestedParentId } from "../lib/slot-parent";
import type {
  Item,
  Bonus,
  CatalogOverlay,
  CatalogGroup,
  Slot,
  AuthoredSlot,
  SlotSection,
  SectionPreset,
  Db,
  Build,
  FilterDef,
  TagDef,
} from "../types";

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

/** Move the item entry under `from`, a tombstone included, onto `to`, its `id` with it.
 *  Unchanged when there is nothing under `from` or `to` already has an entry. */
export function moveItem(overlay: CatalogOverlay, from: string, to: string) {
  const entry = overlay.items[from];
  if (entry === undefined || to in overlay.items) return overlay;
  const next = clone(overlay);
  delete next.items[from];
  next.items[to] = entry && { ...entry, id: to };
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

/** The category of an item no slot is meant to pick, so "matches no slot" skips it. */
export const NO_CATEGORY = "no_category";

/** Every filter a slot selects by, including a list param's `optionsFrom.filter`. */
export function slotSelectorFilters(slots: AuthoredSlot[]): Set<string> {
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

// The data file exporters live in `catalogExport.ts`, so that maintainer-only code is only
// loaded in maintainer mode.
