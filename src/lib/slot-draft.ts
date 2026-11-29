// The draft <-> Slot conversion for SlotForm.vue (see bonus-draft.ts for the pattern).
//
// One draft covers every `Slot` variant: a `type` plus the union of all variants' fields.
// `toSlot` writes only the active type's fields, and `TYPE_FIELDS` says which blocks each type
// shows.
import {
  putIfSet,
  numberOrUnset,
  fieldDiffLabel,
  type DiffCheck,
} from "./draft-fields";
import {
  BONUS_ONLY_LEAVES,
  STABLE_ROLE_FILTER,
  checkSlotAvailability,
  checkSlotParent,
  validateSlotDefaults,
} from "../data/catalog-lint";
import { LABELED_SLOT_TYPES, categoryLabel } from "../data/db";
import {
  LEAF_TYPES,
  rowsToWhen,
  whenIsRepresentable,
  whenRowsComplete,
  whenToRows,
  type ConditionRow,
} from "../engine/condition-draft";
import type {
  Authored,
  AuthoredSlot,
  BuildParameterSlot,
  ConditionWhen,
  Db,
  InputDef,
  ItemPickerListSlot,
  ItemPickerSlot,
  NumberControl,
  PointAssignmentSlot,
  SeparatorSlot,
  Slot,
  SlotSection,
  StableRole,
  TextSlot,
} from "../types";

type Scaler = NonNullable<BuildParameterSlot["scaler"]>;

export interface OptionRow {
  value: string;
  label: string;
}

/** The section "Make shared" files a new shared input under, created along with it when the
 *  catalog has none. The build editor shows it while the build uses one of its inputs. */
export const SHARED_INPUTS_SECTION: SlotSection = {
  id: "shared",
  label: "Shared inputs",
  slotIds: [],
};

/** A new shared input `id` defined as bonus input `name` was, for "Make shared". Its id
 *  doubles as its path, and it is labeled as the input was, else by its name. */
export function sharedInputSlot(
  id: string,
  name: string,
  def: InputDef,
): BuildParameterSlot {
  const label = def.label || name;
  const slot: BuildParameterSlot = {
    id,
    label,
    section: SHARED_INPUTS_SECTION.id,
    type: "build_parameter",
    paramType: def.type,
    path: id,
    sharedInput: true,
    default: def.default,
  };
  if (def.type === "boolean") return slot;
  putIfSet(slot, "min", def.min);
  putIfSet(slot, "max", def.max);
  putIfSet(slot, "step", def.step);
  putIfSet(slot, "presets", def.presets);
  putIfSet(slot, "control", def.control);
  return slot;
}

/** The field blocks each slot type is authored with, rendered in order by the form. */
export type SlotFieldGroup =
  | "param"
  | "selector"
  | "filter"
  | "itemDefault"
  | "pickerFlags"
  | "pickerPath"
  | "toggleable"
  | "defaultRows"
  | "stable"
  | "availability"
  | "parent"
  | "text";

export const TYPE_FIELDS: Record<Slot["type"], SlotFieldGroup[]> = {
  build_parameter: ["param"],
  item_picker: [
    "selector",
    "itemDefault",
    "parent",
    "pickerPath",
    "pickerFlags",
    "stable",
    "availability",
  ],
  item_picker_list: ["selector", "defaultRows", "toggleable", "availability"],
  point_assignment: ["filter"],
  separator: [],
  text: ["text"],
};

/** The type picker's options, in order. */
export const SLOT_TYPE_OPTIONS: { value: Slot["type"]; label: string }[] = [
  { value: "build_parameter", label: "build parameter" },
  { value: "item_picker", label: "item picker" },
  { value: "item_picker_list", label: "item picker list" },
  { value: "point_assignment", label: "point assignment" },
  { value: "separator", label: "separator" },
  { value: "text", label: "text" },
];

/** The condition leaves `availableWhen` can read. */
export const AVAILABILITY_LEAF_TYPES = LEAF_TYPES.filter(
  (type) => !(type in BONUS_ONLY_LEAVES),
);

