// Every place a catalog entry names an item by id, as one table. The stub lint and the overlay
// canonicalizer both walk it, so a new id-holding field is added here once.
//
// `replacedBy` targets are left out on purpose: a chain through a stub is how a second rename
// is spelled, and collapsing it would drop the seeds of the hops it skips.
import type {
  AuthoredSlot,
  CatalogGroup,
  CatalogOverlay,
  ConditionWhen,
} from "../types";

/** Where ids hide behind a path or a param rather than an item field. */
export interface ItemRefScope {
  /** Context paths holding an item id: an item picker's `path` and an `optionsFrom` param's. */
  paths: ReadonlySet<string>;
  /** `build_parameter` slot ids whose value is an item id. */
  params: ReadonlySet<string>;
}

export function itemRefScope(slots: Iterable<AuthoredSlot>): ItemRefScope {
  const paths = new Set<string>();
  const params = new Set<string>();
  for (const slot of slots) {
    if (slot.type === "item_picker" && slot.path) paths.add(slot.path);
    if (slot.type === "build_parameter" && slot.optionsFrom) {
      paths.add(slot.path);
      params.add(slot.id);
    }
  }
  return { paths, params };
}

export type MapId = (id: string) => string;
/** What one overlay group holds, tombstones aside. */
export type CatalogEntryOf<G extends CatalogGroup> = NonNullable<
  CatalogOverlay[G][string]
>;

/** One field holding item ids. `rewrite` returns `entry` itself when no id changes. */
export interface ItemRefSite<G extends CatalogGroup> {
  /** How a finding names the field. */
  field: string;
  rewrite: (
    entry: CatalogEntryOf<G>,
    map: MapId,
    scope: ItemRefScope,
  ) => CatalogEntryOf<G>;
}

/** `list` with each element passed through `step`; the same array when none changes. */
function mapEach<T>(list: T[] | undefined, step: (value: T) => T) {
  if (!list) return list;
  const out = list.map(step);
  return out.some((value, i) => value !== list[i]) ? out : list;
}

const mapOneOrMany = <T extends string | string[]>(value: T, map: MapId): T =>
  (typeof value === "string" ? map(value) : mapEach(value, map)) as T;

/** Values of `record` under the keys `holds` accepts, mapped; the same record when none
 *  changes. */
function mapValues<V>(
  record: Record<string, V> | undefined,
  holds: (key: string) => boolean,
  map: MapId,
): Record<string, V> | undefined {
  if (!record) return record;
  let out: Record<string, V> | undefined;
  for (const [key, value] of Object.entries(record)) {
    if (!holds(key) || typeof value !== "string") continue;
    const moved = map(value);
    if (moved !== value) (out ??= { ...record })[key] = moved as V;
  }
  return out ?? record;
}

/** Counts re-keyed onto mapped ids. A count already under the new id wins. */
function mapCountKeys(
  counts: Record<string, number>,
  map: MapId,
): Record<string, number> {
  const ids = Object.keys(counts);
  if (ids.every((id) => map(id) === id)) return counts;
  const out: Record<string, number> = {};
  for (const id of ids) {
    const key = map(id);
    if (key === id || !(key in counts)) out[key] = counts[id];
  }
  return out;
}

/** `entry` with `key` set to `value`, or `entry` itself when it already holds that value. */
const withField = <T extends object, K extends keyof T>(
  entry: T,
  key: K,
  value: T[K],
): T => (entry[key] === value ? entry : { ...entry, [key]: value });

/** Leaves that read the context path of their own name. */
const SCALAR_LEAVES = ["class", "role", "damageType"] as const;

