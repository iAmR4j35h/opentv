import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import { AgentRuntime } from '../server/agents/runtime.ts';
import { buildTurnContext } from '../server/agents/turn-context.ts';
import { ProjectStore } from '../server/projects/store.ts';
import { ProviderService } from '../server/providers/store.ts';
import { WorkflowExecutor, type ProviderGatewayLike } from '../server/workflows/executor.ts';
import { collectConsumedNodeMediaRefs, validateCanvasNodeInputs, validateCanvasWorkflowInputs } from '../shared/node-validation.ts';
import type { StoryEntity } from '../shared/types.ts';

function entity(id: string, name: string, description: string, visualPrompt: string): StoryEntity {
  return {
    id, name, kind: 'character', description, visualPrompt,
    voiceId: name, refAssetPath: `assets/refs/${name.toLowerCase()}.png`, refNodeId: `sheet-${name.toLowerCase()}`,
  };
}

const duplicateCast = [
  entity('c1', 'Mira', 'Pilot of the old crew', 'short silver hair, flight suit'),
  entity('c1', 'Sam', 'Navigator with a secret', 'curly dark hair, blue scarf'),
  entity('c1', 'Alex', 'Mechanic who fixes everything', 'shaved head, oil-stained jacket'),
  entity('c2', 'Nora', 'Station chief', 'long braid, green coat'),
];

async function setup(t: TestContext, entities: StoryEntity[] = duplicateCast) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'opentv-entity-ambiguity-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const store = new ProjectStore(root);
  const { project, canvas } = await store.createProject({ name: 'Legacy duplicate cast' });
  const ids = [project.id, canvas.id] as const;
  await store.addNode(...ids, {
    id: 'shot', type: 'image', data: { label: 'Shot', prompt: 'rainy street', mode: 'text-to-image' },
  });
  await store.updateProject(project.id, { entities });
  const { revision } = await store.updateCanvas(...ids, {
    consistencyLock: { locked: true, characterIds: ['c1', 'c2'] },
  });
  return { root, store, ids, revision };
}

function runtimeFor(root: string, store: ProjectStore) {
  return new AgentRuntime({ projectStore: store, providers: new ProviderService(path.join(root, 'config.json')) });
}

test('duplicate character IDs are ambiguous in Agent and validation regardless of list order', async t => {
  const { root, store, ids } = await setup(t);
  const reopened = new ProjectStore(root);
  const runtime = runtimeFor(root, reopened);
  const savedProject = await reopened.getProject(ids[0]);
  const savedCanvas = await reopened.getCanvas(...ids);
  const node = savedCanvas.nodes.find(n => n.id === 'shot')!;

  const validate = (entities: StoryEntity[]) =>
    validateCanvasNodeInputs(savedCanvas, node, { entities, locale: 'en-US' });

  const firstIssue = validate(savedProject.entities!);
  assert.equal(firstIssue?.code, 'consistency_character_ambiguous');
  assert.match(firstIssue!.message, /c1/);
  for (const name of ['Alex', 'Mira', 'Sam']) assert.match(firstIssue!.message, new RegExp(name));
  assert.equal(
    validateCanvasWorkflowInputs(savedCanvas, ['shot'], 'en-US', savedProject.entities)?.code,
    'consistency_character_ambiguous',
  );
  assert.equal(validateCanvasNodeInputs({
    ...savedCanvas, consistencyLock: { locked: true, characterIds: ['c2'] },
  }, node, { entities: savedProject.entities, locale: 'en-US' }), null);

  const resolved = await runtime.resolveMentions(ids[0], ids[1], '@entity:c1 @entity:c2');
  assert.equal(resolved.contextLines.length, 2);
  const ambiguousLine = resolved.contextLines.find(line => line.includes('@entity:c1'))!;
  assert.ok(ambiguousLine, JSON.stringify(resolved.contextLines));
  for (const description of ['Pilot of the old crew', 'Navigator with a secret', 'Mechanic who fixes everything']) {
    assert.ok(!ambiguousLine.includes(description), ambiguousLine);
  }
  for (const name of ['Alex', 'Mira', 'Sam']) assert.match(ambiguousLine, new RegExp(name));
  assert.ok(ambiguousLine.indexOf('Alex') < ambiguousLine.indexOf('Mira'));
  assert.ok(ambiguousLine.indexOf('Mira') < ambiguousLine.indexOf('Sam'));
  const uniqueLine = resolved.contextLines.find(line => line.includes('@entity:c2'))!;
  assert.match(uniqueLine, /Station chief/);

  const turnContext = buildTurnContext({
    project: savedProject, canvas: savedCanvas, mode: 'plan', references: [], query: 'use the cast',
  });
  const projectContext = JSON.parse(turnContext.match(/<project_context>(.*?)<\/project_context>/)![1]);
  assert.deepEqual(projectContext.consistencyLock.characters, [
    { id: 'c1', ambiguous: true, candidates: ['Alex', 'Mira', 'Sam'] },
    { id: 'c2', name: 'Nora' },
  ]);

  const forwardConsumed = collectConsumedNodeMediaRefs(savedCanvas, node, { entities: savedProject.entities });
  const reversedEntities = [...savedProject.entities!].reverse();
  await reopened.updateProject(ids[0], { entities: reversedEntities });
  await store.updateProject(ids[0], { entities: reversedEntities });

  const orderReopened = new ProjectStore(root);
  const orderRuntime = runtimeFor(root, orderReopened);
  const reversedProject = await orderReopened.getProject(ids[0]);
  const reversedCanvas = await orderReopened.getCanvas(...ids);
  const reversedNode = reversedCanvas.nodes.find(n => n.id === 'shot')!;
  const reversedIssue = validateCanvasNodeInputs(reversedCanvas, reversedNode, {
    entities: reversedProject.entities, locale: 'en-US',
  });
  assert.equal(reversedIssue?.code, firstIssue?.code);
  assert.equal(reversedIssue?.message, firstIssue?.message);

  const reversedMentions = await orderRuntime.resolveMentions(ids[0], ids[1], '@entity:c1 @entity:c2');
  assert.deepEqual(reversedMentions.contextLines, resolved.contextLines);
  assert.deepEqual(
    JSON.parse(buildTurnContext({
      project: reversedProject, canvas: reversedCanvas, mode: 'plan', references: [], query: 'use the cast',
    }).match(/<project_context>(.*?)<\/project_context>/)![1]).consistencyLock.characters,
    projectContext.consistencyLock.characters,
  );
  assert.deepEqual(
    collectConsumedNodeMediaRefs(reversedCanvas, reversedNode, { entities: reversedProject.entities })
      .map(ref => [ref.kind, ref.relativePath]).sort(),
    forwardConsumed.map(ref => [ref.kind, ref.relativePath]).sort(),
  );
});

