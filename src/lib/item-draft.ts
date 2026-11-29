// The draft <-> item conversion for ItemForm.vue, split out the same way BonusForm's own
// draft mapping already lived in bonus-draft.ts (see that module's header comment): that
// pattern carried to Item. `ItemForm.vue` keeps the markup, field-group gating and Vue wiring;
// everything about what a draft looks like and how it reads/writes an `Item` lives here, where
// it is unit-testable and Vue-free.
import { NW_SCHEMA } from "../data/data";
import {
  replacementBonusValuesOf,
  isAutoReplacement,
  replacementIdOf,
  replacementValuesOf,
} from "./item-replacement";
import {
  bonusValuesDrafts,
  bonusValuesFor,
  type BonusValuesDraft,
} from "./bonus-values-draft";
import {
  entriesToRows,
  rowsToEntries,
  putIfSet,
  hasValue,
  numberOrUnset,
  fieldDiffLabel,
  arrayDiffLabel,
  statDiffLabel,
  dynamicStatsDiffLabel,
  type DiffCheck,
} from "./draft-fields";
import {
  dynamicStatRows,
  rowsToDynamicStats,
  type StatRow,
  type DynamicStatDraft,
} from "./bonus-draft";
import type { Item, ItemReplacement, StatValues } from "../types";

export type { StatRow, DynamicStatDraft };

export interface ItemDraft {
  name: string;
  filter: string;
  quality: string;
  shortDescription: string;
  longDescription: string;
  maxCopies: number | string | null;
  /** Both halves optional and independent; see `Item.hideFromPicker` / `Item.replacedBy`. */
  hideFromPicker: boolean;
  replacedBy: string;
  /** `ItemReplacement.autoReplace`: builds move without being asked. */
  replacedByAuto: boolean;
  /** `ItemReplacement.values` as rows; empty writes the bare-id form back out. */
  replacedByValues: { stat: string; value: number | string | null }[];
  /** `ItemReplacement.bonusValues`, by bonus id. */
  replacedByBonusValues: Record<string, BonusValuesDraft>;
  allowedClass: string[];
  tags: string[];
  gameIds: string[];
  bonuses: string[];
  dynamicStats: DynamicStatDraft[];
  repetitionMin: number | string | null;
  repetitionMax: number | string | null;
  repetitionDefault: number | string | null;
  repetitionPriority: number | string | null;
  repetitionLabel: string;
  stats: StatRow[];
  defaultParams: { slotId: string; value: string | number | boolean }[];
  /** Keyed by context *path*, not slot id: a published value has no slot (see
   *  `Item.publishes`), which is the whole reason it can replace one. */
  publishes: { path: string; value: string }[];
  /** An empty `shape` means universal, so one picker cannot contradict a separate checkbox. */
  insigniaSlots: { shape: string; preferred: string }[];
  insigniaShape: string;
  preferredVariant: string;
  /** A bonus recipe as three or four shapes; empty rows are dropped on save. */
  insigniaRecipe: string[];
}

/** Inline-repetition numeric fields count as "set" once they hold a real number, not just an
 *  empty string left behind by a cleared number input: `draft-fields.ts`'s `hasValue` under
 *  the name this form's fields are usually discussed by. */
export const hasRepetitionField = hasValue;

export function hasDescription(d: ItemDraft): boolean {
  return d.shortDescription !== "" || d.longDescription !== "";
}

export function hasInlineRepetition(d: ItemDraft): boolean {
  return (
    hasRepetitionField(d.repetitionMin) ||
    hasRepetitionField(d.repetitionMax) ||
    hasRepetitionField(d.repetitionDefault) ||
    hasRepetitionField(d.repetitionPriority)
  );
}

