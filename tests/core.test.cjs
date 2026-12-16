'use strict';

const assert = require('node:assert/strict');
const Core = require('../src/core.js');

let passed = 0;
function test(name, fn) {
  try {
    fn();
    passed += 1;
    console.log(`ok - ${name}`);
  } catch (error) {
    console.error(`FAIL - ${name}`);
    console.error(error && error.stack || error);
    process.exitCode = 1;
  }
}

test('extracts marker-inside cc blocks (task, brief, launch, state)', () => {
  const text = [
    'Готово. Артефакты:',
    '```cc-task',
    '<!-- cc-task: docs/codex/tasks/demo.md -->',
    '# OPS Task: Demo',
    '',
    'Task shape: standalone',
    '```',
    '',
    '```cc-brief',
    '<!-- cc-brief: docs/codex/stage_briefs/demo.md -->',
    '# Stage Brief: Demo',
    '```',
    '',
    '```cc-launch',
    '<!-- cc-launch -->',
    'Use AGENTS.md.',
    '',
    'Execute:',
    'docs/codex/tasks/demo.md',
    '',
    'Follow the repository sequential bootstrap flow.',
    '```',
    '',
    '```cc-state',
    '<!-- cc-state: PROJECT_DEFINITION.md -->',
    '# Project Definition',
    '',
    'Demo project',
    '```',
  ].join('\n');
  const parsed = Core.extractArtifacts(text);
  assert.equal(parsed.task.path, 'docs/codex/tasks/demo.md');
  assert.match(parsed.task.content, /Task shape: standalone/);
  assert.equal(parsed.brief.path, 'docs/codex/stage_briefs/demo.md');
  assert.match(parsed.launch.content, /^Use AGENTS\.md\./);
  assert.equal(parsed.states['PROJECT_DEFINITION.md'].content, '# Project Definition\n\nDemo project');
  assert.equal(parsed.blocks.length, 4);
  assert.doesNotMatch(parsed.task.content, /cc-task:/);
  assert.doesNotMatch(parsed.launch.content, /cc-launch/);
  assert.equal(Core.detectStateUpdates(parsed).length, 1);
});

test('derives a canonical state owner from the content heading when marker/path is absent', () => {
  const text = [
    '```cc-state',
    '# Operation Memory',
    '',
    'Continuation point.',
    '```',
    '```cc-state',
    '# Project Definition',
    '',
    'Definition.',
    '```',
  ].join('\n');
  const parsed = Core.extractArtifacts(text);
  assert.ok(parsed.states['OPERATION_MEMORY.md']);
  assert.ok(parsed.states['PROJECT_DEFINITION.md']);
  assert.equal(Core.ownerFromContent('# Stage Plan'), 'STAGE_PLAN.md');
  assert.equal(Core.ownerFromContent('# Architecture'), 'ARCHITECTURE.md');
});

test('detects memory files from filename labels before plain Markdown fences', () => {
  const markdown = [
    '### 4. Компактное содержимое для файлов (Черновик)',
    '',
    '`PROJECT_DEFINITION.md`',
    '',
    '```markdown',
    '# Project Definition',
    '',
    '## Цель',
    '',
    'Проверить извлечение Monaco.',
    '```',
    '',
    '**STAGE_PLAN.md**',
    '',
    '```markdown',
    '# Stage Plan',
    '',
    '- Шаг 1',
    '```',
  ].join('\n');
  const parsed = Core.extractArtifacts(markdown);
  assert.equal(parsed.states['PROJECT_DEFINITION.md'].content, '# Project Definition\n\n## Цель\n\nПроверить извлечение Monaco.');
  assert.equal(parsed.states['STAGE_PLAN.md'].content, '# Stage Plan\n\n- Шаг 1');
});

