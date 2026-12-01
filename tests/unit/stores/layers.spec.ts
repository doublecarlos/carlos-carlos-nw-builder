// Tests for stores/layers.ts: create/duplicate/delete/reorder, enable/disable,
// target and edit layers, allocatableIds, persistence.
import { describe, expect, it, vi } from "vitest";
import type { AppMeta, SectionPreset } from "../../../src/types";

async function freshStores() {
  vi.resetModules();
  // The stores get a fresh `storage/idb` from `resetModules`, so the shims are loaded after
  // it: a `setBackend` bound to this file's own import would land on the stale instance and
  // leave the stores reaching for an IndexedDB the node environment has not got.
  const { installWindowShim, installIdbShim } = await import("./window-shim");
  installWindowShim();
  installIdbShim();
  const layers = await import("../../../src/stores/layers");
  const selection = await import("../../../src/stores/selection");
  const trash = await import("../../../src/stores/trash");
  layers._setLoading(false);
  return { layers, selection, trash };
}

describe("layers store", () => {
  it("ensureTargetLayer creates Layer 1 when empty", async () => {
    const { layers } = await freshStores();
    const l = layers.ensureTargetLayer();
    expect(l.name).toBe("Layer 1");
    expect(layers.layers.value.length).toBe(1);
  });

  it("createLayer names sequentially", async () => {
    const { layers } = await freshStores();
    const l1 = layers.createLayer();
    const l2 = layers.createLayer();
    expect(l1.name).toBe("Layer 1");
    expect(l2.name).toBe("Layer 2");
  });

  it("createLayer names sequentially after a middle delete", async () => {
    const { layers } = await freshStores();
    layers.createLayer("A");
    layers.createLayer("B");
    layers.createLayer("C");
    layers.deleteLayer("B");
    const l = layers.createLayer();
    // Should count existing layers, not reuse the gap.
    expect(l.name).toMatch(/^Layer \d+$/);
  });

  it("duplicateLayer copies and appends", async () => {
    const { layers } = await freshStores();
    const orig = layers.createLayer("Original");
    layers.duplicateLayer(orig.id);
    expect(layers.layers.value.length).toBe(2);
    const copy = layers.layers.value.find((l) => l.name === "Original copy");
    expect(copy).toBeDefined();
  });

  it("deleteLayer moves to trash", async () => {
    const { layers, trash } = await freshStores();
    layers.createLayer("A");
    layers.createLayer("B");
    const idB = layers.layers.value.find((l) => l.name === "B")!.id;
    layers.deleteLayer(idB);
    expect(layers.layers.value.every((l) => l.id !== idB)).toBe(true);
    expect(trash.trashed.value.some((e) => e.item.id === idB)).toBe(true);
  });

  it("deleteLayer deletes the last layer without replacement", async () => {
    const { layers, trash } = await freshStores();

    // ensureTargetLayer creates Layer 1 when empty.
    const old = layers.ensureTargetLayer();
    expect(layers.layers.value.length).toBe(1);

    layers.deleteLayer(old.id);

    // The old layer should be in trash.
    expect(trash.trashed.value.some((e) => e.item.id === old.id)).toBe(true);

    // There should be no layers left.
    expect(layers.layers.value.length).toBe(0);
  });

  it("moveLayer clamps at both ends", async () => {
    const { layers } = await freshStores();
    layers.createLayer("A");
    layers.createLayer("B");
    const idA = layers.layers.value.find((l) => l.name === "A")!.id;

    // Moving first item up should keep it first.
    layers.moveLayer(idA, -1);
    expect(layers.layers.value[0].name).toBe("A");

    // Moving last item down should keep it last.
    const idB = layers.layers.value.find((l) => l.name === "B")!.id;
    layers.moveLayer(idB, 1);
    expect(layers.layers.value[layers.layers.value.length - 1].name).toBe("B");
  });

  it("moveLayer swaps with the neighbour in both directions", async () => {
    const { layers } = await freshStores();
    layers.createLayer("A");
    layers.createLayer("B");
    const idA = layers.layers.value.find((l) => l.name === "A")!.id;

    await layers.moveLayer(idA, 1);
    expect(layers.layers.value.map((l) => l.name)).toEqual(["B", "A"]);

    await layers.moveLayer(idA, -1);
    expect(layers.layers.value.map((l) => l.name)).toEqual(["A", "B"]);
  });

  it("moveLayerTo drops a layer at an arbitrary index, not just a neighbour swap", async () => {
    const { layers } = await freshStores();
    layers.createLayer("A");
    layers.createLayer("B");
    layers.createLayer("C");
    layers.createLayer("D");
    const idA = layers.layers.value.find((l) => l.name === "A")!.id;

    // Drag A to land right after C -- same drop-index convention drag-and-drop uses.
    await layers.moveLayerTo(idA, 3);
    expect(layers.layers.value.map((l) => l.name)).toEqual([
      "B",
      "C",
      "A",
      "D",
    ]);
  });

  it("moveLayerTo clamps to the list bounds", async () => {
    const { layers } = await freshStores();
    layers.createLayer("A");
    const idA = layers.layers.value.find((l) => l.name === "A")!.id;
    await layers.moveLayerTo(idA, 999);
    expect(layers.layers.value[layers.layers.value.length - 1].id).toBe(idA);
  });

  it("setLayerEnabled toggles the enabled flag", async () => {
    const { layers } = await freshStores();
    const l = layers.createLayer();
    expect(l.enabled).toBe(true);
    layers.setLayerEnabled(l.id, false);
    expect(l.enabled).toBe(false);
    layers.setLayerEnabled(l.id, true);
    expect(l.enabled).toBe(true);
  });

  it("allocatableIds includes ids from disabled layers", async () => {
    const { layers } = await freshStores();
    const l = layers.createLayer();
    layers.updateOverlay(l.id, {
      items: { "custom-item": { id: "custom-item", name: "Test" } },
      bonuses: {},
      sectionPresets: {},
      slots: {},
      sections: {},
      filters: {},
      tags: {},
    });
    layers.setLayerEnabled(l.id, false);
    const ids = layers.allocatableIds("items");
    expect(ids).toContain("custom-item");
  });

  it("allocatableIds only lists the requested group", async () => {
    const { layers } = await freshStores();
    const l = layers.createLayer();
    layers.updateOverlay(l.id, {
      items: { shared: { id: "shared", name: "Shared" } },
      bonuses: { "own-bonus": { id: "own-bonus", name: "Own" } },
      sectionPresets: {},
      slots: {},
      sections: {},
      filters: {},
      tags: {},
    });
    expect(layers.allocatableIds("items")).toEqual(["shared"]);
    expect(layers.allocatableIds("bonuses")).toEqual(["own-bonus"]);
  });

  it("allocatableIds covers every overlay group, layout and vocabulary included", async () => {
    const { layers } = await freshStores();
    const l = layers.createLayer();
    layers.updateOverlay(l.id, {
      items: {},
      bonuses: {},
      sectionPresets: {
        "custom-preset": {
          id: "custom-preset",
          label: "Test",
          section: "options",
        },
      },
      slots: {
        "extras.note": {
          id: "extras.note",
          type: "text",
          label: "Note",
          section: "extras",
          text: "",
        },
      },
      sections: { extras: { id: "extras", label: "Extras", slotIds: [] } },
      filters: { pet: { id: "pet", defaultMaxCopies: 1 } },
      tags: { "gem:test": { id: "gem:test", label: "Test enchantment" } },
    });
    expect(layers.allocatableIds("sectionPresets")).toEqual(["custom-preset"]);
    expect(layers.allocatableIds("slots")).toEqual(["extras.note"]);
    expect(layers.allocatableIds("sections")).toEqual(["extras"]);
    expect(layers.allocatableIds("filters")).toEqual(["pet"]);
    expect(layers.allocatableIds("tags")).toEqual(["gem:test"]);
  });

  it("allocatableIds returns empty when no layers have items", async () => {
    const { layers } = await freshStores();
    expect(layers.allocatableIds("items")).toEqual([]);
  });

  it("enabledOverlays returns only enabled layers", async () => {
    const { layers } = await freshStores();
    layers.createLayer("A");
    const b = layers.createLayer("B");
    layers.setLayerEnabled(b.id, false);
    layers.createLayer("C");

    const overlays = layers.enabledOverlays.value;
    expect(overlays.length).toBe(2);
  });

  it("enabledOverlays folds top-last so the topmost layer wins", async () => {
    const { layers } = await freshStores();
    const a = layers.createLayer("A");
    const b = layers.createLayer("B");
    const overlayNaming = (name: string) => ({
      items: { i_x: { id: "i_x", name } },
      bonuses: {},
      sectionPresets: {},
      slots: {},
      sections: {},
      filters: {},
      tags: {},
    });
    layers.updateOverlay(a.id, overlayNaming("from A"));
    layers.updateOverlay(b.id, overlayNaming("from B"));

    // Displayed order is [A, B]; A is on top, so it must be folded last.
    const names = layers.enabledOverlays.value.map((o) => o.items.i_x?.name);
    expect(names).toEqual(["from B", "from A"]);
  });
});