test('a labeled Agent mention resolves a unique duplicate-ID character instead of the first one', async t => {
  const { root, ids } = await setup(t);
  const reopened = new ProjectStore(root);
  const runtime = runtimeFor(root, reopened);
  for (const [label, description] of [
    ['Sam', 'Navigator with a secret'],
    ['Alex', 'Mechanic who fixes everything'],
  ] as const) {
    const resolved = await runtime.resolveMentions(ids[0], ids[1], '@entity:c1', [
      { kind: 'entity', id: 'c1', label, value: '@entity:c1' },
    ]);
    assert.equal(resolved.contextLines.length, 1);
    assert.match(resolved.contextLines[0], new RegExp(description));
    assert.ok(!resolved.contextLines[0].includes('Pilot of the old crew'));
  }
});

test('generation rejects ambiguous locked characters before calling providers', async t => {
  const { root, ids, revision } = await setup(t);
  const calls: string[] = [];
  const providers: ProviderGatewayLike = {
    async generateText() { throw new Error('unexpected text call'); },
    async generateImage(input) { calls.push(input.prompt); return { outputs: [], model: 'image' }; },
    async generateVideo() { throw new Error('unexpected video call'); },
    async generateAudio() { throw new Error('unexpected audio call'); },
  };
  const executor = new WorkflowExecutor(new ProjectStore(root), providers);
  await assert.rejects(executor.runNode(...ids, 'shot', { guarded: true, expectedRevision: revision }), {
    code: 'consistency_character_ambiguous',
  });
  assert.deepEqual(calls, []);
  assert.deepEqual(executor.listJobs(), []);
});

test('creator can resolve duplicate IDs, save and reopen with characters and assets intact', async t => {
  const { root, store, ids } = await setup(t);
  const initial = new ProjectStore(root);
  const beforeEntities = (await initial.getProject(ids[0])).entities!;
  const beforeCanvas = await initial.getCanvas(...ids);
  const beforeNode = beforeCanvas.nodes.find(n => n.id === 'shot')!;
  assert.equal(
    validateCanvasNodeInputs(beforeCanvas, beforeNode, { entities: beforeEntities, locale: 'en-US' })?.code,
    'consistency_character_ambiguous',
  );

  const repaired = beforeEntities.map(item =>
    item.id !== 'c1' || item.name === 'Mira'
      ? item
      : { ...item, id: item.name === 'Sam' ? 'sam' : 'alex' });
  await store.updateProject(ids[0], { entities: repaired });
  await store.updateCanvas(...ids, {
    consistencyLock: { locked: true, characterIds: ['sam', 'c2'] },
  });

  const reopened = new ProjectStore(root);
  const savedProject = await reopened.getProject(ids[0]);
  const savedCanvas = await reopened.getCanvas(...ids);
  const savedNode = savedCanvas.nodes.find(n => n.id === 'shot')!;
  assert.deepEqual(savedProject.entities, repaired);
  assert.deepEqual(savedProject.entities!.map(item => item.refAssetPath), beforeEntities.map(item => item.refAssetPath));
  assert.deepEqual(savedProject.entities!.map(item => item.refNodeId), beforeEntities.map(item => item.refNodeId));
  assert.equal(validateCanvasNodeInputs(savedCanvas, savedNode, {
    entities: savedProject.entities, locale: 'en-US',
  }), null);
  assert.equal(validateCanvasWorkflowInputs(savedCanvas, ['shot'], 'en-US', savedProject.entities), null);

  const runtime = runtimeFor(root, reopened);
  const resolved = await runtime.resolveMentions(ids[0], ids[1], '@entity:sam @entity:c1 @entity:c2');
  assert.equal(resolved.contextLines.length, 3);
  assert.match(resolved.contextLines[0], /Navigator with a secret/);
  assert.match(resolved.contextLines[1], /Pilot of the old crew/);
  assert.match(resolved.contextLines[2], /Station chief/);

  const turnContext = buildTurnContext({
    project: savedProject, canvas: savedCanvas, mode: 'plan', references: [], query: 'use the cast',
  });
  const projectContext = JSON.parse(turnContext.match(/<project_context>(.*?)<\/project_context>/)![1]);
  assert.deepEqual(projectContext.consistencyLock.characters, [
    { id: 'sam', name: 'Sam' },
    { id: 'c2', name: 'Nora' },
  ]);
  const consumed = collectConsumedNodeMediaRefs(savedCanvas, savedNode, { entities: savedProject.entities });
  assert.deepEqual(consumed.map(ref => ref.relativePath), ['assets/refs/sam.png', 'assets/refs/nora.png']);
});
