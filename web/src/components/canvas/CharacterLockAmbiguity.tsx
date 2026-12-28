import { useState } from 'react';
import { Button } from 'open-design-ui/button';
import { ambiguousLockCharacters } from '@shared/entity-references';
import { useAppStore } from '@/store/useAppStore';
import { useI18n } from '@/store/useI18n';
import { recoverAmbiguousCharacterLock } from '@/store/characterLockRecovery';
import type { CanvasDocument, StoryEntity } from '@shared/types';

export function CharacterLockAmbiguity({ canvas, entities }: {
  canvas?: CanvasDocument;
  entities?: readonly StoryEntity[];
}) {
  const copy = useI18n().workspace;
  const projectId = useAppStore(state => state.activeProjectId);
  const updateProject = useAppStore(state => state.updateProject);
  const pushToast = useAppStore(state => state.pushToast);
  const [pending, setPending] = useState<string>();
  const groups = ambiguousLockCharacters(canvas, entities);
  if (groups.length === 0) return null;

  const choose = async (characterId: string, entity: StoryEntity, index: number) => {
    if (pending) return;
    setPending(`${characterId}:${index}`);
    try {
      const resolved = await recoverAmbiguousCharacterLock({
        projectId,
        entities,
        characterId,
        selected: entity,
        selectedIndex: index,
        updateProject,
        readEntities: () => {
          const activeProjectId = useAppStore.getState().activeProjectId;
          return useAppStore.getState().projects.find(item => item.id === activeProjectId)?.entities;
        },
      });
      if (resolved) pushToast(copy.characterLockUpdated, 'success');
    } finally {
      setPending(undefined);
    }
  };

  return (
    <div role="alert" className="otv-dock-status-banner" data-testid="character-lock-ambiguity">
      <div className="otv-muted">{copy.characterLockTitle} · {copy.characterLockHint}</div>
      {groups.map(group => (
        <div key={group.id} className="otv-dock-status-banner-actions" data-testid={`character-lock-group-${group.id}`}>
          {group.matches.map(match => (
            <Button
              key={`${match.entity.id}:${match.index}`}
              type="button"
              variant="outline"
              size="xs"
              data-testid={`character-lock-candidate-${group.id}-${match.index}`}
              aria-label={copy.characterLockUse(match.entity.name)}
              loading={pending === `${group.id}:${match.index}`}
              disabled={Boolean(pending)}
              onClick={() => void choose(group.id, match.entity, match.index)}
            >
              {match.entity.name}
            </Button>
          ))}
        </div>
      ))}
    </div>
  );
}