// Where an edit lands is one rule: the topmost enabled layer, or for an existing entry the
// topmost enabled layer holding it. Last-selected or last-created layers play no part, so the
// destination is predictable and never shadowed by another layer.
describe("target and edit layers", () => {
  const overlayWithItem = (name: string) => ({
    items: { i_x: { id: "i_x", name, filter: "mount" } },
    bonuses: {},
    sectionPresets: {},
    slots: {},
    sections: {},
    filters: {},
    tags: {},
  });

  it("targets the topmost layer, not the last created or selected one", async () => {
    const { layers, selection } = await freshStores();
    const top = layers.createLayer("Top");
    const bottom = layers.createLayer("Bottom");
    selection.selectLayer(bottom.id);

    expect(layers.ensureTargetLayer().id).toBe(top.id);
  });

  it("skips a disabled layer when targeting", async () => {
    const { layers } = await freshStores();
    const top = layers.createLayer("Top");
    const bottom = layers.createLayer("Bottom");
    layers.setLayerEnabled(top.id, false);

    expect(layers.ensureTargetLayer().id).toBe(bottom.id);
  });

  // An edit written into a disabled layer would not show.
  it("creates a layer when every layer is disabled", async () => {
    const { layers } = await freshStores();
    const off = layers.createLayer("Off");
    layers.setLayerEnabled(off.id, false);

    expect(layers.targetLayer.value).toBeNull();
    const created = layers.ensureTargetLayer();
    expect(created.id).not.toBe(off.id);
    expect(created.enabled).toBe(true);
  });

  it("edits an entry in the layer holding it, even below the top", async () => {
    const { layers } = await freshStores();
    layers.createLayer("Top");
    const holder = layers.createLayer("Holder");
    layers.updateOverlay(holder.id, overlayWithItem("from holder"));

    expect(layers.editLayerFor("items", "i_x")?.id).toBe(holder.id);
    expect(layers.ensureEditLayer("items", "i_x").id).toBe(holder.id);
  });

  it("edits in the topmost holder when several layers hold the entry", async () => {
    const { layers } = await freshStores();
    layers.createLayer("Top");
    const upper = layers.createLayer("Upper");
    const lower = layers.createLayer("Lower");
    layers.updateOverlay(upper.id, overlayWithItem("from upper"));
    layers.updateOverlay(lower.id, overlayWithItem("from lower"));

    expect(layers.editLayerFor("items", "i_x")?.id).toBe(upper.id);
  });

  it("skips a disabled holder, which the composed catalog did not take the entry from", async () => {
    const { layers } = await freshStores();
    const off = layers.createLayer("Off");
    const on = layers.createLayer("On");
    layers.updateOverlay(off.id, overlayWithItem("from off"));
    layers.updateOverlay(on.id, overlayWithItem("from on"));
    layers.setLayerEnabled(off.id, false);

    expect(layers.editLayerFor("items", "i_x")?.id).toBe(on.id);
  });

  it("edits an entry no layer holds in the target layer", async () => {
    const { layers } = await freshStores();
    const top = layers.createLayer("Top");
    layers.createLayer("Bottom");

    expect(layers.editLayerFor("items", "i_x")?.id).toBe(top.id);
  });
});