/** `when` with every item id it names mapped; the same object when none changes. */
export function mapWhen(
  when: ConditionWhen | undefined,
  map: MapId,
  scope: ItemRefScope,
): ConditionWhen | undefined {
  if (!when || typeof when !== "object") return when;
  let next = when;
  const set = <K extends keyof ConditionWhen>(
    key: K,
    value: ConditionWhen[K],
  ) => (next = withField(next, key, value));

  const item = when.equipped?.item;
  const movedItem = item === undefined ? item : map(item);
  if (movedItem !== item)
    set("equipped", { ...when.equipped, item: movedItem });
  for (const leaf of SCALAR_LEAVES) {
    const value = when[leaf];
    if (value !== undefined && scope.paths.has(leaf))
      set(leaf, mapOneOrMany(value, map));
  }
  const param = when.param;
  if (param?.equals !== undefined && scope.paths.has(param.key)) {
    const equals = mapOneOrMany(param.equals, map);
    if (equals !== param.equals) set("param", { ...param, equals });
  }
  for (const key of ["all", "any"] as const)
    set(
      key,
      mapEach(when[key], (sub) => mapWhen(sub, map, scope) ?? sub),
    );
  set("not", mapWhen(when.not, map, scope));
  return next;
}

/** Every site, by the catalog group its entries live in. */
export const ITEM_REF_SITES: {
  readonly [G in CatalogGroup]: readonly ItemRefSite<G>[];
} = {
  items: [
    {
      field: "preferredVariant",
      rewrite: (item, map) =>
        item.preferredVariant === undefined
          ? item
          : withField(item, "preferredVariant", map(item.preferredVariant)),
    },
    {
      field: "allowedClass",
      rewrite: (item, map) =>
        withField(item, "allowedClass", mapEach(item.allowedClass, map)),
    },
    {
      field: "defaultParams",
      rewrite: (item, map, scope) =>
        withField(
          item,
          "defaultParams",
          mapValues(item.defaultParams, (key) => scope.params.has(key), map),
        ),
    },
  ],
  bonuses: [
    {
      field: "grant condition",
      rewrite: (bonus, map, scope) =>
        withField(
          bonus,
          "grants",
          mapEach(bonus.grants, (grant) => {
            const variants = mapEach(grant.variants, (variant) =>
              withField(variant, "when", mapWhen(variant.when, map, scope)),
            );
            return withField(
              withField(grant, "when", mapWhen(grant.when, map, scope)),
              "variants",
              variants,
            );
          }),
        ),
    },
  ],
  slots: [
    {
      field: "default",
      rewrite: (slot, map) => {
        const holdsItem =
          slot.type === "item_picker" ||
          (slot.type === "build_parameter" && !!slot.optionsFrom);
        if (!holdsItem || typeof slot.default !== "string") return slot;
        return withField(slot, "default", map(slot.default));
      },
    },
    {
      field: "availableWhen",
      rewrite: (slot, map, scope) =>
        slot.type === "item_picker" || slot.type === "item_picker_list"
          ? withField(
              slot,
              "availableWhen",
              mapWhen(slot.availableWhen, map, scope),
            )
          : slot,
    },
  ],
  sectionPresets: [
    {
      field: "choices",
      rewrite: (preset, map) =>
        withField(
          preset,
          "choices",
          mapValues(preset.choices, () => true, map),
        ),
    },
    {
      field: "assignments",
      rewrite: (preset, map) => {
        const assignments = preset.assignments;
        if (!assignments) return preset;
        let out: typeof assignments | undefined;
        for (const [slotId, counts] of Object.entries(assignments)) {
          const moved = mapCountKeys(counts, map);
          if (moved !== counts) (out ??= { ...assignments })[slotId] = moved;
        }
        return out ? { ...preset, assignments: out } : preset;
      },
    },
    {
      field: "params",
      rewrite: (preset, map, scope) =>
        withField(
          preset,
          "params",
          mapValues(preset.params, (key) => scope.params.has(key), map),
        ),
    },
  ],
  sections: [],
  filters: [],
  tags: [],
};

/** `entry` of `group` through every site of that group. */
export function rewriteEntry<G extends CatalogGroup>(
  group: G,
  entry: CatalogEntryOf<G>,
  map: MapId,
  scope: ItemRefScope,
): CatalogEntryOf<G> {
  const sites: readonly ItemRefSite<G>[] = ITEM_REF_SITES[group];
  return sites.reduce((out, site) => site.rewrite(out, map, scope), entry);
}
