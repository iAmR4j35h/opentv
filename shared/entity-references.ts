import characterAmbiguityCopy from './character-ambiguity-copy.json' with { type: 'json' };
import type { NodeValidationIssue, NodeValidationLocale } from './node-validation.ts';
import type { CanvasDocument, CanvasNode, StoryEntity } from './types.ts';

export interface EntityReferenceMatch {
  entity: StoryEntity;
  index: number;
}

export type EntityReferenceResolution =
  | { status: 'resolved'; match: EntityReferenceMatch }
  | { status: 'ambiguous'; matches: EntityReferenceMatch[] }
  | { status: 'missing' };

export interface AmbiguousEntityReference {
  id: string;
  matches: EntityReferenceMatch[];
}

function compareText(left: string | undefined, right: string | undefined) {
  const a = left ?? '';
  const b = right ?? '';
  return a < b ? -1 : a > b ? 1 : 0;
}

// Candidate order must not depend on how the project's entity list was saved or reversed.
function compareMatches(left: EntityReferenceMatch, right: EntityReferenceMatch) {
  const a = left.entity;
  const b = right.entity;
  return compareText(a.name, b.name)
    || compareText(a.kind, b.kind)
    || compareText(a.id, b.id)
    || compareText(a.description, b.description)
    || compareText(a.visualPrompt, b.visualPrompt)
    || compareText(a.voiceId, b.voiceId)
    || compareText(a.refNodeId, b.refNodeId)
    || compareText(a.refAssetPath, b.refAssetPath);
}

function matchesFor(entities: readonly StoryEntity[], predicate: (entity: StoryEntity) => boolean) {
  const matches: EntityReferenceMatch[] = [];
  for (const [index, entity] of entities.entries()) {
    if (predicate(entity)) matches.push({ entity, index });
  }
  return matches.sort(compareMatches);
}

function resolveMatches(matches: EntityReferenceMatch[]): EntityReferenceResolution {
  if (matches.length === 0) return { status: 'missing' };
  if (matches.length === 1) return { status: 'resolved', match: matches[0] };
  return { status: 'ambiguous', matches };
}

function narrowByLabel(matches: EntityReferenceMatch[], label?: string) {
  if (matches.length <= 1 || !label) return matches;
  const labeled = matches.filter(match => match.entity.name === label);
  return labeled.length > 0 ? labeled : matches;
}

// Resolve a persisted entity ID. Duplicate IDs stay ambiguous unless the
// caller supplies a label that identifies exactly one candidate.
export function resolveEntityById(
  entities: readonly StoryEntity[] | undefined,
  id: string,
  label?: string,
): EntityReferenceResolution {
  if (!entities?.length) return { status: 'missing' };
  return resolveMatches(narrowByLabel(matchesFor(entities, entity => entity.id === id), label));
}

export function entitiesForId(entities: readonly StoryEntity[] | undefined, id: string) {
  if (!entities?.length) return [];
  return matchesFor(entities, entity => entity.id === id);
}

// Mention resolution prefers an exact ID, then an exact name, then the mention
// label. A duplicate ID can still resolve when its label names one candidate.
export function resolveEntityReference(
  entities: readonly StoryEntity[] | undefined,
  reference: string,
  label?: string,
): EntityReferenceResolution {
  if (!entities?.length) return { status: 'missing' };
  const byId = matchesFor(entities, entity => entity.id === reference);
  const byLabel = label ? matchesFor(entities, entity => entity.name === label) : [];
  if (byId.length > 0) {
    if (byId.length === 1 && (!label || byId[0].entity.name === label)) return { status: 'resolved', match: byId[0] };
    const labeled = label ? byId.filter(match => match.entity.name === label) : byId;
    if (labeled.length === 1) return { status: 'resolved', match: labeled[0] };
    if (labeled.length > 1) return { status: 'ambiguous', matches: labeled };
    // A saved mention can keep its old ID after duplicate IDs are repaired; its label still identifies the character.
    if (byLabel.length > 0) return resolveMatches(byLabel);
    return resolveMatches(byId);
  }
  const byName = matchesFor(entities, entity => entity.name === reference);
  if (byName.length > 0) return resolveMatches(narrowByLabel(byName, label));
  if (byLabel.length > 0) return resolveMatches(byLabel);
  return { status: 'missing' };
}