// `updatePreset` is called from the *build* editor, so which layer it picks is the whole
// question: writing anywhere below the layer a preset actually comes from would be shadowed
// by that layer and look like nothing happened.
describe("layers.updatePreset", () => {
  const preset = (fields: Partial<SectionPreset> = {}): SectionPreset => ({
    id: "p1",
    label: "P1",
    section: "options",
    params: { "options.role": "dps" },
    ...fields,
  });

  const overlayWith = (value: SectionPreset) => ({
    items: {},
    bonuses: {},
    sectionPresets: { [value.id]: value },
    slots: {},
    sections: {},
    filters: {},
    tags: {},
  });

  it("writes into the layer that already defines the preset", async () => {
    const { layers } = await freshStores();
    const owner = layers.createLayer("Owner");
    const other = layers.createLayer("Other");
    layers.updateOverlay(owner.id, overlayWith(preset()));

    layers.updatePreset(preset({ params: { "options.role": "tank" } }));

    expect(owner.overlay.sectionPresets.p1).toEqual(
      preset({ params: { "options.role": "tank" } }),
    );
    expect(other.overlay.sectionPresets.p1).toBeUndefined();
  });

  it("picks the highest-priority owner when two layers define the same preset", async () => {
    const { layers } = await freshStores();
    // Displayed order is [top, bottom] and the topmost layer wins the fold, so the edit has
    // to land on `top` -- writing to `bottom` would be invisible.
    const top = layers.createLayer("Top");
    const bottom = layers.createLayer("Bottom");
    layers.updateOverlay(top.id, overlayWith(preset()));
    layers.updateOverlay(bottom.id, overlayWith(preset()));

    layers.updatePreset(preset({ label: "Renamed" }));

    expect(top.overlay.sectionPresets.p1?.label).toBe("Renamed");
    expect(bottom.overlay.sectionPresets.p1?.label).toBe("P1");
  });

  it("skips a disabled layer, which can't have contributed the preset", async () => {
    const { layers } = await freshStores();
    const off = layers.createLayer("Off");
    const on = layers.createLayer("On");
    layers.updateOverlay(off.id, overlayWith(preset()));
    layers.setLayerEnabled(off.id, false);

    const landed = layers.updatePreset(preset({ label: "Renamed" }));

    expect(landed.id).toBe(on.id);
    expect(off.overlay.sectionPresets.p1?.label).toBe("P1");
  });

  it("falls back to a target layer for a preset no layer defines", async () => {
    const { layers } = await freshStores();
    const landed = layers.updatePreset(preset());

    expect(layers.layers.value.length).toBe(1);
    expect(landed.overlay.sectionPresets.p1).toEqual(preset());
  });

  // The fallback above goes through `ensureTargetLayer`, which creates *and selects* a layer
  // when there is none -- from the build editor that would silently navigate away.
  it("leaves the selection where it was when it has to create a layer", async () => {
    const { layers, selection } = await freshStores();
    selection.selectBuild("b1");

    layers.updatePreset(preset());

    expect(selection.selection.value).toEqual({ kind: "build", id: "b1" });
  });
});

