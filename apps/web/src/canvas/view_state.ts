/**
 * Device-local canvas view state.
 *
 * M1.4 separates three things that are easy to conflate:
 *   1. semantic containment — `parent_id`, owned by the outline and the API;
 *   2. object coordinates — `layouts` rows, owned by the API, per device+view;
 *   3. camera and grouping — this module, owned by *this* device and never
 *      written to the server, because the contract has no viewport operation and
 *      a camera is not a fact about the notebook.
 *
 * Keeping the camera local is what makes "a new branch does not pan the current
 * viewport" true by construction: nothing re-mounts the camera from server data.
 */

const KEY_PREFIX = "axiom.camera";

export type Camera = { x: number; y: number; zoom: number };
export type Group = {
  group_id: string;
  label: string;
  node_ids: string[];
};

type Stored = {
  camera: Camera | null;
  groups: Group[];
};

const DEFAULT_CAMERA: Camera | null = null;

function keyFor(deviceId: string, viewId: string, notebookId: string): string {
  // The notebook is part of the key. Device and view ids are minted once per browser
  // and never rotated, so omitting the notebook meant opening notebook B restored
  // notebook A's pan and zoom.
  return `${KEY_PREFIX}.${notebookId}.${deviceId}.${viewId}`;
}

function readRaw(deviceId: string, viewId: string, notebookId: string): Stored {
  try {
    const raw = localStorage.getItem(keyFor(deviceId, viewId, notebookId));
    if (!raw) return { camera: DEFAULT_CAMERA, groups: [] };
    const parsed = JSON.parse(raw) as Partial<Stored>;
    return {
      camera: isCamera(parsed.camera) ? parsed.camera : null,
      groups: Array.isArray(parsed.groups) ? parsed.groups.filter(isGroup) : [],
    };
  } catch {
    // Storage denied or corrupt: a missing camera is not an error, it is a
    // first visit. Never let a cosmetic preference stop a notebook opening.
    return { camera: DEFAULT_CAMERA, groups: [] };
  }
}

/** Returns false when the write was rejected, so a caller can report it. */
function writeRaw(deviceId: string, viewId: string, notebookId: string, value: Stored): boolean {
  try {
    localStorage.setItem(keyFor(deviceId, viewId, notebookId), JSON.stringify(value));
    return true;
  } catch {
    // Quota or private mode: the canvas still works, it just forgets the camera.
    // Reporting the failure is the caller's job — silently claiming success told a
    // user with full storage that the viewport had been remembered.
    return false;
  }
}

function isCamera(value: unknown): value is Camera {
  if (!value || typeof value !== "object") return false;
  const camera = value as Partial<Camera>;
  return (
    typeof camera.x === "number" &&
    Number.isFinite(camera.x) &&
    typeof camera.y === "number" &&
    Number.isFinite(camera.y) &&
    typeof camera.zoom === "number" &&
    Number.isFinite(camera.zoom) &&
    camera.zoom > 0
  );
}

function isGroup(value: unknown): value is Group {
  if (!value || typeof value !== "object") return false;
  const group = value as Partial<Group>;
  return (
    typeof group.group_id === "string" &&
    typeof group.label === "string" &&
    Array.isArray(group.node_ids) &&
    group.node_ids.every((id) => typeof id === "string")
  );
}

/** The saved camera, or null meaning "this device has never framed this view". */
export function loadCamera(deviceId: string, viewId: string, notebookId: string): Camera | null {
  return readRaw(deviceId, viewId, notebookId).camera;
}

/**
 * Save the camera. Returns false when the write was rejected, so a caller can
 * report it rather than believing the view was stored.
 */
export function saveCamera(
  deviceId: string, viewId: string, notebookId: string, camera: Camera,
): boolean {
  if (!isCamera(camera)) return false;
  const current = readRaw(deviceId, viewId, notebookId);
  return writeRaw(deviceId, viewId, notebookId, { ...current, camera: roundCamera(camera) });
}

/** Rounded to whole pixels: tiny sub-pixel pans must not churn the store. */
export function roundCamera(camera: Camera): Camera {
  return {
    x: Math.round(camera.x),
    y: Math.round(camera.y),
    zoom: Math.round(camera.zoom * 1000) / 1000,
  };
}

export function loadGroups(deviceId: string, viewId: string, notebookId: string): Group[] {
  return readRaw(deviceId, viewId, notebookId).groups;
}

/** Groups are visual only: they never become parent_id, so the tree stays true. */
export function saveGroups(
  deviceId: string, viewId: string, notebookId: string, groups: Group[],
): boolean {
  if (!groups.every(isGroup)) return false;
  const current = readRaw(deviceId, viewId, notebookId);
  return writeRaw(deviceId, viewId, notebookId, { ...current, groups });
}

/**
 * Prune groups down to nodes that still exist. A deleted object must not leave a
 * ghost group behind, and an empty group is noise rather than a fact.
 */
export function pruneGroups(groups: Group[], liveNodeIds: Set<string>): Group[] {
  return groups
    .map((group) => ({
      ...group,
      node_ids: group.node_ids.filter((id) => liveNodeIds.has(id)),
    }))
    .filter((group) => group.node_ids.length > 0);
}
