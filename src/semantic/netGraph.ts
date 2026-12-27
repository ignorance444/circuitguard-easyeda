import type { PcbComponent } from "./componentExtractor.ts";
import type { PadNet } from "./padNetExtractor.ts";

export interface NetEndpoint {
  componentId: string | null;
  designator: string | null;
  padNumber: string;
}

export function buildNetGraph(components: readonly PcbComponent[], pads: readonly PadNet[]) {
  const byId = new Map(components.map(component => [component.id, component]));
  const nets: Record<string, NetEndpoint[]> = Object.create(null);
  const unconnectedPads: PadNet[] = [];
  const orphanPads: PadNet[] = [];
  for (const pad of pads) {
    const { componentId, padNumber, net } = pad;
    const component = componentId === null ? undefined : byId.get(componentId);
    if (componentId !== null && !component) {
      orphanPads.push(pad);
      continue;
    }
    if (!net) {
      unconnectedPads.push(pad);
      continue;
    }
    (nets[net] ??= []).push({ componentId, designator: component?.designator ?? null, padNumber });
  }
  const names = Object.keys(nets);
  const singleEndedNets = names.filter(name => nets[name]!.length === 1);
  return {
    nets, unconnectedPads, singleEndedNets, orphanPads,
    summary: {
      componentCount: byId.size,
      padCount: pads.length,
      connectedPadCount: pads.length - unconnectedPads.length - orphanPads.length,
      netCount: names.length,
      unconnectedPadCount: unconnectedPads.length,
      singleEndedNetCount: singleEndedNets.length,
      orphanPadCount: orphanPads.length,
    },
  };
}