export function buildDraft(item: Item | null | undefined): ItemDraft {
  const source = item ?? ({} as Partial<Item>);
  return {
    name: source.name ?? "",
    filter: source.filter ?? "",
    quality: source.quality ?? "",
    shortDescription: source.shortDescription ?? "",
    longDescription: source.longDescription ?? "",
    maxCopies: source.maxCopies ?? null,
    hideFromPicker: source.hideFromPicker ?? false,
    replacedBy: source.replacedBy ? replacementIdOf(source.replacedBy) : "",
    replacedByAuto: source.replacedBy
      ? isAutoReplacement(source.replacedBy)
      : false,
    replacedByValues: entriesToRows(
      source.replacedBy ? replacementValuesOf(source.replacedBy) : {},
      (stat, value) => ({ stat, value: value ?? null }),
    ),
    replacedByBonusValues: bonusValuesDrafts(
      source.replacedBy ? replacementBonusValuesOf(source.replacedBy) : {},
    ),
    allowedClass: [...(source.allowedClass ?? [])],
    tags: [...(source.tags ?? [])],
    gameIds: [...(source.gameIds ?? [])],
    bonuses: [...(source.bonuses ?? [])],
    dynamicStats: dynamicStatRows(source.dynamicStats),
    repetitionMin: source.inlineRepetition?.min ?? null,
    repetitionMax: source.inlineRepetition?.max ?? null,
    repetitionDefault: source.inlineRepetition?.default ?? null,
    repetitionPriority: source.inlineRepetition?.priority ?? null,
    repetitionLabel: source.inlineRepetition?.label ?? "",
    stats: itemStatRows(source),
    publishes: entriesToRows(source.publishes, (path, value) => ({
      path,
      value: String(value),
    })),
    defaultParams: Object.entries(source.defaultParams ?? {}).flatMap(
      ([slotId, value]) => (value === undefined ? [] : [{ slotId, value }]),
    ),
    insigniaSlots: (source.insigniaSlots ?? []).map((spec) => ({
      shape: spec.universal ? "" : (spec.shape ?? ""),
      preferred: spec.preferred ?? "",
    })),
    insigniaShape: source.insigniaShape ?? "",
    preferredVariant: source.preferredVariant ?? "",
    insigniaRecipe: [...(source.insigniaRecipe ?? [])],
  };
}

/** Resolved item id: the source's own when editing, otherwise whatever the form's `computeId`
 *  worked out from the draft's name. Threaded in rather than computed here, since it depends on
 *  `allocatableIds`/`db.items`, both reactive props `toItem` has no business reading. */
export interface ItemDraftContext {
  id: string;
  /** The bonuses the item ending the `replacedBy` chain carries: the only ones a bonus seed
   *  can land on. Unset keeps every seed. */
  replacementBonusIds?: string[];
}

