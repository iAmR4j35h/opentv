import { randomUUID } from 'node:crypto';
import type { StoryEntity } from '../../shared/types.ts';

export function mergeExtractedEntities(existing: readonly StoryEntity[], extracted: readonly StoryEntity[]) {
  const merged = [...existing];
  const usedIds = new Set(merged.flatMap(entity =>
    [entity.id, entity.lockRecovery?.legacyId].filter((id): id is string => Boolean(id))));
  const legacyIds = new Set(merged.flatMap(entity =>
    entity.lockRecovery?.legacyId ? [entity.lockRecovery.legacyId] : []));
  const allocate = () => {
    let id: string;
    do id = `ent-${randomUUID().slice(0, 6)}`; while (usedIds.has(id));
    usedIds.add(id);
    return id;
  };
  const characters: StoryEntity[] = [];
  for (const ent of extracted) {
    const idx = merged.findIndex(item =>
      item.name.toLowerCase() === ent.name.toLowerCase() && item.kind === ent.kind);
    if (idx >= 0) {
      merged[idx] = {
        ...merged[idx],
        ...ent,
        id: merged[idx].id,
        refAssetPath: merged[idx].refAssetPath,
        refNodeId: merged[idx].refNodeId,
        lockRecovery: merged[idx].lockRecovery,
      };
    } else {
      const legacyId = legacyIds.has(ent.id) ? ent.id : undefined;
      const next = { ...ent };
      if (legacyId || usedIds.has(next.id)) {
        next.id = allocate();
        if (legacyId) next.lockRecovery = { legacyId, shots: [] };
      }
      usedIds.add(next.id);
      merged.push(next);
    }
    // Preserve earlier casts without creating sheets or presets for unrelated scripts.
    if (ent.kind === 'character') characters.push(idx >= 0 ? merged[idx] : merged[merged.length - 1]);
  }
  return { merged, characters };
}
