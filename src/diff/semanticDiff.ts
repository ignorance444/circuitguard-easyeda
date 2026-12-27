import type { BoardSnapshot } from "../semantic/inspectBoard.ts";

export interface Locks {
  designators?: string[];
  holes?: boolean;
  nets?: string[];
}

type Component = BoardSnapshot["components"][number];

function componentMap(board: BoardSnapshot) {
  const map = new Map<string, Component>();
  for (const c of board.components) {
    const key = c.designator || c.uniqueId || c.id;
    if (map.has(key)) throw new Error("位号重复，无法安全比较：" + key);
    map.set(key, c);
  }
  return map;
}

function endpoints(board: BoardSnapshot, net: string) {
  return board.graph.nets[net]?.map(p =>
    JSON.stringify([p.designator || p.componentId, p.padNumber])).sort();
}

function delta(a?: number, b?: number) {
  return a === undefined || b === undefined ? null : Number((b - a).toFixed(9));
}

function tinyMove(dx: number | null, dy: number | null) {
  return dx !== null && dy !== null && Math.hypot(dx, dy) < 0.001;
}

export function semanticDiff(before: BoardSnapshot, after: BoardSnapshot, locks: Locks = {}) {
  const a = componentMap(before), b = componentMap(after);
  const components = [];
  const nets = [];
  const holes = [];
  const lockViolations: string[] = [];
  for (const key of new Set([...a.keys(), ...b.keys()])) {
    const from = a.get(key), to = b.get(key);
    const fields = (["x", "y", "footprint", "footprintName", "angle", "layerId", "deviceName"] as const)
      .filter(field => {
        if (!from || !to || from[field] === to[field]) return false;
        // 同一方向可被导出为 270° 或 -90°。
        return field !== "angle" || from.angle === undefined || to.angle === undefined ||
          (from.angle - to.angle) % 360 !== 0;
      });
    if (from && to && !fields.length) continue;
    const kind = !from ? "added" : !to ? "removed" : "changed";
    const dx = delta(from?.x, to?.x), dy = delta(from?.y, to?.y);
    const roundingOnly = fields.every(field => field === "x" || field === "y") && tinyMove(dx, dy);
    components.push({ key, kind, fields, from, to, dx, dy, roundingOnly });
    if (locks.designators?.includes(key)) lockViolations.push("器件 " + key);
  }
  for (const name of new Set([...Object.keys(before.graph.nets), ...Object.keys(after.graph.nets)])) {
    const from = endpoints(before, name), to = endpoints(after, name);
    if (JSON.stringify(from) === JSON.stringify(to)) continue;
    nets.push({ name, kind: !from ? "added" : !to ? "removed" : "changed",
      from: before.graph.nets[name], to: after.graph.nets[name] });
    if (locks.nets?.includes(name)) lockViolations.push("网络 " + name);
  }
  const oldHoles = new Map(before.holes.map(h => [h.id, h]));
  const newHoles = new Map(after.holes.map(h => [h.id, h]));
  for (const id of new Set([...oldHoles.keys(), ...newHoles.keys()])) {
    const from = oldHoles.get(id), to = newHoles.get(id);
    if (JSON.stringify(from) === JSON.stringify(to)) continue;
    const roundingOnly = from?.width === to?.width && from?.height === to?.height &&
      tinyMove(delta(from?.x, to?.x), delta(from?.y, to?.y));
    holes.push({ id, kind: !from ? "added" : !to ? "removed" : "changed", from, to, roundingOnly });
    if (locks.holes) lockViolations.push("安装孔 " + id);
  }
  return { unit: before.unit, components, nets, holes, lockViolations, blocked: lockViolations.length > 0 };
}