/** What a message calls a slot of this type. */
export function nounOf(type: Slot["type"]): string {
  return type === "build_parameter" ? "parameter" : "slot";
}

/** The category label a draft would read when its own label is blank, or undefined when it
 *  has none: a parameter, a slot selecting by tags, or an unlabeled category. */
export function draftCategoryLabel(
  local: SlotDraft,
  db: Db,
): string | undefined {
  const byTags =
    local.type !== "point_assignment" && local.selectorSource === "tags";
  const filter = byTags ? undefined : local.filter.trim();
  return categoryLabel(local.type, filter, db.filterLabels);
}

export interface SlotDraft {
  type: Slot["type"];
  label: string;
  /** See `ItemPickerSlot.rowLabel`; blank reads `label`. */
  rowLabel: string;
  section: string;
  // --- build_parameter --------------------------------------------------------------------
  paramType: BuildParameterSlot["paramType"];
  path: string;
  /** Held loosely in the draft: `toSlot` casts back per `paramType`, so switching type
   *  mid-edit can't leave a number sitting in a boolean's `default`. `string | number`
   *  rather than `string` because Vue's `v-model` casts to a number by itself on an
   *  `<input type="number">`, so these fields start as strings and become numbers as soon
   *  as they are typed into. */
  default: string | number;
  /** Which way the option set is authored. A three-way choice rather than two independent
   *  fields so `options` XOR `optionsFrom`, and `filter` XOR `tags` within it, are structurally
   *  impossible to violate from this form; `validateSlots` still enforces both for data
   *  arriving from a file. */
  optionsSource: "inline" | "tags" | "filter";
  options: OptionRow[];
  optionsFromTags: string;
  optionsFromFilter: string;
  allowEmpty: boolean;
  min: string | number;
  max: string | number;
  step: string | number;
  presets: string;
  /** `number` only: `value = label` pairs, comma-separated, e.g. `1 = Minion, 6 = Boss`. */
  valueLabels: string;
  /** `number` only. Empty leaves it to the bounds: a stepper when both are set. */
  control: "" | NumberControl;
  /** See `BuildParameterSlot.sharedInput` and `ItemPickerSlot.sharedInput`. A shared slot is
   *  never quick, a scaler or switched off, so those fields are kept only for switching back. */
  sharedInput: boolean;
  /** Empty means the parameter is not a scaler; see `BuildParameterSlot.scaler`. The filter
   *  and tag lists are comma-separated like `optionsFromTags`. */
  scalerMode: "" | Scaler["mode"];
  scalerFilters: string;
  scalerTags: string;
  // --- item_picker / item_picker_list / point_assignment -----------------------------------
  /** `filter` XOR `tags`, shaped like `optionsSource`. `point_assignment` always uses a filter. */
  selectorSource: "filter" | "tags";
  filter: string;
  tags: string;
  // --- item_picker -------------------------------------------------------------------------
  /** The item id a new build starts on, kept apart from the param `default`. */
  /** `ItemPickerSlot.path`. Its own field rather than `path`, so switching a parameter draft
   *  to a picker never turns the parameter's path into one the pick feeds. */
  pickerPath: string;
  itemDefault: string;
  disallowEmpty: boolean;
  hidePreview: boolean;
  /** The id of the slot this one nests under, or empty for a top-level slot. */
  parent: string;
  /** Shared with `item_picker_list`, which hands it to every row. */
  toggleable: boolean;
  /** Shared with `build_parameter`: both render in the quick strip. */
  quick: boolean;
  /** Empty when the row is not part of the stable. */
  stableRole: "" | StableRole;
  stableGroup: string | number;
  stableIndex: string | number;
  // --- item_picker_list ---------------------------------------------------------------------
  defaultRows: string | number;
  // --- item_picker / item_picker_list: availableWhen ----------------------------------------
  /** As condition rows, or as raw JSON when the rows cannot express it. */
  whenMode: "rows" | "json";
  when: ConditionRow[];
  whenJson: string;
  // --- text ---------------------------------------------------------------------------------
  text: string;
}

