// Moves a retired private bonus input onto the shared input or pick the bonus now reads.
import { LOCATION_SLOT } from "./scenario-flags";
import type { ContextWrite, StoredState } from "./stored-state";
import type { BonusValues, InputValue } from "../../../types";

/** What a retired private input's stored value became. */
type RetiredTarget =
  | { kind: "value"; path: string; value: number }
  | { kind: "pick"; slot: string; item: string };

/** A private input a catalog change retired, and the replacement its stored value moves to.
 *  Frozen: a record of what shipped, not a view of `data/slots.json`. */
interface RetiredInput {
  bonus: string;
  input: string;
  /** The stored value the replacement can express. The input's other value is only dropped. */
  when: InputValue;
  becomes: RetiredTarget;
}

export const RETIRED_INPUTS: readonly RetiredInput[] = [
  {
    bonus: "sword-coast-tactician-2",
    input: "active",
    when: true,
    becomes: {
      kind: "pick",
      slot: LOCATION_SLOT,
      item: "location-sword-coast",
    },
  },
  {
    bonus: "fleeting-haste-2",
    input: "active",
    when: false,
    becomes: { kind: "value", path: "shared.actionPoints", value: 1 },
  },
  {
    bonus: "master-cruelty",
    input: "active",
    when: false,
    becomes: { kind: "value", path: "shared.stamina", value: 0.5 },
  },
  {
    bonus: "master-s-precision",
    input: "active",
    when: true,
    becomes: { kind: "value", path: "shared.stamina", value: 0.5 },
  },
  {
    bonus: "trainer-s-restoration",
    input: "active",
    when: true,
    becomes: { kind: "value", path: "shared.actionPoints", value: 1 },
  },
];

/**
 * A build's stored private inputs with the retired ones dropped: the value a `RETIRED_INPUTS`
 * entry names lands on its replacement unless that already holds one, while the input's other
 * value is dropped with it, as it has no replacement. Returns `state` unchanged when no
 * retired input is stored.
 */
export function migrateRetiredInputs(state: StoredState): StoredState {
  let choices = state.choices;
  let bonusValues = state.bonusValues;
  const writes: ContextWrite[] = [];
  for (const { bonus, input, when, becomes } of RETIRED_INPUTS) {
    const stored = bonusValues[bonus]?.input?.[input];
    if (stored === undefined) continue;
    bonusValues = withoutInput(bonusValues, bonus, input);
    if (stored !== when) continue;
    if (becomes.kind === "value")
      writes.push({ path: becomes.path, value: becomes.value });
    else if (!choices[becomes.slot])
      choices = { ...choices, [becomes.slot]: becomes.item };
  }
  if (bonusValues === state.bonusValues) return state;
  return {
    ...state,
    choices,
    bonusValues,
    contextWrites: [...state.contextWrites, ...writes],
  };
}

/** `bonusValues` without one bonus input, dropping containers it leaves empty. */
function withoutInput(
  bonusValues: Record<string, BonusValues>,
  bonusId: string,
  input: string,
): Record<string, BonusValues> {
  const values = bonusValues[bonusId]!;
  const { [input]: _dropped, ...kept } = values.input!;
  const { input: _inputs, ...rest } = values;
  const next: BonusValues = Object.keys(kept).length
    ? { ...rest, input: kept }
    : rest;
  const out = { ...bonusValues };
  if (Object.keys(next).length) out[bonusId] = next;
  else delete out[bonusId];
  return out;
}