describe("isDownloaded", () => {
  function reversedKeys<T extends object>(obj: T): T {
    return Object.fromEntries(Object.entries(obj).reverse()) as T;
  }

  it("matches a snapshot whose keys are in a different order", async () => {
    const { layers } = await freshStores();
    const layer = layers.createLayer("A");
    const snapshot = {
      ...reversedKeys(layer),
      overlay: reversedKeys(layer.overlay),
    };
    layers._init(
      new Map([[layer.id, { ...layer, downloaded: { snapshot, at: 1 } }]]),
      [layer.id],
    );
    expect(layers.isDownloaded(layer.id)).toBe(true);
  });

  it("reports an edited layer as not downloaded", async () => {
    const { layers } = await freshStores();
    const layer = layers.createLayer("A");
    const snapshot = { ...layer, enabled: !layer.enabled };
    layers._init(
      new Map([[layer.id, { ...layer, downloaded: { snapshot, at: 1 } }]]),
      [layer.id],
    );
    expect(layers.isDownloaded(layer.id)).toBe(false);
  });

  it("is false without a snapshot", async () => {
    const { layers } = await freshStores();
    const layer = layers.createLayer("A");
    expect(layers.isDownloaded(layer.id)).toBe(false);
  });
});

describe("layers.restoreFromTrash", () => {
  it("restores a copy an import replaced under a fresh id, beside the live layer", async () => {
    const { layers, selection, trash } = await freshStores();
    const { layerOrder } = await import("../../../src/stores/meta");
    const { defaultLayer } = await import("../../../src/storage/storage");
    const live = layers.createLayer("Original");
    layers.upsertImported({ ...defaultLayer("Incoming"), id: live.id }, true);

    layers.restoreFromTrash(
      trash.trashed.value.find((e) => e.item.id === live.id)!,
    );

    expect(layers.layers.value.map((l) => l.name)).toEqual([
      "Incoming",
      "Original",
    ]);
    const ids = layers.layers.value.map((l) => l.id);
    expect(new Set(ids).size).toBe(2);
    expect(new Set(layerOrder.value).size).toBe(layerOrder.value.length);
    expect(selection.selection.value).toEqual({ kind: "layer", id: ids[1] });
    expect(trash.trashed.value).toHaveLength(0);
  });

  it("keeps the id when no live layer holds it", async () => {
    const { layers, trash } = await freshStores();
    layers.createLayer("A");
    const b = layers.createLayer("B");
    layers.deleteLayer(b.id);

    layers.restoreFromTrash(trash.trashed.value[0]);

    expect(layers.layers.value.map((l) => l.id).at(-1)).toBe(b.id);
  });
});

