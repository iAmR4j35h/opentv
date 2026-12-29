import { entitiesForId, lockCandidateKey, resolveDuplicateEntityId, type CharacterLockRepair } from '../../shared/entity-references.ts';
import { NodeValidationError } from '../../shared/node-validation.ts';
import type { CanvasDocument, ProjectMetadata, StoryEntity } from '../../shared/types.ts';
import type { ProjectStore } from './store.ts';

export type ProjectPatchObject = Partial<Pick<ProjectMetadata, 'name' | 'description' | 'kind' | 'aspectRatio' | 'activeCanvasId' |
  'coverAssetPath' | 'entities' | 'tags' | 'sourceTemplateId'>> & { characterLockRepair?: CharacterLockRepair };

function staleChoice(): never {
  throw new NodeValidationError('Character lock changed. Refresh the project and choose again.');
}

export async function applyProjectUpdate(store: ProjectStore, projectId: string, body: ProjectPatchObject) {
  const repair = body.characterLockRepair;
  const canvas = repair ? await store.getCanvas(projectId, repair.canvasId) : undefined;
  const project = await store.updateProject(projectId, repair && canvas
    ? (current) => ({ entities: repairCharacterLock(canvas, current.entities, repair) })
    : body);
  return project;
}

export function repairCharacterLock(canvas: CanvasDocument, entities: StoryEntity[] = [], repair: CharacterLockRepair) {
  const { canvasId, nodeId, characterId, selected, candidates, scope } = repair;
  const node = canvas.nodes.find(item => item.id === nodeId);
  const lock = canvas.consistencyLock;
  const matches = entitiesForId(entities, characterId, canvasId, nodeId);
  const choices = matches.filter(({ entity }) => lockCandidateKey(entity) === selected);
  const keys = matches.map(({ entity }) => lockCandidateKey(entity)).sort();
  if (canvas.id !== canvasId || (node?.type !== 'image' && node?.type !== 'video') ||
      !lock?.locked || !lock.characterIds?.includes(characterId) || matches.length < 2 ||
      choices.length !== 1 || JSON.stringify(keys) !== JSON.stringify(candidates) ||
      (scope !== 'shot' && scope !== 'project')) {
    staleChoice();
  }

  const { index, entity } = choices[0];
  const shot = { canvasId, nodeId };
  if (matches.every(match => !match.entity.lockRecovery)) {
    const result = resolveDuplicateEntityId(entities, characterId, index, scope === 'shot' ? shot : undefined);
    if (result) return result.entities;
  }
  // Never replace another shot's decision with a stale project-wide choice.
  if (scope !== 'shot' || !entity.lockRecovery ||
      !matches.every(match => match.entity.lockRecovery?.legacyId === characterId)) {
    staleChoice();
  }
  const shots = [...entity.lockRecovery.shots, shot];
  return entities.map((item, i) => i === index ? { ...item, lockRecovery: { legacyId: characterId, shots } } : item);
}