function defaultEntityId() {
  const raw = globalThis.crypto?.randomUUID?.() ?? `${Date.now().toString(36)}${Math.random().toString(36).slice(2)}`;
  return `ent-${raw.replaceAll('-', '').slice(0, 6)}`;
}

export function resolveDuplicateEntityId(
  entities: readonly StoryEntity[],
  duplicateId: string,
  selectedIndex: number,
  createId: () => string = defaultEntityId,
): { entities: StoryEntity[]; selectedId: string } | null {
  const selected = entities[selectedIndex];
  if (!selected || selected.id !== duplicateId || entities.filter(entity => entity.id === duplicateId).length <= 1) {
    return null;
  }
  const used = new Set(entities.map(entity => entity.id));
  const allocate = () => {
    let id = createId().trim();
    while (!id || id === duplicateId || used.has(id)) id = createId().trim();
    used.add(id);
    return id;
  };
  return {
    entities: entities.map((entity, index) =>
      entity.id === duplicateId && index !== selectedIndex ? { ...entity, id: allocate() } : entity),
    selectedId: duplicateId,
  };
}

export function ambiguousLockCharacters(
  canvas: Pick<CanvasDocument, 'consistencyLock'> | undefined,
  entities: readonly StoryEntity[] | undefined,
): AmbiguousEntityReference[] {
  const lock = canvas?.consistencyLock;
  if (!lock?.locked || !entities?.length) return [];
  const ambiguous: AmbiguousEntityReference[] = [];
  const seen = new Set<string>();
  for (const id of lock.characterIds ?? []) {
    if (seen.has(id)) continue;
    seen.add(id);
    const resolution = resolveEntityById(entities, id);
    if (resolution.status === 'ambiguous') ambiguous.push({ id, matches: resolution.matches });
  }
  return ambiguous.sort((left, right) => compareText(left.id, right.id));
}

export function hasConsistencyPrompt(
  canvas: CanvasDocument | undefined,
  node: CanvasNode,
  entities?: readonly StoryEntity[],
): boolean {
  const lock = canvas?.consistencyLock;
  if (!lock?.locked || (node.type !== 'image' && node.type !== 'video')) return false;
  if (lock.stylePrompt?.trim() || lock.styleId || lock.paletteId) return true;
  const characterIds = lock.characterIds ?? [];
  if (characterIds.length === 0) return false;
  if (!entities) return true;
  return characterIds.some((charId) => {
    const matches = entitiesForId(entities, charId);
    if (matches.length > 0) return matches.some(({ entity }) => Boolean(entity.visualPrompt?.trim()));
    // Non-entity IDs may reference a MaterialPreset character snippet.
    return true;
  });
}

const ambiguityLocaleCopy: Record<NodeValidationLocale, typeof characterAmbiguityCopy.zh> = {
  'zh-CN': characterAmbiguityCopy.zh,
  'en-US': characterAmbiguityCopy.en,
  'ja-JP': characterAmbiguityCopy.en,
  'ko-KR': characterAmbiguityCopy.en,
};

function characterLabel(entity: StoryEntity) {
  return entity.name?.trim() || entity.id;
}

export function consistencyCharacterAmbiguityIssue(
  canvas: CanvasDocument | undefined,
  node: CanvasNode,
  entities?: readonly StoryEntity[],
  locale: NodeValidationLocale = 'zh-CN',
): NodeValidationIssue | null {
  if (!canvas || (node.type !== 'image' && node.type !== 'video')) return null;
  const ambiguous = ambiguousLockCharacters(canvas, entities);
  if (ambiguous.length === 0) return null;
  const copy = ambiguityLocaleCopy[locale] ?? characterAmbiguityCopy.en;
  const details = ambiguous.map(({ id, matches }) => {
    const names = [...new Set(matches.map(({ entity }) => characterLabel(entity)))].join(copy.namesSeparator);
    return copy.match.replace('{id}', id).replace('{names}', names);
  });
  return {
    code: 'consistency_character_ambiguous',
    message: `${copy.base}${copy.detailPrefix}${details.join(copy.detailSeparator)}${copy.detailSuffix}`,
    nodeId: node.id,
    nodeType: node.type,
    ...(node.data.mode ? { mode: node.data.mode } : {}),
  };
}