export function toItem(local: ItemDraft, ctx: ItemDraftContext): Item {
  const item: Item = {
    id: ctx.id,
    name: local.name.trim(),
    filter: local.filter.trim(),
  };

  putIfSet(item, "quality", local.quality);
  putIfSet(item, "shortDescription", local.shortDescription.trim());
  putIfSet(item, "longDescription", local.longDescription.trim());

  for (const { key, value } of local.stats) {
    if (!key) continue;
    const number = Number(value);
    if (value === "" || value == null || !Number.isFinite(number)) continue;
    item[key] = number;
  }

  putIfSet(item, "tags", [...local.tags]);
  putIfSet(item, "gameIds", [...local.gameIds]);
  putIfSet(item, "bonuses", [...local.bonuses]);
  // A typed 0 is a deliberate "unlimited even so", so `numberOrUnset` (emptiness, not
  // truthiness) is what decides whether this is written at all.
  putIfSet(item, "maxCopies", numberOrUnset(local.maxCopies));
  if (local.hideFromPicker) item.hideFromPicker = true;
  if (local.replacedBy.trim()) {
    const target = local.replacedBy.trim();
    // Bare string unless a seed or the flag is set, so the simple case stays simple in the JSON.
    const values: StatValues = rowsToEntries(
      local.replacedByValues,
      (row) => row.stat,
      (row) =>
        row.value === null || row.value === "" ? undefined : Number(row.value),
    );
    const bonusValues = bonusValuesFor(
      local.replacedByBonusValues,
      ctx.replacementBonusIds ?? Object.keys(local.replacedByBonusValues),
    );
    const replacement: ItemReplacement = { item: target };
    putIfSet(replacement, "values", values);
    putIfSet(replacement, "bonusValues", bonusValues);
    if (local.replacedByAuto) replacement.autoReplace = true;
    item.replacedBy =
      Object.keys(replacement).length > 1 ? replacement : target;
  }
  putIfSet(item, "allowedClass", [...local.allowedClass]);

  // Every row is a slot: an empty shape means universal, so there is no blank row to discard.
  const insigniaSlots = local.insigniaSlots.map((row) =>
    row.shape
      ? { shape: row.shape }
      : {
          universal: true as const,
          ...(row.preferred ? { preferred: row.preferred } : {}),
        },
  );
  putIfSet(item, "insigniaSlots", insigniaSlots);
  putIfSet(item, "insigniaShape", local.insigniaShape);
  putIfSet(item, "preferredVariant", local.preferredVariant.trim());
  putIfSet(item, "insigniaRecipe", local.insigniaRecipe.filter(Boolean));

  putIfSet(item, "dynamicStats", rowsToDynamicStats(local.dynamicStats));

  if (
    hasRepetitionField(local.repetitionMin) ||
    hasRepetitionField(local.repetitionMax) ||
    hasRepetitionField(local.repetitionDefault)
  ) {
    item.inlineRepetition = {
      min: Number(local.repetitionMin) || 0,
      max: Number(local.repetitionMax) || 0,
      default: Number(local.repetitionDefault) || 0,
    };
    putIfSet(
      item.inlineRepetition,
      "priority",
      numberOrUnset(local.repetitionPriority),
    );
    putIfSet(item.inlineRepetition, "label", local.repetitionLabel.trim());
  }

  putIfSet(
    item,
    "publishes",
    rowsToEntries(
      local.publishes,
      (row) => row.path.trim(),
      (row) => row.value,
    ),
  );
  putIfSet(
    item,
    "defaultParams",
    rowsToEntries(
      local.defaultParams,
      (row) => row.slotId,
      (row) => row.value,
    ),
  );

  return item;
}

/** An item's flat stat keys as `StatRow`s: unlike every other field, a stat has no property of
 *  its own on `Item` (`item[key] = number`, not `item.stats = [...]`), so both `buildDraft` and
 *  the `diffLabel` stats check below read the same top-level-key scan instead of a plain field
 *  access. */
function itemStatRows(item: Partial<Item>): StatRow[] {
  const statKeys = new Set(NW_SCHEMA.statKeys);
  return Object.keys(item)
    .filter((key) => statKeys.has(key))
    .map((key) => ({ key, value: item[key as keyof Item] as number }));
}

/** A draft's `replacedBy` in the shape `Item` stores, for `diffLabel` below. */
function replacementOf(value: unknown): ItemReplacement | null {
  if (!value) return null;
  return typeof value === "string"
    ? { item: value }
    : (value as ItemReplacement);
}