/** Every variant's fields, all optional. `type` and `default` differ per variant, so they are
 *  read off the narrowed slot instead. */
type SlotFields = Partial<
  Omit<ItemPickerSlot, "type" | "default"> &
    Omit<ItemPickerListSlot, "type"> &
    Omit<BuildParameterSlot, "type" | "default"> &
    Omit<PointAssignmentSlot, "type"> &
    Omit<SeparatorSlot, "type"> &
    Omit<TextSlot, "type">
>;

export function buildDraft(slot: AuthoredSlot | null | undefined): SlotDraft {
  const source = (slot ?? {}) as SlotFields;
  const representable = whenIsRepresentable(source.availableWhen);
  return {
    type: slot?.type ?? "build_parameter",
    label: source.label ?? "",
    rowLabel: source.rowLabel ?? "",
    section: source.section ?? "",
    paramType: source.paramType ?? "number",
    path: slot?.type === "item_picker" ? "" : (source.path ?? ""),
    pickerPath: slot?.type === "item_picker" ? (slot.path ?? "") : "",
    default:
      slot?.type === "build_parameter" && slot.default != null
        ? String(slot.default)
        : "",
    optionsSource: source.optionsFrom
      ? source.optionsFrom.tags?.length
        ? "tags"
        : "filter"
      : "inline",
    options: (source.options ?? []).map((option) => ({
      value: option.value,
      label: option.label,
    })),
    optionsFromTags: (source.optionsFrom?.tags ?? []).join(", "),
    optionsFromFilter: source.optionsFrom?.filter ?? "",
    allowEmpty: source.allowEmpty ?? false,
    min: source.min == null ? "" : String(source.min),
    max: source.max == null ? "" : String(source.max),
    step: source.step == null ? "" : String(source.step),
    presets: (source.presets ?? []).join(", "),
    valueLabels: Object.entries(source.valueLabels ?? {})
      .map(([value, label]) => `${value} = ${label}`)
      .join(", "),
    control: source.control ?? "",
    sharedInput: source.sharedInput ?? false,
    scalerMode: source.scaler?.mode ?? "",
    scalerFilters: (source.scaler?.applies?.filter ?? []).join(", "),
    scalerTags: (source.scaler?.applies?.tags ?? []).join(", "),
    selectorSource: source.tags?.length ? "tags" : "filter",
    filter: source.filter ?? "",
    tags: (source.tags ?? []).join(", "),
    itemDefault: slot?.type === "item_picker" ? (slot.default ?? "") : "",
    disallowEmpty: source.disallowEmpty ?? false,
    hidePreview: source.hidePreview ?? false,
    parent: source.parent ?? "",
    toggleable: source.toggleable ?? false,
    quick: source.quick ?? false,
    stableRole: source.stable?.role ?? "",
    stableGroup:
      source.stable?.group == null ? "" : String(source.stable.group),
    stableIndex:
      source.stable?.index == null ? "" : String(source.stable.index),
    defaultRows: source.defaultRows == null ? "" : String(source.defaultRows),
    whenMode: representable ? "rows" : "json",
    when: representable ? whenToRows(source.availableWhen) : [],
    whenJson: source.availableWhen
      ? JSON.stringify(source.availableWhen, null, 2)
      : "",
    text: source.text ?? "",
  };
}

/**
 * Swaps the `availableWhen` editor between rows and raw JSON, in place. Returns why it could
 * not, or "" when it did: a condition the rows cannot express stays in JSON.
 */
export function switchWhenMode(local: SlotDraft): string {
  if (local.whenMode === "rows") {
    const when = rowsToWhen(local.when);
    local.whenJson = Object.keys(when).length
      ? JSON.stringify(when, null, 2)
      : "";
    local.whenMode = "json";
    return "";
  }
  const text = local.whenJson.trim();
  if (!text) {
    local.when = [];
    local.whenMode = "rows";
    return "";
  }
  try {
    const when: unknown = JSON.parse(text);
    if (!whenIsRepresentable(when as ConditionWhen))
      return "That condition is too complex for the form. Keeping it as JSON.";
    local.when = whenToRows(when as ConditionWhen);
    local.whenMode = "rows";
    return "";
  } catch (err: unknown) {
    return `That condition is not valid JSON: ${err instanceof Error ? err.message : String(err)}`;
  }
}