describe("stored meta", () => {
  async function setup() {
    vi.resetModules();
    const { installWindowShim, installIdbShim } = await import("./window-shim");
    installWindowShim();
    const { stores } = installIdbShim();
    const layers = await import("../../../src/stores/layers");
    const selection = await import("../../../src/stores/selection");
    layers._setLoading(false);
    const storedMeta = async () => {
      await new Promise((r) => setTimeout(r, 0));
      return stores.get("meta")!.get("app") as AppMeta;
    };
    return { layers, selection, storedMeta };
  }

  it("keeps the selection when another layer is moved", async () => {
    const { layers, selection, storedMeta } = await setup();
    const a = layers.createLayer("A");
    const b = layers.createLayer("B");
    selection.selectLayer(a.id);

    await layers.moveLayerTo(b.id, 0);

    const meta = await storedMeta();
    expect(meta.layerOrder).toEqual([b.id, a.id]);
    expect(meta.lastSelection).toEqual({ kind: "layer", id: a.id });
  });

  it("drops a trashed layer that was not selected from the stored order", async () => {
    const { layers, selection, storedMeta } = await setup();
    const a = layers.createLayer("A");
    const b = layers.createLayer("B");
    selection.selectLayer(a.id);

    layers.deleteLayer(b.id);

    const meta = await storedMeta();
    expect(meta.layerOrder).toEqual([a.id]);
    expect(meta.lastSelection).toEqual({ kind: "layer", id: a.id });
  });

  it("stores an imported layer's position before it is selected", async () => {
    const { layers, storedMeta } = await setup();
    const { defaultLayer } = await import("../../../src/storage/storage");
    const a = layers.createLayer("A");
    const incoming = defaultLayer("Incoming");

    layers.upsertImported(incoming, false);

    expect((await storedMeta()).layerOrder).toEqual([a.id, incoming.id]);
  });
});

// A transfer writes two layers, so each must get its own undo step: undoing one layer's half
// alone must never lose the entry.
describe("layers.transferEntry", () => {
  const withItem = (name: string) => ({
    items: { x: { id: "x", name } },
    bonuses: {},
    sectionPresets: {},
    slots: {},
    sections: {},
    filters: {},
    tags: {},
  });

  async function twoLayers() {
    const stores = await freshStores();
    const history = await import("../../../src/stores/history");
    history._setLoading(false);
    const from = stores.layers.createLayer("From");
    const to = stores.layers.createLayer("To");
    stores.layers.updateOverlay(from.id, withItem("Source"));
    stores.layers.updateOverlay(to.id, withItem("Target"));
    return { ...stores, from, to };
  }

  it("moves the entry and undoes each layer's half", async () => {
    const { layers, from, to } = await twoLayers();

    layers.transferEntry(from.id, to.id, "items", "x", { what: 'item "x"' });
    expect(from.overlay.items.x).toBeUndefined();
    expect(to.overlay.items.x?.name).toBe("Source");

    layers.undoFor(to.id);
    layers.undoFor(from.id);
    expect(from.overlay).toEqual(withItem("Source"));
    expect(to.overlay).toEqual(withItem("Target"));
  });

  it("leaves the source and its undo stack alone for a copy", async () => {
    const { layers, from, to } = await twoLayers();
    const history = await import("../../../src/stores/history");
    const before = history.peek("layer", from.id, "undo");

    layers.transferEntry(from.id, to.id, "items", "x", {
      keepSource: true,
      what: 'item "x"',
    });

    expect(from.overlay).toEqual(withItem("Source"));
    expect(history.peek("layer", from.id, "undo")).toEqual(before);
    expect(to.overlay.items.x?.name).toBe("Source");
  });
});

