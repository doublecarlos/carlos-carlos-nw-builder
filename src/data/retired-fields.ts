// Item keys the catalog once read and no longer does. A layer or embedded catalog holding one
// still loads: the lint warns that the key does nothing, and export leaves it out.

/** Retired key -> what the lint tells whoever still carries it. */
export const RETIRED_ITEM_FIELDS: Readonly<Record<string, string>> = {
  publishes:
    "publishes no longer does anything; a picker's path now sets the value, so remove it",
};

export const isRetiredItemField = (key: string) =>
  Object.hasOwn(RETIRED_ITEM_FIELDS, key);