/** The authored `availableWhen`, or undefined. Throws on invalid JSON, which
 *  `slotSaveError` reports first. */
function availableWhenOf(local: SlotDraft): ConditionWhen | undefined {
  if (local.whenMode === "json") {
    const text = local.whenJson.trim();
    return text ? (JSON.parse(text) as ConditionWhen) : undefined;
  }
  const when = rowsToWhen(local.when);
  return Object.keys(when).length ? when : undefined;
}

/** Whether a brand-new draft holds anything worth saving. */
export function hasContent(local: SlotDraft): boolean {
  return Boolean(
    local.label.trim() ||
    local.path.trim() ||
    local.filter.trim() ||
    local.tags.trim() ||
    local.text.trim(),
  );
}

export const isNumeric = (paramType: BuildParameterSlot["paramType"]) =>
  paramType === "number" || paramType === "percent";

/** `Number(raw)` when the string/number holds a real value, else `undefined`: like
 *  `numberOrUnset`, but a slot draft's numeric fields are `string | number`, never `null`,
 *  since they start as ordinary text fields rather than a cleared-to-null number input. */
const number = (raw: string | number): number | undefined =>
  numberOrUnset(raw === "" ? null : raw);

const commaList = (raw: string): string[] =>
  raw
    .split(",")
    .map((part) => part.trim())
    .filter(Boolean);

/** Resolved slot id, threaded the same way `item-draft.ts`'s `ItemDraftContext` is: the
 *  source's own once one exists, otherwise whatever the form's `computeId` worked out. */
export interface SlotDraftContext {
  id: string;
}

/** The `filter` XOR `tags` selector the three item-selecting types share. */
function putSelector(
  slot: { filter?: string; tags?: string[] },
  local: SlotDraft,
) {
  if (local.selectorSource === "tags")
    putIfSet(slot, "tags", commaList(local.tags));
  else putIfSet(slot, "filter", local.filter.trim());
}

/** Fields common to every variant. */
interface SlotCommon {
  id: string;
  section: string;
  label: string;
  rowLabel: string;
}