test('recognises filename labels with headings, emphasis, prefixes and paths', () => {
  assert.equal(Core.ownerFromLabelLine('`PROJECT_DEFINITION.md`'), 'PROJECT_DEFINITION.md');
  assert.equal(Core.ownerFromLabelLine('**STAGE_PLAN.md**'), 'STAGE_PLAN.md');
  assert.equal(Core.ownerFromLabelLine('### ARCHITECTURE.md'), 'ARCHITECTURE.md');
  assert.equal(Core.ownerFromLabelLine('#### 4. OPERATION_MEMORY.md'), 'OPERATION_MEMORY.md');
  assert.equal(Core.ownerFromLabelLine('### 4.1. *PROJECT_DEFINITION.md*'), 'PROJECT_DEFINITION.md');
  assert.equal(Core.ownerFromLabelLine('Файл: PROJECT_DEFINITION.md'), 'PROJECT_DEFINITION.md');
  assert.equal(Core.ownerFromLabelLine('**PROJECT_DEFINITION.md** (черновик)'), 'PROJECT_DEFINITION.md');
  assert.equal(Core.ownerFromLabelLine('PROJECT_DEFINITION.md — обновлённое содержимое'), 'PROJECT_DEFINITION.md');
  assert.equal(Core.ownerFromLabelLine('docs/state/STAGE_PLAN.md'), 'STAGE_PLAN.md');
  assert.equal(Core.ownerFromLabelLine('4. Компактное содержимое для файлов (Черновик)'), '');
  assert.equal(Core.ownerFromLabelLine('Не меняйте PROJECT_DEFINITION.md в этом ответе'), '');
});

test('does not treat an unlabelled Markdown fence as a memory file', () => {
  const parsed = Core.extractArtifacts('```markdown\n# Project Definition\n\nText\n```');
  assert.deepEqual(parsed.states, {});
});

test('supports legacy fence info with a path', () => {
  const text = [
    '```cc-task docs/codex/tasks/legacy.md',
    '# OPS Task: Legacy',
    '```',
    '```cc-state STAGE_PLAN.md',
    '# Stage Plan',
    '```',
  ].join('\n');
  const parsed = Core.extractArtifacts(text);
  assert.equal(parsed.task.path, 'docs/codex/tasks/legacy.md');
  assert.equal(parsed.states['STAGE_PLAN.md'].content, '# Stage Plan');
});

test('supports marker line before a plain fence', () => {
  const text = [
    '**CC-TASK: docs/codex/tasks/preceding.md**',
    '```markdown',
    '# OPS Task: Preceding',
    '```',
  ].join('\n');
  const parsed = Core.extractArtifacts(text);
  assert.equal(parsed.task.path, 'docs/codex/tasks/preceding.md');
  assert.match(parsed.task.content, /OPS Task: Preceding/);
});

test('supports marker inside an unlabelled fence', () => {
  const text = [
    '```markdown',
    '<!-- cc-brief: docs/codex/stage_briefs/unlabelled.md -->',
    '# Stage Brief: Unlabelled',
    '```',
  ].join('\n');
  const parsed = Core.extractArtifacts(text);
  assert.equal(parsed.brief.path, 'docs/codex/stage_briefs/unlabelled.md');
});

test('preserves nested code fences in a longer outer fence', () => {
  const text = [
    '````cc-task',
    '<!-- cc-task: docs/codex/tasks/nested.md -->',
    '# OPS Task: Nested',
    '',
    'Example:',
    '```js',
    'console.log("x");',
    '```',
    '````',
  ].join('\n');
  const parsed = Core.extractArtifacts(text);
  assert.equal(parsed.task.path, 'docs/codex/tasks/nested.md');
  assert.match(parsed.task.content, /```js\nconsole\.log\("x"\);\n```/);
});

test('ignores unknown state owners and keeps only canonical owners', () => {
  const text = [
    '```cc-state',
    '<!-- cc-state: NOTES.md -->',
    'notes',
    '```',
    '```cc-state',
    '<!-- cc-state: ARCHITECTURE.md -->',
    'arch',
    '```',
    '```cc-state',
    '<!-- cc-state: OPERATION_MEMORY -->',
    'memory',
    '```',
  ].join('\n');
  const parsed = Core.extractArtifacts(text);
  assert.deepEqual(Object.keys(parsed.states).sort(), ['ARCHITECTURE.md', 'OPERATION_MEMORY.md']);
});

