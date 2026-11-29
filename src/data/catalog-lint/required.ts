// Slots and sections that code depends on, and the stable reference slots.

import type {
  AuthoredSlot,
  SlotSection,
  LintFinding,
  StableRole,
} from "../../types";
import { REQUIRED_SLOT_IDS, gameImportReferences } from "../../lib/demo-slots";
import { base } from "../catalog";
import { ENGINE_PARAM_PATHS } from "./params";
import { NW_SLOTS } from "../data";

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