/** One builder per slot type, each writing only its own type's fields. */
const BUILDERS: {
  [T in Slot["type"]]: (
    local: SlotDraft,
    common: SlotCommon,
  ) => Extract<AuthoredSlot, { type: T }>;
} = {
  build_parameter: (local, common) => {
    const slot: BuildParameterSlot = {
      id: common.id,
      label: common.label,
      section: common.section,
      type: "build_parameter",
      paramType: local.paramType,
      path: local.path.trim(),
    };
    putIfSet(slot, "rowLabel", common.rowLabel);
    if (local.sharedInput) slot.sharedInput = true;
    else if (local.quick) slot.quick = true;

    // Cast `default` by `paramType`, so a boolean param never stores the string "true".
    if (local.paramType === "boolean") {
      slot.default = String(local.default) === "true";
    } else if (isNumeric(local.paramType)) {
      putIfSet(slot, "default", number(local.default));
      putIfSet(slot, "min", number(local.min));
      putIfSet(slot, "max", number(local.max));
      putIfSet(slot, "step", number(local.step));
      const presets = local.presets
        .split(",")
        .map((part) => number(part))
        .filter((value): value is number => value !== undefined);
      putIfSet(slot, "presets", presets);
      if (local.paramType === "number" && local.control)
        slot.control = local.control;
      if (local.paramType === "number")
        putIfSet(slot, "valueLabels", parseValueLabels(local.valueLabels));
      if (local.scalerMode && !local.sharedInput) {
        const applies: NonNullable<Scaler["applies"]> = {};
        putIfSet(applies, "filter", commaList(local.scalerFilters));
        putIfSet(applies, "tags", commaList(local.scalerTags));
        slot.scaler = { mode: local.scalerMode };
        putIfSet(slot.scaler, "applies", applies);
      }
    } else {
      slot.default = String(local.default);
      if (local.optionsSource === "inline") {
        const options = local.options
          .filter((row) => row.label.trim())
          .map((row) => ({ value: row.value, label: row.label.trim() }));
        putIfSet(slot, "options", options);
      } else {
        slot.optionsFrom =
          local.optionsSource === "tags"
            ? { tags: commaList(local.optionsFromTags) }
            : { filter: local.optionsFromFilter.trim() };
      }
      if (local.allowEmpty) slot.allowEmpty = true;
    }
    return slot;
  },
  item_picker: (local, common) => {
    const slot: Authored<ItemPickerSlot> = {
      id: common.id,
      section: common.section,
      type: "item_picker",
    };
    putIfSet(slot, "label", common.label);
    putIfSet(slot, "rowLabel", common.rowLabel);
    putSelector(slot, local);
    putIfSet(slot, "default", local.itemDefault.trim());
    putIfSet(slot, "availableWhen", availableWhenOf(local));
    putIfSet(slot, "parent", local.parent);
    putIfSet(slot, "path", local.pickerPath.trim());
    if (local.disallowEmpty) slot.disallowEmpty = true;
    if (local.hidePreview) slot.hidePreview = true;
    if (local.sharedInput) slot.sharedInput = true;
    else {
      if (local.toggleable) slot.toggleable = true;
      if (local.quick) slot.quick = true;
    }
    if (local.stableRole) {
      const group = number(local.stableGroup);
      slot.stable = { group: group ?? 0, role: local.stableRole };
      putIfSet(slot.stable, "index", number(local.stableIndex));
    }
    return slot;
  },
  item_picker_list: (local, common) => {
    const slot: Authored<ItemPickerListSlot> = {
      id: common.id,
      section: common.section,
      type: "item_picker_list",
    };
    putIfSet(slot, "label", common.label);
    putIfSet(slot, "rowLabel", common.rowLabel);
    putSelector(slot, local);
    putIfSet(slot, "defaultRows", number(local.defaultRows));
    if (local.toggleable) slot.toggleable = true;
    putIfSet(slot, "availableWhen", availableWhenOf(local));
    return slot;
  },
  point_assignment: (local, common) => {
    const slot: Authored<PointAssignmentSlot> = {
      id: common.id,
      section: common.section,
      type: "point_assignment",
      filter: local.filter.trim(),
    };
    putIfSet(slot, "label", common.label);
    putIfSet(slot, "rowLabel", common.rowLabel);
    return slot;
  },
  separator: (_local, common) => {
    const slot: SeparatorSlot = {
      id: common.id,
      section: common.section,
      type: "separator",
    };
    putIfSet(slot, "label", common.label);
    return slot;
  },
  text: (local, common) => {
    const slot: TextSlot = {
      id: common.id,
      section: common.section,
      type: "text",
      text: local.text.trim(),
    };
    putIfSet(slot, "label", common.label);
    return slot;
  },
};

export function toSlot(local: SlotDraft, ctx: SlotDraftContext): AuthoredSlot {
  const common: SlotCommon = {
    id: ctx.id,
    section: local.section,
    label: local.label.trim(),
    rowLabel: local.rowLabel.trim(),
  };
  return BUILDERS[local.type](local, common);
}

