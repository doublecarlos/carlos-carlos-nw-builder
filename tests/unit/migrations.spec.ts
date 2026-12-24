// The frozen migration table. Every step promises to be idempotent, since `normalize` runs over
// builds that have already been through it on every load.
import { describe, expect, it } from "vitest";
import fixtures from "./fixture.json";
import * as catalog from "../../src/data/catalog";
import {
  MIGRATIONS,
  migrateBuild,
  migrateOverlay,
} from "../../src/storage/migrations/format";
import { deepEqual } from "../../src/lib/deep-equal";
import { coerceStored } from "../../src/storage/storage";

/** A build in every retired shape at once, so each build step has work to do. */
const LEGACY = {
  context: { class: "warlock" },
  choices: {
    "misc.misc4": "some-item",
    "options.location": "location-chult",
    "options.scenario#2": "enemy-type-boss",
    "reinforcements.jewel2": "some-jewel",
  },
  values: { "misc.misc4": { power: 5, "proc:crit": 0.1 } },
  bonusValues: { "sword-coast-tactician-2": { input: { active: true } } },
  occurrenceInputs: { "master-cruelty": { "master-cruelty": 0 } },
  listRows: { "options.scenario": 2 },
};

/** An overlay whose preset, item and slot are in every retired shape an overlay step moves. */
const LEGACY_OVERLAY = catalog.normalizeOverlay({
  items: {
    kit: { id: "kit", name: "Kit", filter: "reinforcement_armor_kit" },
  },
  sectionPresets: {
    p: {
      id: "p",
      label: "P",
      section: "misc",
      choices: { "misc.misc2": "a", "options.scenario#1": "enemy-type-boss" },
      values: { "misc.misc2": { power: 3, "proc:crit": 0.2 } },
    },
  },
});

const builds: [string, Record<string, unknown>][] = [
  ["legacy build", LEGACY],
  ...(
    fixtures as unknown as { name: string; build: Record<string, unknown> }[]
  ).map(({ name, build }): [string, Record<string, unknown>] => [name, build]),
];

/** The names of the steps whose second run over `start` changes what the first produced, and
 * of those that leave a sample they should move unchanged. */
function misbehaving<T>(
  start: T,
  steps: { name: string; step?: (value: T) => T }[],
  expectWork: boolean,
): { repeats: string[]; idle: string[] } {
  const repeats: string[] = [];
  const idle: string[] = [];
  let value = start;
  for (const { name, step } of steps) {
    if (!step) continue;
    const once = step(value);
    if (!deepEqual(step(once), once)) repeats.push(name);
    if (expectWork && deepEqual(once, value)) idle.push(name);
    value = once;
  }
  return { repeats, idle };
}

const buildSteps = MIGRATIONS.map(({ name, build }) => ({ name, step: build }));
const overlaySteps = MIGRATIONS.map(({ name, overlay }) => ({
  name,
  step: overlay,
}));

describe("MIGRATIONS", () => {
  it.each(builds)("runs each build step idempotently over %s", (_, raw) => {
    expect(misbehaving(coerceStored(raw), buildSteps, false).repeats).toEqual(
      [],
    );
  });

  it.each(builds)("folds %s twice to the same state as once", (_, raw) => {
    const once = migrateBuild(coerceStored(raw));
    expect(migrateBuild(once)).toEqual(once);
  });

  // Without this the checks above could pass on a sample no step touches.
  it("gives every build step work in the legacy sample", () => {
    expect(misbehaving(coerceStored(LEGACY), buildSteps, true).idle).toEqual(
      [],
    );
  });

  it("runs each overlay step idempotently, each with work to do", () => {
    expect(misbehaving(LEGACY_OVERLAY, overlaySteps, true)).toEqual({
      repeats: [],
      idle: [],
    });
    const once = migrateOverlay(LEGACY_OVERLAY);
    expect(migrateOverlay(once)).toEqual(once);
  });
});
