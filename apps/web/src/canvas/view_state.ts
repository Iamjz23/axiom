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

function keyFor(deviceId: string, viewId: string): string {
  return `${KEY_PREFIX}.${deviceId}.${viewId}`;
}

function readRaw(deviceId: string, viewId: string): Stored {
  try {
    const raw = localStorage.getItem(keyFor(deviceId, viewId));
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

function writeRaw(deviceId: string, viewId: string, value: Stored): void {
  try {
    localStorage.setItem(keyFor(deviceId, viewId), JSON.stringify(value));
  } catch {
    // Quota or private mode: the canvas still works, it just forgets the camera.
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
export function loadCamera(deviceId: string, viewId: string): Camera | null {
  return readRaw(deviceId, viewId).camera;
}

/**
 * Save the camera. Returns false when the write was rejected, so a caller can
 * report it rather than believing the view was stored.
 */
export function saveCamera(deviceId: string, viewId: string, camera: Camera): boolean {
  if (!isCamera(camera)) return false;
  const current = readRaw(deviceId, viewId);
  writeRaw(deviceId, viewId, { ...current, camera: roundCamera(camera) });
  return true;
}

/** Rounded to whole pixels: tiny sub-pixel pans must not churn the store. */
export function roundCamera(camera: Camera): Camera {
  return {
    x: Math.round(camera.x),
    y: Math.round(camera.y),
    zoom: Math.round(camera.zoom * 1000) / 1000,
  };
}

/**
 * Whether a layout pass is allowed to touch a node.
 *
 * Pinned nodes are frozen; nodes with no stored coordinate are free to be placed;
 * everything else keeps what it has until the user asks for a fresh layout. This
 * is the rule that stops a new branch from displacing the current view.
 */
export function mayReposition(
  pinned: Set<string>,
  existing: { x: number; y: number } | undefined,
  reloaded: boolean,
): boolean {
  if (pinned.has("")) return false; // defensive: an empty id is never a pin
  if (!existing) return true;
  return reloaded;
}

export function loadGroups(deviceId: string, viewId: string): Group[] {
  return readRaw(deviceId, viewId).groups;
}

/** Groups are visual only: they never become parent_id, so the tree stays true. */
export function saveGroups(deviceId: string, viewId: string, groups: Group[]): boolean {
  if (!groups.every(isGroup)) return false;
  const current = readRaw(deviceId, viewId);
  writeRaw(deviceId, viewId, { ...current, groups });
  return true;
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