const CHECKS: DiffCheck<AuthoredSlot>[] = [
  (old, nw) => (old.type !== nw.type ? `edit type to "${nw.type}"` : null),
  (old, nw) =>
    old.label === nw.label
      ? null
      : nw.label === undefined
        ? "clear label"
        : `edit label to "${nw.label}"`,
  (old, nw) => {
    const from = (old as { rowLabel?: string }).rowLabel;
    const to = (nw as { rowLabel?: string }).rowLabel;
    if (from === to) return null;
    return to === undefined ? "clear row label" : `edit row label to "${to}"`;
  },
  (old, nw) =>
    old.section !== nw.section ? `move to section "${nw.section}"` : null,
  (old, nw) =>
    (old as BuildParameterSlot).path !== (nw as BuildParameterSlot).path
      ? `edit path to "${(nw as BuildParameterSlot).path}"`
      : null,
  (old, nw) =>
    (old as BuildParameterSlot).paramType !==
    (nw as BuildParameterSlot).paramType
      ? `edit value type to "${(nw as BuildParameterSlot).paramType}"`
      : null,
  (old, nw) =>
    JSON.stringify((old as ItemPickerSlot).filter) !==
      JSON.stringify((nw as ItemPickerSlot).filter) ||
    JSON.stringify((old as ItemPickerSlot).tags) !==
      JSON.stringify((nw as ItemPickerSlot).tags)
      ? "edit item filter or tags"
      : null,
  (old, nw) =>
    JSON.stringify((old as BuildParameterSlot).options) !==
    JSON.stringify((nw as BuildParameterSlot).options)
      ? "edit options"
      : null,
  (old, nw) =>
    !!(old as BuildParameterSlot).allowEmpty !==
    !!(nw as BuildParameterSlot).allowEmpty
      ? (nw as BuildParameterSlot).allowEmpty
        ? "allow empty"
        : "require a value"
      : null,
  (old, nw) =>
    (old as TextSlot).text !== (nw as TextSlot).text ? "edit text" : null,
  (old, nw) =>
    (old as BuildParameterSlot).default !== (nw as BuildParameterSlot).default
      ? "edit default"
      : null,
  (old, nw) =>
    JSON.stringify((old as ItemPickerSlot).stable) !==
    JSON.stringify((nw as ItemPickerSlot).stable)
      ? "edit stable settings"
      : null,
  (old, nw) =>
    Boolean((old as BuildParameterSlot).sharedInput) !==
    Boolean((nw as BuildParameterSlot).sharedInput)
      ? (nw as BuildParameterSlot).sharedInput
        ? "make shared"
        : "stop being shared"
      : null,
  (old, nw) =>
    JSON.stringify((old as BuildParameterSlot).scaler) !==
    JSON.stringify((nw as BuildParameterSlot).scaler)
      ? "edit scaler"
      : null,
  (old, nw) =>
    JSON.stringify((old as ItemPickerSlot).availableWhen) !==
    JSON.stringify((nw as ItemPickerSlot).availableWhen)
      ? "edit availability condition"
      : null,
  (old, nw) =>
    (old as ItemPickerSlot).parent !== (nw as ItemPickerSlot).parent
      ? (nw as ItemPickerSlot).parent
        ? `nest under "${(nw as ItemPickerSlot).parent}"`
        : "stop nesting"
      : null,
  (old, nw) =>
    (old as BuildParameterSlot).control !== (nw as BuildParameterSlot).control
      ? `edit control to "${(nw as BuildParameterSlot).control ?? "stepper if bounded"}"`
      : null,
];

export function diffLabel(oldJson: string, newJson: string): string {
  return fieldDiffLabel(CHECKS, oldJson, newJson, "edit slot");
}

/** The slots a slot in `section` can nest under: its top-level item pickers, other than itself. */
export function parentOptions(
  db: Db,
  section: string,
  ownId: string,
): { value: string; label: string }[] {
  return db.authoredSlots
    .filter(
      (slot) =>
        slot.type === "item_picker" &&
        slot.section === section &&
        slot.id !== ownId &&
        !slot.parent,
    )
    .map((slot) => ({
      value: slot.id,
      label: db.slotById.get(slot.id)?.label || slot.id,
    }));
}

/** The context path this draft stores or feeds, blank for a type that has none. */
export function draftPath(local: SlotDraft): string {
  if (local.type === "build_parameter") return local.path.trim();
  if (local.type === "item_picker") return local.pickerPath.trim();
  return "";
}