// A maintainer can keep a layer of their own enabled in the app yet out of the composed data
// files they send to the repo. Outside maintainer mode there are no data files, so the flag
// must change nothing there.
describe("layers kept out of the data files", () => {
  async function maintainerStores(on = true) {
    const stores = await freshStores();
    const maintainer = await import("../../../src/stores/maintainer");
    maintainer.setEnabled(on);
    const navHistory = await import("../../../src/stores/navHistory");
    return { ...stores, navHistory };
  }

  const overlayNaming = (name: string) => ({
    items: { [name]: { id: name, name } },
    bonuses: {},
    sectionPresets: {},
    slots: {},
    sections: {},
    filters: {},
    tags: {},
  });

  it("leaves a kept-out layer out of dataFileOverlays but not enabledOverlays", async () => {
    const { layers } = await maintainerStores();
    const a = layers.createLayer("A");
    const mine = layers.createLayer("Mine");
    const c = layers.createLayer("C");
    for (const l of [a, mine, c])
      layers.updateOverlay(l.id, overlayNaming(l.name));
    layers.setExcludedFromDataFiles(mine.id, true);

    const names = (overlays: { items: Record<string, unknown> }[]) =>
      overlays.map((o) => Object.keys(o.items)[0]);
    expect(names(layers.enabledOverlays.value)).toEqual(["C", "Mine", "A"]);
    // Same fold order as the app, minus the kept-out layer.
    expect(names(layers.dataFileOverlays.value)).toEqual(["C", "A"]);
  });

  it("has no effect outside maintainer mode", async () => {
    const { layers } = await maintainerStores(false);
    const mine = layers.createLayer("Mine");
    layers.createLayer("Other");
    layers.setExcludedFromDataFiles(mine.id, true);

    expect(layers.keptOutOfDataFiles(mine)).toBe(false);
    expect(layers.dataFileOverlays.value).toHaveLength(2);
    expect(layers.targetLayer.value?.id).toBe(mine.id);
  });

  // New catalog entries written to a kept-out layer would silently never ship.
  it("targets the topmost layer the data files take", async () => {
    const { layers } = await maintainerStores();
    const mine = layers.createLayer("Mine");
    const shared = layers.createLayer("Shared");
    layers.setExcludedFromDataFiles(mine.id, true);

    expect(layers.targetLayer.value?.id).toBe(shared.id);
  });

  it("still targets a kept-out layer when it is the only enabled one", async () => {
    const { layers } = await maintainerStores();
    const mine = layers.createLayer("Mine");
    const off = layers.createLayer("Off");
    layers.setLayerEnabled(off.id, false);
    layers.setExcludedFromDataFiles(mine.id, true);

    expect(layers.targetLayer.value?.id).toBe(mine.id);
  });

  it("still edits an entry in the kept-out layer that holds it", async () => {
    const { layers } = await maintainerStores();
    const mine = layers.createLayer("Mine");
    layers.createLayer("Shared");
    layers.updateOverlay(mine.id, overlayNaming("own"));
    layers.setExcludedFromDataFiles(mine.id, true);

    expect(layers.editLayerFor("items", "own")?.id).toBe(mine.id);
  });

  // Stored only when set, so clearing it leaves the layer matching its last download.
  it("toggles as one undoable step and clears back to no field", async () => {
    const { layers, navHistory } = await maintainerStores();
    const mine = layers.createLayer("Mine");

    layers.setExcludedFromDataFiles(mine.id, true);
    expect(mine.excludeFromDataFiles).toBe(true);
    navHistory.undo();
    expect("excludeFromDataFiles" in mine).toBe(false);
    navHistory.redo();
    expect(mine.excludeFromDataFiles).toBe(true);
    layers.setExcludedFromDataFiles(mine.id, false);
    expect("excludeFromDataFiles" in mine).toBe(false);
  });
});
