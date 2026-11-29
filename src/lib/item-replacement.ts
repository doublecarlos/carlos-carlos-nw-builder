// An `Item.replacedBy` entry is either a bare item id or an `ItemReplacement` carrying seed
// values. Every reader goes through these helpers so the two shapes stay interchangeable, the
// same convention bonus-attachment.ts keeps for `Item.bonuses`.
import type { BonusValues, Item, ItemReplacement, StatValues } from "../types";

/** Cap on `replacedBy` hops: a longer chain is authoring damage, not a real case. */
export const REPLACEMENT_DEPTH = 8;

export const replacementIdOf = (entry: string | ItemReplacement): string =>
  typeof entry === "string" ? entry : entry.item;

/** Values this replacement carries forward; a bare id carries none. */
export const replacementValuesOf = (
  entry: string | ItemReplacement,
): StatValues => (typeof entry === "string" ? {} : (entry.values ?? {}));

/** Bonus settings this replacement carries forward; a bare id carries none. */
export const replacementBonusValuesOf = (
  entry: string | ItemReplacement,
): Record<string, BonusValues> =>
  typeof entry === "string" ? {} : (entry.bonusValues ?? {});

/** Whether this hop is applied without asking: a rename or other stat-neutral swap. */
export const isAutoReplacement = (entry: string | ItemReplacement): boolean =>
  typeof entry !== "string" && entry.autoReplace === true;

/** Whether `item` is an `autoReplace` stub: an old id kept only to forward to its replacement. */
export const isAutoStub = (item: Item | null | undefined): boolean =>
  !!item?.replacedBy && isAutoReplacement(item.replacedBy);