/** The other slot already sitting on this `path`, if any: a parameter storing it or a picker
 * feeding it. Two slots on one path silently fight over its value, so this blocks the save
 * outright rather than leaving it to the lint drawer to report after the damage is saved. */
export function findPathConflict(
  local: SlotDraft,
  db: Db,
  ownId: string,
): string | null {
  const path = draftPath(local);
  if (!path) return null;
  const clash = db.slots.find(
    (slot) =>
      (slot.type === "build_parameter" || slot.type === "item_picker") &&
      slot.path === path &&
      slot.id !== ownId,
  );
  return clash ? clash.id : null;
}

/**
 * Why this draft cannot be saved yet, or null when it can. Gates both the live-edit emit and
 * Save, and reuses the lint's own checks where they apply.
 */
export function slotSaveError(
  local: SlotDraft,
  db: Db,
  ownId: string,
): string | null {
  const noun = nounOf(local.type);
  if (!local.section) return `The ${noun} needs a section.`;
  if (
    LABELED_SLOT_TYPES.includes(local.type) &&
    !local.label.trim() &&
    !draftCategoryLabel(local, db)
  )
    return local.type === "build_parameter"
      ? `The ${noun} needs a label.`
      : `The ${noun} needs a label, or an item category that has one.`;

  if (local.type === "build_parameter" && !local.path.trim())
    return "The parameter needs a path.";
  const clash = findPathConflict(local, db, ownId);
  if (clash)
    return `Path "${draftPath(local)}" is already used by ${clash}; the two would silently share one value.`;
  if (local.type === "point_assignment" && !local.filter.trim())
    return "The slot needs an item category.";
  if (local.type === "text" && !local.text.trim())
    return "The slot needs some text.";
  if (local.type === "item_picker" || local.type === "item_picker_list") {
    const hasSelector =
      local.selectorSource === "tags"
        ? commaList(local.tags).length > 0
        : Boolean(local.filter.trim());
    if (!hasSelector) return "The slot needs an item category or tags.";
  }
  if (local.type === "item_picker" || local.type === "item_picker_list") {
    if (local.whenMode === "json") {
      try {
        const text = local.whenJson.trim();
        if (text) JSON.parse(text);
      } catch (err: unknown) {
        return `"Available when" is not valid JSON: ${err instanceof Error ? err.message : String(err)}`;
      }
    } else if (!whenRowsComplete(local.when)) {
      return "Finish or remove the half-filled condition under “Available when”.";
    }
  }
  if (local.type === "item_picker" && local.stableRole) {
    const wanted = STABLE_ROLE_FILTER[local.stableRole];
    if (local.selectorSource !== "filter" || local.filter.trim() !== wanted)
      return `A stable "${local.stableRole}" row must select the "${wanted}" filter.`;
    if (number(local.stableGroup) === undefined)
      return "A stable row needs a group number.";
    if (
      local.stableRole === "insignia" &&
      number(local.stableIndex) === undefined
    )
      return "A stable insignia row needs a position.";
  }

  const slot = toSlot(local, { id: ownId });
  if (slot.type === "item_picker" && slot.default) {
    const [finding] = validateSlotDefaults([slot], db.items);
    if (finding) return finding.message;
  }
  const refs = { items: db.items, bonuses: db.bonuses, slots: db.slots };
  const [unavailable] = checkSlotAvailability(slot, refs);
  if (unavailable) return unavailable;
  const [badParent] = checkSlotParent(slot, refs);
  return badParent ?? null;
}

/** `value = label` pairs as typed, in their order. A pair missing either side is dropped. */
function parseValueLabels(text: string): Record<string, string> | undefined {
  const pairs = text.split(",").flatMap((part) => {
    const [value, ...rest] = part.split("=");
    const key = number(value ?? "");
    const label = rest.join("=").trim();
    return key !== undefined && label ? [[String(key), label] as const] : [];
  });
  return pairs.length ? Object.fromEntries(pairs) : undefined;
}