const CHECKS: DiffCheck<Item>[] = [
  (old, nw) => (old.name !== nw.name ? `edit name → "${nw.name}"` : null),
  (old, nw) =>
    old.filter !== nw.filter ? `edit category → "${nw.filter}"` : null,
  (old, nw) =>
    old.quality !== nw.quality
      ? `edit quality → ${nw.quality ?? "(none)"}`
      : null,
  (old, nw) =>
    old.shortDescription !== nw.shortDescription
      ? "edit short description"
      : null,
  (old, nw) =>
    old.longDescription !== nw.longDescription ? "edit long description" : null,
  (old, nw) =>
    old.maxCopies !== nw.maxCopies
      ? `edit max copies → ${nw.maxCopies ?? "(none)"}`
      : null,
  (old, nw) =>
    old.hideFromPicker !== nw.hideFromPicker
      ? nw.hideFromPicker
        ? "hide from pickers"
        : "offer in pickers again"
      : null,
  (old, nw) => {
    const before = replacementOf(old.replacedBy);
    const after = replacementOf(nw.replacedBy);
    if (JSON.stringify(before) === JSON.stringify(after)) return null;
    const rest = (entry: ItemReplacement | null) =>
      entry && JSON.stringify({ ...entry, autoReplace: undefined });
    // The toggle alone gets its own label, as the target did not change.
    if (before && after && rest(before) === rest(after))
      return after.autoReplace
        ? "apply replacement automatically"
        : "offer replacement instead";
    return `edit replaced by → ${after?.item ?? "(none)"}`;
  },
  (old, nw) =>
    JSON.stringify(old.allowedClass) !== JSON.stringify(nw.allowedClass)
      ? "edit classes"
      : null,
  (old, nw) =>
    JSON.stringify(old.tags) !== JSON.stringify(nw.tags)
      ? arrayDiffLabel("tag", old.tags ?? [], nw.tags ?? [])
      : null,
  (old, nw) =>
    JSON.stringify(old.gameIds) !== JSON.stringify(nw.gameIds)
      ? arrayDiffLabel("game id", old.gameIds ?? [], nw.gameIds ?? [])
      : null,
  (old, nw) => {
    const oldIds = old.bonuses ?? [];
    const nwIds = nw.bonuses ?? [];
    if (JSON.stringify(oldIds) === JSON.stringify(nwIds)) return null;
    // Same ids in a different order is a pure reorder, distinct from membership edits.
    if (
      oldIds.length === nwIds.length &&
      oldIds.every((id) => nwIds.includes(id))
    )
      return "reorder bonuses";
    return arrayDiffLabel("bonus", oldIds, nwIds);
  },
  (old, nw) =>
    JSON.stringify(old.dynamicStats) !== JSON.stringify(nw.dynamicStats)
      ? dynamicStatsDiffLabel(old.dynamicStats ?? [], nw.dynamicStats ?? [])
      : null,
  (old, nw) =>
    JSON.stringify(old.inlineRepetition) !== JSON.stringify(nw.inlineRepetition)
      ? "edit inline repetition"
      : null,
  (old, nw) => {
    const oldStats = itemStatRows(old);
    const nwStats = itemStatRows(nw);
    return JSON.stringify(oldStats) !== JSON.stringify(nwStats)
      ? statDiffLabel(oldStats, nwStats)
      : null;
  },
  (old, nw) =>
    JSON.stringify(old.publishes) !== JSON.stringify(nw.publishes)
      ? "edit published values"
      : null,
  (old, nw) =>
    JSON.stringify(old.defaultParams) !== JSON.stringify(nw.defaultParams)
      ? "edit default build parameters"
      : null,
];

export function diffLabel(oldJson: string, newJson: string): string {
  return fieldDiffLabel(CHECKS, oldJson, newJson, "edit item");
}

// --- which field groups this item is offered ---------------------------------------------
// Which item fields each optional form group edits. A filter's `fields` picks the groups its
// items show; the reactive gating lives in ItemForm.vue.

/** Every optional group in ItemForm.vue's template, in the order it draws them, by the item
 *  fields it edits. */
export const FIELD_GROUPS = {
  tags: ["tags"],
  gameIds: ["gameIds"],
  description: ["shortDescription", "longDescription"],
  allowedClass: ["allowedClass"],
  inlineRepetition: ["inlineRepetition"],
  insignia: ["insigniaShape", "preferredVariant"],
  insigniaSlots: ["insigniaSlots"],
  insigniaRecipe: ["insigniaRecipe"],
  dynamicStats: ["dynamicStats"],
  bonuses: ["bonuses"],
  defaultParams: ["defaultParams"],
  publishes: ["publishes"],
  retirement: ["hideFromPicker", "replacedBy"],
} as const;

export type FieldGroup = keyof typeof FIELD_GROUPS;