test('does not derive a traversal path from a malformed target', () => {
  const text = [
    '```cc-task',
    '<!-- cc-task: ../escape.md -->',
    '# OPS Task: Escaped',
    '```',
  ].join('\n');
  const parsed = Core.extractArtifacts(text);
  assert.doesNotMatch(parsed.task.path, /\.\./);
  assert.match(parsed.task.path, /^docs\/codex\/tasks\//);
});

test('canonical task builder emits required OPS fields for TS-A', () => {
  const markdown = Core.buildOpsTask({
    slug: 'demo-task',
    title: 'Demo Task',
    taskShape: 'standalone',
    task: 'Do the thing.',
    intent: 'implementation',
    scope: 'One module.',
    expectedArtifact: 'Diff.',
    constraints: 'No new deps.',
    validation: 'Run tests.',
    stop: 'Stop on contract change.',
    finalResponse: 'Report files and checks.',
    route: 'L2',
  });
  assert.match(markdown, /^# OPS Task: Demo Task/);
  assert.match(markdown, /^Task shape: standalone$/m);
  assert.match(markdown, /^Use AGENTS\.md\.$/m);
  assert.match(markdown, /^Workflow activation:$/m);
  assert.match(markdown, /^Task:\nDo the thing\.$/m);
  assert.match(markdown, /^Intent:\nimplementation$/m);
  assert.match(markdown, /^Scope:\nOne module\.$/m);
  assert.match(markdown, /^Expected artifact:\nDiff\.$/m);
  assert.match(markdown, /^Constraints \/ out of scope:\nNo new deps\.$/m);
  assert.match(markdown, /^Validation \/ evidence:\nRun tests\.$/m);
  assert.match(markdown, /^Stop \/ escalation:\nStop on contract change\.$/m);
  assert.match(markdown, /^Final response:\nReport files and checks\.$/m);
  assert.match(markdown, /^Recommended route:\nL2$/m);
  assert.doesNotMatch(markdown, /^Stage Brief:/m);
});

test('canonical task builder emits Stage Brief reference for TS-B', () => {
  const markdown = Core.buildOpsTask({
    slug: 'brief-task',
    taskShape: 'brief-backed',
    task: 'Implement accepted contract.',
    briefPath: 'docs/codex/stage_briefs/brief-task.md',
  });
  assert.match(markdown, /^Task shape: brief-backed$/m);
  assert.match(markdown, /^Stage Brief: docs\/codex\/stage_briefs\/brief-task\.md$/m);
  assert.equal(Core.detectTaskShape(markdown), 'brief-backed');
  assert.equal(Core.detectBriefReference(markdown), 'docs/codex/stage_briefs/brief-task.md');
});

test('Fixed Launch Prompt is only the activation envelope', () => {
  const prompt = Core.buildLaunchPrompt('docs/codex/tasks/demo.md');
  assert.equal(prompt, [
    'Use AGENTS.md.',
    '',
    'Execute:',
    'docs/codex/tasks/demo.md',
    '',
    'Follow the repository sequential bootstrap flow.',
  ].join('\n'));
  assert.doesNotMatch(prompt, /Scope:|Task:/);
});

test('Markdown comparison ignores CRLF and outer whitespace only', () => {
  assert.equal(Core.sameMarkdownContent('# A\r\n\r\ntext\r\n', '# A\n\ntext'), true);
  assert.equal(Core.sameMarkdownContent('# A\n\ntext', '# A\n\ntext\n'), true);
  assert.equal(Core.sameMarkdownContent('# A\n\ntext', '# B\n\ntext'), false);
  assert.equal(Core.sameMarkdownContent('# A\n\ntext', '# A\n\n text'), false);
});

test('slugify transliterates Cyrillic and normalizes symbols', () => {
  assert.equal(Core.slugify('Привет, Мир! v2'), 'privet-mir-v2');
  assert.equal(Core.slugify('***'), 'task');
});

test('normalizeRepoPath rejects traversal and absolute paths', () => {
  assert.equal(Core.normalizeRepoPath('./docs/codex/tasks/a.md'), 'docs/codex/tasks/a.md');
  assert.equal(Core.normalizeRepoPath('docs\\codex\\tasks\\a.md'), 'docs/codex/tasks/a.md');
  assert.equal(Core.normalizeRepoPath('../secret.md'), '');
  assert.equal(Core.normalizeRepoPath('/etc/passwd'), '');
  assert.equal(Core.normalizeRepoPath('C:\\secret.md'), '');
});

test('builds a placement PowerShell script with base64 content', () => {
  const artifacts = {
    task: { path: 'docs/codex/tasks/place.md', content: '# Task\n\nBody with \'quotes\' and кириллица\n' },
    brief: { path: "docs/codex/stage_briefs/it's-brief.md", content: '# Brief\n' },
  };
  const script = Core.buildPlacementScript(artifacts);
  assert.match(script, /\$ErrorActionPreference = 'Stop'/);
  assert.match(script, /docs\/codex\/tasks\/place\.md/);
  assert.ok(script.includes(Core.utf8ToBase64(artifacts.task.content)));
  assert.ok(script.includes("docs/codex/stage_briefs/it''s-brief.md"));
  const decoded = Buffer.from(Core.utf8ToBase64(artifacts.task.content), 'base64').toString('utf8');
  assert.equal(decoded, artifacts.task.content);
});

test('placement script omits invalid artifact paths', () => {
  const script = Core.buildPlacementScript({
    task: { path: '../escape.md', content: 'x' },
  });
  assert.equal(script, '');
});

test('portable prompt includes launch, task and brief', () => {
  const artifacts = {
    task: { path: 'docs/codex/tasks/portable.md', content: '# Task content' },
    brief: { path: 'docs/codex/stage_briefs/portable.md', content: '# Brief content' },
  };
  const prompt = Core.buildPortablePrompt(artifacts);
  assert.match(prompt, /Fixed Launch Prompt/);
  assert.match(prompt, /docs\/codex\/tasks\/portable\.md/);
  assert.match(prompt, /# Task content/);
  assert.match(prompt, /# Brief content/);
});

test('stateBlocks uses a longer fence when content contains fences', () => {
  const state = {
    'PROJECT_DEFINITION.md': { generation: 1, content: '# P\n```js\nx\n```\n' },
    'STAGE_PLAN.md': { generation: 1, content: '# S' },
  };
  const blocks = Core.stateBlocks(state);
  assert.match(blocks, /````cc-state PROJECT_DEFINITION\.md/);
  assert.match(blocks, /```cc-state STAGE_PLAN\.md/);
});

test('action prompt builders cover every declared action', () => {
  assert.equal(Core.ACTIONS.length, 14);
  for (const action of Core.ACTIONS) {
    const prompt = Core.buildActionPrompt(action.id, {
      projectKey: 'project:test',
      chatKey: 'chat:test',
      state: {
        'PROJECT_DEFINITION.md': { generation: 1, content: '# Project Definition' },
      },
      artifacts: {
        task: { path: 'docs/codex/tasks/x.md', content: '# OPS Task: X' },
        brief: null,
      },
      result: 'executor result',
      lastUser: 'user request',
      additional: 'focus',
      rolePrompt: Core.ROLE_CONTRACT,
    });
    assert.ok(prompt.length > 80, action.id);
    assert.match(prompt, new RegExp(`Command Center ·|активация оркестратора`));
  }
});

test('action prompt headers use canonical stage labels', () => {
  for (const action of Core.ACTIONS) {
    const prompt = Core.buildActionPrompt(action.id, {
      rolePrompt: Core.ROLE_CONTRACT,
      state: null,
      artifacts: null,
      result: 'result',
      additional: '',
    });
    assert.equal(prompt.split('\n')[0], `[Command Center · ${action.stage}]`, action.id);
    assert.equal(Core.stageLabelForPrompt(prompt.split('\n')[0]), action.stage, action.id);
  }
  assert.equal(Core.stageLabelForAction('bootstrap'), 'Активация оркестратора');
  assert.equal(Core.stageLabelForAction('unknown'), '');
  assert.equal(Core.STAGE_FALLBACK, 'Свободный диалог');
});

test('stageLabelForPrompt recognises headers, legacy titles and manual keywords', () => {
  assert.equal(Core.stageLabelForPrompt('[Command Center · Активация оркестратора]'), 'Активация оркестратора');
  assert.equal(Core.stageLabelForPrompt('[Command Center · Проверка намерения]'), 'Проверка намерения');
  assert.equal(Core.stageLabelForPrompt('[Command Center · Проверить намерение]'), 'Проверка намерения');
  assert.equal(Core.stageLabelForPrompt('[Command Center · Stage 0]'), 'Stage 0');
  assert.equal(Core.stageLabelForPrompt('[Command Center · OPS Task · TS-A]'), 'OPS Task · TS-A');
  assert.equal(Core.stageLabelForPrompt('[Command Center · Review результата исполнения]'), 'Review результата');
  assert.equal(Core.stageLabelForPrompt('Переходим к Stage 0'), 'Stage 0');
  assert.equal(Core.stageLabelForPrompt('Нужно сделать проверку намерений'), 'Проверка намерения');
  assert.equal(Core.stageLabelForPrompt('Подготовь Stage Brief и brief-backed OPS Task'), 'Stage Brief + OPS Task · TS-B');
  assert.equal(Core.stageLabelForPrompt('Сделай review результата'), 'Review результата');
  assert.equal(Core.stageLabelForPrompt('Восстанови контекст из памяти'), 'Восстановление контекста');
  assert.equal(Core.stageLabelForPrompt('Просто вопрос по проекту'), '');
});

test('nextActionForStage defines the default Next sequence', () => {
  assert.equal(Core.nextActionForStage(Core.STAGE_FALLBACK), 'bootstrap');
  assert.equal(Core.nextActionForStage(Core.stageLabelForAction('bootstrap')), 'intent');
  assert.equal(Core.nextActionForStage(Core.stageLabelForAction('intent')), 'stage0');
  assert.equal(Core.nextActionForStage(Core.stageLabelForAction('stage0')), 'frame');
  assert.equal(Core.nextActionForStage(Core.stageLabelForAction('frame')), 'step');
  assert.equal(Core.nextActionForStage(Core.stageLabelForAction('step')), 'gate');
  assert.equal(Core.nextActionForStage(Core.stageLabelForAction('gate')), 'decision');
  assert.equal(Core.nextActionForStage(Core.stageLabelForAction('decision')), 'task-tsa');
  assert.equal(Core.nextActionForStage(Core.stageLabelForAction('task-tsa')), 'review');
  assert.equal(Core.nextActionForStage(Core.stageLabelForAction('task-tsb')), 'review');
  assert.equal(Core.nextActionForStage(Core.stageLabelForAction('audit')), 'review');
  assert.equal(Core.nextActionForStage(Core.stageLabelForAction('fix')), 'review');
  assert.equal(Core.nextActionForStage(Core.stageLabelForAction('save-state')), 'step');
  assert.equal(Core.nextActionForStage(Core.stageLabelForAction('recover')), 'step');
  assert.equal(Core.nextActionForStage(Core.stageLabelForAction('review'), 'Review: findings отсутствуют.'), 'save-state');
  assert.equal(Core.nextActionForStage(Core.stageLabelForAction('review'), 'Требуется Fix-loop: есть замечания.'), 'fix');
  assert.equal(Core.nextActionForStage('Неизвестная стадия'), '');
  for (const action of Core.ACTIONS) {
    assert.ok(Core.nextActionForStage(action.stage, ''), action.id);
  }
});

test('artifact-producing actions require marker format instructions', () => {
  for (const id of ['audit', 'task-tsa', 'task-tsb', 'fix']) {
    const prompt = Core.buildActionPrompt(id, { state: null, artifacts: null });
    assert.match(prompt, /<!-- cc-task: docs\/codex\/tasks\/<slug>\.md -->/);
    assert.match(prompt, /cc-launch/);
  }
  const statePrompt = Core.buildActionPrompt('save-state', { state: null });
  assert.match(statePrompt, /<!-- cc-state: PROJECT_DEFINITION\.md -->/);
});

test('bootstrap prompt includes role and saved state', () => {
  const prompt = Core.buildBootstrapPrompt({
    projectKey: 'project:abc',
    chatKey: 'chat:def',
    rolePrompt: 'CUSTOM ROLE',
    state: {
      'PROJECT_DEFINITION.md': { generation: 2, content: '# Definition' },
    },
  });
  assert.match(prompt, /CUSTOM ROLE/);
  assert.match(prompt, /project:abc/);
  assert.match(prompt, /cc-state PROJECT_DEFINITION\.md/);
  assert.match(prompt, /# Definition/);
});

test('bootstrap prompt states when Working State is absent', () => {
  const prompt = Core.buildBootstrapPrompt({ projectKey: 'default' });
  assert.match(prompt, /Working State в панели ещё не сохранён/);
  assert.doesNotMatch(prompt, /cc-state PROJECT_DEFINITION\.md/);
});

test('hasSavedState rejects uninitialized templates', () => {
  assert.equal(Core.hasSavedState({
    'PROJECT_DEFINITION.md': { generation: 0, content: '# template' },
  }), false);
  assert.equal(Core.hasSavedState({
    'PROJECT_DEFINITION.md': { generation: 1, content: '# saved' },
  }), true);
});

test('review prompt includes artifacts and result', () => {
  const prompt = Core.buildReviewPrompt({
    artifacts: { task: { path: 'docs/codex/tasks/r.md', content: '# TASK BODY' } },
    result: 'RESULT BODY',
    state: null,
  });
  assert.match(prompt, /OPS Task: docs\/codex\/tasks\/r\.md/);
  assert.match(prompt, /# TASK BODY/);
  assert.match(prompt, /RESULT BODY/);
});

test('review action without result still produces a prompt', () => {
  const prompt = Core.buildActionPrompt('review', { artifacts: null, state: null, result: '' });
  assert.match(prompt, /результат не передан/);
});

console.log(`\n${passed} core tests passed`);
