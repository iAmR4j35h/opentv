import { entitiesForId, resolveDuplicateEntityId } from '@shared/entity-references';
import type { ProjectMetadata, StoryEntity } from '@shared/types';

export async function recoverAmbiguousCharacterLock(input: {
  projectId: string | null;
  entities: readonly StoryEntity[] | undefined;
  characterId: string;
  selected: StoryEntity;
  selectedIndex?: number;
  updateProject: (
    projectId: string,
    patch: Partial<Pick<ProjectMetadata, 'entities'>>,
  ) => Promise<void>;
  readEntities: () => readonly StoryEntity[] | undefined;
}): Promise<boolean> {
  const { projectId, characterId, selected, selectedIndex, entities = [] } = input;
  if (!projectId || selected.id !== characterId || entitiesForId(entities, characterId).length <= 1) return false;
  const index = entities.indexOf(selected) >= 0 ? entities.indexOf(selected) : (selectedIndex ?? -1);
  if (index < 0 || entities[index]?.id !== characterId) return false;
  const repaired = resolveDuplicateEntityId(entities, characterId, index);
  if (!repaired) return false;
  await input.updateProject(projectId, { entities: repaired.entities });
  return Boolean(input.readEntities()?.some(entity =>
    entity.id === characterId && entity.name === selected.name && entity.refNodeId === selected.refNodeId));
}
