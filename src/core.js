/*
 * Command Center — Qwen Bridge
 * Core (no DOM / no browser dependencies).
 *
 * This file is bundled into qwen-command-center.user.js by tools/build.mjs.
 * It is also require()-able from Node for tests.
 */
(function (global) {
  'use strict';

  const VERSION = '1.3.0';

  const OWNERS = [
    'OPERATION_MEMORY.md',
    'STAGE_PLAN.md',
    'PROJECT_DEFINITION.md',
    'ARCHITECTURE.md',
  ];

  const OWNER_LABELS = {
    'OPERATION_MEMORY.md': 'Оперативная память и точка продолжения',
    'STAGE_PLAN.md': 'Карта этапов и их состояние',
    'PROJECT_DEFINITION.md': 'Определение проекта',
    'ARCHITECTURE.md': 'Принятые архитектурные решения',
  };

  const OWNER_TEMPLATES = {
    'OPERATION_MEMORY.md': [
      '# Operation Memory',
      '',
      '> Не заполнено. Здесь хранится компактная оперативная точка продолжения.',
      '',
      '## Текущая позиция',
      '',
      '- Stage: не выбран',
      '- Step: не выбран',
      '- Точка продолжения: не определена',
      '',
    ].join('\n'),
    'STAGE_PLAN.md': [
      '# Stage Plan',
      '',
      '> Не заполнено. Верхнеуровневая карта Stage формируется в Stage 0.',
      '',
    ].join('\n'),
    'PROJECT_DEFINITION.md': [
      '# Project Definition',
      '',
      '> Не заполнено. Определяется в Stage 0 и уточняется по принятым решениям.',
      '',
    ].join('\n'),
    'ARCHITECTURE.md': [
      '# Architecture',
      '',
      '> Не заполнено. Фиксируются только принятые архитектурные решения и контракты.',
      '',
    ].join('\n'),
  };

  const TASK_ROOTS = {
    task: 'docs/codex/tasks',
    brief: 'docs/codex/stage_briefs',
  };

  const TASK_SHAPES = ['standalone', 'brief-backed'];
  const ROUTES = ['auto-route', 'L0', 'L1', 'L2', 'L3', 'L4', 'L5'];
  const INTENTS = [
    'implementation',
    'audit',
    'code-review',
    'test-writing',
    'docs-update',
    'route-analysis',
    'report-only',
    'other',
  ];

  const ACTION_GROUPS = [
    {
      id: 'start',
      title: 'Запуск',
      hint: 'Активация роли, проверка намерения и Stage 0.',
    },
    {
      id: 'stage',
      title: 'Рабочий Stage',
      hint: 'Рамка этапа, Step-loop, Gate и Decision gate.',
    },
    {
      id: 'handoff',
      title: 'Передача в исполняющий харнес',
      hint: 'OPS-артефакты попадают в отдельный блок «Задача» и не исполняются автоматически.',
    },
    {
      id: 'return',
      title: 'Возврат',
      hint: 'Review результата исполнителя и ограниченный Fix-loop.',
    },
    {
      id: 'memory',
      title: 'Память',
      hint: 'Working State в локальной эмуляции Library.',
    },
  ];

  const STAGE_FALLBACK = 'Свободный диалог';

  const ACTION_STAGE_LABELS = {
    bootstrap: 'Активация оркестратора',
    intent: 'Проверка намерения',
    stage0: 'Stage 0',
    frame: 'Рамка Stage X.0',
    step: 'Step-loop',
    gate: 'Gate: закрытие Step',
    decision: 'Decision gate',
    audit: 'Codex Audit',
    'task-tsa': 'OPS Task · TS-A',
    'task-tsb': 'Stage Brief + OPS Task · TS-B',
    review: 'Review результата',
    fix: 'Fix-loop',
    'save-state': 'Сохранение Working State',
    recover: 'Восстановление контекста',
  };

  const ACTIONS = [
    {
      id: 'bootstrap',
      group: 'start',
      title: 'Активировать оркестратор',
      desc: 'Отправить роль Command Center и текущее Working State в чат.',
    },
    {
      id: 'intent',
      group: 'start',
      title: 'Проверить намерение',
      desc: 'Цель, факты, допущения, риски и границы перед работой.',
    },
    {
      id: 'stage0',
      group: 'start',
      title: 'Stage 0',
      desc: 'Собрать замысел, определение проекта и верхнеуровневый Stage Plan.',
    },
    {
      id: 'frame',
      group: 'stage',
      title: 'Рамка Stage X.0',
      desc: 'Уточнить цель, границы и вопросы выбранного Stage.',
    },
    {
      id: 'step',
      group: 'stage',
      title: 'Step-loop',
      desc: 'Продолжить обсуждение одного текущего вопроса.',
    },
    {
      id: 'gate',
      group: 'stage',
      title: 'Закрыть Step · Gate',
      desc: 'Проверить условие закрытия и зафиксировать решение.',
    },
    {
      id: 'decision',
      group: 'stage',
      title: 'Decision gate',
      desc: 'Собрать решения Stage и выбрать следующий переход.',
    },
    {
      id: 'audit',
      group: 'handoff',
      title: 'Codex Audit',
      desc: 'Read-only задача аудита: артефакт для ручного переноса.',
    },
    {
      id: 'task-tsa',
      group: 'handoff',
      title: 'OPS Task · TS-A',
      desc: 'Standalone OPS Task и Fixed Launch Prompt.',
    },
    {
      id: 'task-tsb',
      group: 'handoff',
      title: 'Stage Brief + OPS Task · TS-B',
      desc: 'Подробный контракт и brief-backed задача.',
    },
    {
      id: 'review',
      group: 'return',
      title: 'Review результата',
      desc: 'Разобрать ответ исполнителя из вкладки «Задача».',
      requiresResult: true,
    },
    {
      id: 'fix',
      group: 'return',
      title: 'Fix-loop',
      desc: 'Ограниченная задача исправления в рамках прежнего контракта.',
    },
    {
      id: 'save-state',
      group: 'memory',
      title: 'Сохранить Working State',
      desc: 'Попросить Qwen вернуть обновления четырёх файлов состояния.',
    },
    {
      id: 'recover',
      group: 'memory',
      title: 'Восстановить контекст',
      desc: 'Отправить сохранённое состояние и сверить точку продолжения.',
      requiresState: true,
    },
  ];

  for (const action of ACTIONS) {
    action.stage = ACTION_STAGE_LABELS[action.id] || action.title;
  }

  function stageLookupKey(value) {
    return String(value == null ? '' : value)
      .toLowerCase()
      .replace(/[«»"'`]/g, '')
      .replace(/\s+/g, ' ')
      .trim();
  }

  const STAGE_LOOKUP = new Map();
  function registerStageAlias(alias, actionId) {
    const action = ACTIONS.find((item) => item.id === actionId);
    if (action && alias) STAGE_LOOKUP.set(stageLookupKey(alias), action.stage);
  }
  for (const action of ACTIONS) {
    registerStageAlias(action.stage, action.id);
    registerStageAlias(action.title, action.id);
  }
  registerStageAlias('Review результата исполнения', 'review');
  registerStageAlias('Активировать оркестратора', 'bootstrap');
  registerStageAlias('Проверка намерений', 'intent');
  registerStageAlias('Верификация намерения', 'intent');
  registerStageAlias('Рамка этапа', 'frame');
  registerStageAlias('GATE', 'gate');
  registerStageAlias('Закрытие Step', 'gate');
  registerStageAlias('Fix', 'fix');
  registerStageAlias('Review', 'review');
  registerStageAlias('Save Working State', 'save-state');
  registerStageAlias('Recover context', 'recover');

  function stageLabelForAction(actionId) {
    const action = ACTIONS.find((item) => item.id === actionId);
    return action ? action.stage : '';
  }

  const STAGE_KEYWORD_RULES = [
    ['bootstrap', /активац[а-яё]*\s+оркестратор|активировать\s+оркестратор/i],
    ['intent', /провер[а-яё]*\s+намерен|верификац[а-яё]*\s+намерен/i],
    ['stage0', /\bstage\s*0\b/i],
    ['decision', /\bdecision\s*gate\b/i],
    ['audit', /\bcodex\s+audit\b/i],
    ['task-tsb', /\bts[-\s]?b\b|\bstage\s+brief\b|\bbrief-backed\b/i],
    ['task-tsa', /\bts[-\s]?a\b|\bstandalone\s+ops\b|\bops\s+task\b.{0,40}\bstandalone\b/i],
    ['review', /\breview\b|ревью/i],
    ['fix', /\bfix[-\s]?loop\b/i],
    ['save-state', /сохран[а-яё]*\s+(?:working\s+state|состояни)|working\s+state.{0,30}сохран/i],
    ['recover', /восстанов[а-яё]*\s+контекст|recover\s+context/i],
    ['frame', /рамк[а-яё]*\s+(?:stage|этапа)|\bstage\s*x\.0\b/i],
    ['gate', /(?:закрыт[а-яё]*|закрой|закрыть).{0,30}\bgate\b|(?:закрыт[а-яё]*|закрой|закрыть)\s+(?:текущ[а-яё]*\s+)?step/i],
    ['step', /\bstep[-\s]?loop\b|текущ[а-яё]*\s+(?:вопрос|шаг)/i],
  ];

  function stageLabelForPrompt(text) {
    const source = normalizeNewlines(text);
    const header = source.match(/\[Command Center\s*[·•\-—]\s*([^\]\n]+)\]/i);
    if (header) {
      const found = STAGE_LOOKUP.get(stageLookupKey(header[1]));
      if (found) return found;
    }
    for (const [actionId, pattern] of STAGE_KEYWORD_RULES) {
      if (pattern.test(source)) {
        const stage = stageLabelForAction(actionId);
        if (stage) return stage;
      }
    }
    return '';
  }

  const NEXT_ACTION_BY_STAGE = {
    [STAGE_FALLBACK]: 'bootstrap',
    [ACTION_STAGE_LABELS.bootstrap]: 'intent',
    [ACTION_STAGE_LABELS.intent]: 'stage0',
    [ACTION_STAGE_LABELS.stage0]: 'frame',
    [ACTION_STAGE_LABELS.frame]: 'step',
    [ACTION_STAGE_LABELS.step]: 'gate',
    [ACTION_STAGE_LABELS.gate]: 'decision',
    [ACTION_STAGE_LABELS.decision]: 'task-tsa',
    [ACTION_STAGE_LABELS.audit]: 'review',
    [ACTION_STAGE_LABELS['task-tsa']]: 'review',
    [ACTION_STAGE_LABELS['task-tsb']]: 'review',
    [ACTION_STAGE_LABELS.review]: 'save-state',
    [ACTION_STAGE_LABELS.fix]: 'review',
    [ACTION_STAGE_LABELS['save-state']]: 'step',
    [ACTION_STAGE_LABELS.recover]: 'step',
  };

  function nextActionForStage(stage, text) {
    const label = String(stage == null ? '' : stage).trim();
    if (label === ACTION_STAGE_LABELS.review) {
      const reviewText = String(text == null ? '' : text);
      const clean = /findings\s+отсутств|замечан[а-яё]*\s+(?:отсутств|нет)|без\s+замечан|проблем\s+не\s+обнаружено|issues?\s*:\s*none|вердикт[^\n]{0,30}(?:принят|accept)/i.test(reviewText);
      const needsFix = /fix[-\s]?loop|требует(?:ся)?\s+(?:fix|исправ)|исправ(?:ить|ление)|замечани[яе]\s+(?:есть|найдены|обнаружены|выявлены)|есть\s+замечани|вердикт[^\n]{0,30}fix/i.test(reviewText);
      if (needsFix && !clean) return 'fix';
      return 'save-state';
    }
    return NEXT_ACTION_BY_STAGE[label] || '';
  }

  function normalizeNewlines(value) {
    return String(value == null ? '' : value).replace(/\r\n?/g, '\n');
  }

  function sameMarkdownContent(left, right) {
    return normalizeNewlines(left).trim() === normalizeNewlines(right).trim();
  }

  function truncate(value, maxLength) {
    const text = String(value == null ? '' : value);
    const limit = Math.max(0, Number(maxLength) || 0);
    if (!limit || text.length <= limit) return text;
    return `${text.slice(0, limit)}\n\n[…обрезано панелью: ${text.length - limit} симв.]`;
  }

  function slugify(value) {
    const map = {
      а: 'a', б: 'b', в: 'v', г: 'g', д: 'd', е: 'e', ё: 'e', ж: 'zh',
      з: 'z', и: 'i', й: 'y', к: 'k', л: 'l', м: 'm', н: 'n', о: 'o',
      п: 'p', р: 'r', с: 's', т: 't', у: 'u', ф: 'f', х: 'h', ц: 'ts',
      ч: 'ch', ш: 'sh', щ: 'sch', ъ: '', ы: 'y', ь: '', э: 'e', ю: 'yu',
      я: 'ya', і: 'i', ї: 'i', є: 'e', ґ: 'g',
    };
    let text = String(value == null ? '' : value)
      .toLowerCase()
      .replace(/[а-яёіїєґ]/g, (char) => map[char] || '');
    text = text.normalize('NFKD').replace(/[\u0300-\u036f]/g, '');
    text = text.replace(/[^a-z0-9]+/g, '-').replace(/-{2,}/g, '-').replace(/^-+|-+$/g, '');
    if (!text) text = 'task';
    return text.slice(0, 80).replace(/-+$/g, '') || 'task';
  }

  function normalizeRepoPath(input) {
    let value = normalizeNewlines(input).trim();
    value = value.replace(/\\/g, '/');
    value = value.replace(/^[`'"]+|[`'"]+$/g, '').trim();
    value = value.replace(/^\.\//, '');
    if (!value) return '';
    if (value.startsWith('/') || /^[A-Za-z]:/.test(value)) return '';
    if (/[\u0000-\u001f\u007f]/.test(value)) return '';
    const parts = [];
    for (const part of value.split('/')) {
      if (!part || part === '.') continue;
      if (part === '..') return '';
      parts.push(part);
    }
    if (!parts.length) return '';
    return parts.join('/');
  }

  function ensureMdPath(path) {
    if (!path) return '';
    if (/\.[A-Za-z0-9]+$/.test(path)) return path;
    return `${path}.md`;
  }

  function pathForBlock(kind, target) {
    const raw = String(target == null ? '' : target).trim();
    if (!raw) return '';
    let clean = raw.replace(/^["'`<]+|[>"'`]+$/g, '').trim();
    clean = clean.replace(/^path\s*[:=]\s*/i, '').trim();
    clean = clean.replace(/\\/g, '/');
    if (clean.startsWith('/') || /^[A-Za-z]:/.test(clean)) return '';
    if (clean.includes('/')) {
      return ensureMdPath(normalizeRepoPath(clean));
    }
    const name = ensureMdPath(normalizeRepoPath(clean));
    if (!name) return '';
    return `${TASK_ROOTS[kind]}/${name}`;
  }

  function ownerFromTarget(target) {
    let value = String(target == null ? '' : target).trim();
    value = value.replace(/^["'`<]+|[>"'`]+$/g, '').trim();
    value = value.replace(/^path\s*[:=]\s*/i, '').trim();
    value = value.replace(/\\/g, '/');
    const base = value.split('/').filter(Boolean).pop() || '';
    if (!base) return '';
    let name = base.toUpperCase();
    if (!name.endsWith('.MD')) name += '.MD';
    return OWNERS.find((owner) => owner.toUpperCase() === name) || '';
  }

  function ownerFromContent(content) {
    const heading = String(content || '').match(/^#+\s*(.+?)\s*$/m);
    if (!heading) return '';
    const title = heading[1].toLowerCase().replace(/[._]+/g, ' ').replace(/\s+/g, ' ').trim();
    if (/^operation memory\b/.test(title)) return 'OPERATION_MEMORY.md';
    if (/^stage plan\b/.test(title)) return 'STAGE_PLAN.md';
    if (/^project definition\b/.test(title)) return 'PROJECT_DEFINITION.md';
    if (/^architecture\b/.test(title)) return 'ARCHITECTURE.md';
    return '';
  }

  function ownerFromLabelLine(line) {
    let value = String(line == null ? '' : line).trim();
    if (!value) return '';
    value = value.replace(/^<!--\s*/, '').replace(/\s*-->$/, '');
    value = value.replace(/^>\s*/, '');
    value = value.replace(/^#{1,6}\s+/, '');
    value = value.replace(/^(?:[-*+]|\d+(?:\.\d+)*[.)])\s+/, '');
    value = value.replace(/^#{1,6}\s+/, '');
    value = value.replace(/\*\*|__/g, '');
    value = value.replace(/^\*+|\*+$/g, '').replace(/^_+|_+$/g, '');
    value = value.replace(/`/g, '');
    value = value.replace(/^["'«»]+|["'«»]+$/g, '').trim();
    value = value.replace(/\s+[—–-]\s+.*$/, '').trim();
    value = value.replace(/\s+\([^)]*\)\s*$/, '').trim();
    value = value.replace(/^(?:файл|file|файл\s+памяти|файл\s+состояния|обновл[её]ние\s+файла)\s*[:—–-]?\s*/i, '');
    value = value.replace(/[.:;]+$/g, '').trim();
    return ownerFromTarget(value);
  }

  function resolveArtifactPath(kind, target, content) {
    let path = pathForBlock(kind, target);
    if (path) return path;
    const text = normalizeNewlines(content);
    const heading = text.match(/^#+\s*(?:OPS\s+Task|Stage\s+Brief)\s*[:\-—]\s*(.+?)\s*$/im)
      || text.match(/^#+\s*(.+?)\s*$/m);
    if (heading && heading[1]) {
      const slug = slugify(heading[1]);
      return `${TASK_ROOTS[kind]}/${slug}.md`;
    }
    return '';
  }

  function parseFenceInfo(info) {
    const raw = String(info == null ? '' : info).trim();
    if (!raw) return null;
    const match = raw.match(/^cc[_-](task|brief|launch|state)\b(.*)$/i);
    if (!match) return null;
    let target = match[2] || '';
    target = target.replace(/^[\s:=–—-]+/, '');
    target = target.replace(/\bpath\s*[:=]\s*/i, '');
    target = target.replace(/^["'`<]+|[>"'`]+$/g, '').trim();
    return { kind: `cc-${match[1].toLowerCase()}`, target };
  }

  function parseMarkerLine(line) {
    let value = String(line == null ? '' : line).trim();
    if (!value) return null;
    value = value.replace(/^<!--\s*/, '').replace(/\s*-->$/, '');
    value = value.replace(/^>\s*/, '');
    value = value.replace(/^(?:[-*+]|\d+\.)\s+/, '');
    value = value.replace(/^#{1,6}\s+/, '');
    value = value.replace(/^\*\*|\*\*$/g, '').replace(/^__|__$/g, '');
    value = value.replace(/^\[|\]$/g, '').trim();
    const match = value.match(/^(CC[_-](?:TASK|BRIEF|LAUNCH|STATE))\b\s*(?:[:=–—-]\s*)?(.*)$/i);
    if (!match) return null;
    const kind = `cc-${match[1].replace(/^CC[_-]/i, '').toLowerCase()}`;
    let target = (match[2] || '').trim();
    target = target.replace(/^["'`<]+|[>"'`]+$/g, '').trim();
    target = target.replace(/^path\s*[:=]\s*/i, '').trim();
    return { kind, target };
  }

  function scanFencedBlocks(text) {
    const lines = normalizeNewlines(text).split('\n');
    const blocks = [];
    let index = 0;
    while (index < lines.length) {
      const opening = lines[index].match(/^[ \t]{0,3}(`{3,}|~{3,})(.*)$/);
      if (!opening) {
        index += 1;
        continue;
      }
      const fence = opening[1];
      const info = opening[2].trim();
      if (fence[0] === '`' && info.includes('`')) {
        index += 1;
        continue;
      }
      const openLine = index;
      const contentLines = [];
      let closeLine = -1;
      const closeRe = fence[0] === '`'
        ? new RegExp('^[ \\t]{0,3}`{' + fence.length + ',}[ \\t]*$')
        : new RegExp('^[ \\t]{0,3}~{' + fence.length + ',}[ \\t]*$');
      for (let cursor = index + 1; cursor < lines.length; cursor += 1) {
        if (closeRe.test(lines[cursor])) {
          closeLine = cursor;
          break;
        }
        contentLines.push(lines[cursor]);
      }
      if (closeLine === -1) {
        index += 1;
        continue;
      }
      blocks.push({
        info,
        content: contentLines.join('\n'),
        startLine: openLine,
        endLine: closeLine,
      });
      index = closeLine + 1;
    }
    return { lines, blocks };
  }

  function markerBeforeFence(lines, startLine) {
    for (let cursor = startLine - 1; cursor >= 0 && startLine - cursor <= 4; cursor -= 1) {
      const line = lines[cursor].trim();
      if (!line) continue;
      return parseMarkerLine(line);
    }
    return null;
  }

  function ownerLabelBeforeFence(lines, startLine) {
    for (let cursor = startLine - 1; cursor >= 0 && startLine - cursor <= 8; cursor -= 1) {
      const line = lines[cursor].trim();
      if (!line) continue;
      return ownerFromLabelLine(line);
    }
    return '';
  }

  function markerInsideContent(content) {
    const lines = normalizeNewlines(content).split('\n');
    for (let index = 0; index < Math.min(lines.length, 4); index += 1) {
      const line = lines[index].trim();
      if (!line) continue;
      const marker = parseMarkerLine(line);
      if (marker) {
        lines.splice(index, 1);
        return { marker, content: lines.join('\n').replace(/^\n+/, '') };
      }
      break;
    }
    return { marker: null, content };
  }

  function extractArtifacts(markdown) {
    const source = normalizeNewlines(markdown);
    const { lines, blocks } = scanFencedBlocks(source);
    const result = {
      task: null,
      brief: null,
      launch: null,
      states: {},
      blocks: [],
    };

    for (const block of blocks) {
      let descriptor = parseFenceInfo(block.info);
      if (!descriptor) descriptor = markerBeforeFence(lines, block.startLine);
      if (!descriptor) {
        // Qwen often renders memory files as ordinary Markdown fences preceded by
        // just the filename, e.g. `PROJECT_DEFINITION.md` followed by ```markdown.
        const owner = ownerLabelBeforeFence(lines, block.startLine);
        if (owner) descriptor = { kind: 'cc-state', target: owner };
      }
      let content = block.content;
      if (descriptor) {
        const inside = markerInsideContent(content);
        if (inside.marker) {
          if (!descriptor.target) descriptor.target = inside.marker.target;
          content = inside.content;
        }
      } else {
        const inside = markerInsideContent(content);
        if (!inside.marker) continue;
        descriptor = inside.marker;
        content = inside.content;
      }

      const kind = descriptor.kind;
      const target = descriptor.target || '';
      const entry = {
        kind,
        target,
        content: content.replace(/\n+$/g, ''),
        startLine: block.startLine,
        endLine: block.endLine,
      };
      result.blocks.push(entry);

      if (kind === 'cc-task') {
        const path = resolveArtifactPath('task', target, entry.content);
        result.task = { path, content: entry.content };
      } else if (kind === 'cc-brief') {
        const path = resolveArtifactPath('brief', target, entry.content);
        result.brief = { path, content: entry.content };
      } else if (kind === 'cc-launch') {
        result.launch = { content: entry.content };
      } else if (kind === 'cc-state') {
        let owner = ownerFromTarget(target);
        if (!owner) {
          const heading = entry.content.match(/^#+\s*([A-Za-z_]+\.md)\s*$/im);
          if (heading) owner = ownerFromTarget(heading[1]);
        }
        if (!owner) owner = ownerFromContent(entry.content);
        if (owner) {
          result.states[owner] = { content: entry.content };
        }
      }
    }

    return result;
  }

  function detectTaskShape(taskContent) {
    const match = String(taskContent || '').match(/^\s*Task\s+shape\s*:\s*([^\n]+)/im);
    if (!match) return '';
    const value = match[1].trim().toLowerCase();
    if (value.startsWith('brief')) return 'brief-backed';
    if (value.startsWith('standalone')) return 'standalone';
    return '';
  }

  function detectBriefReference(taskContent) {
    const match = String(taskContent || '').match(/^\s*Stage\s+Brief\s*:\s*([^\n]+)/im);
    if (!match) return '';
    return normalizeRepoPath(match[1].trim().replace(/^[`'"]+|[`'"]+$/g, ''));
  }

  function hasExtractedArtifacts(parsed) {
    return Boolean(parsed && (parsed.task || parsed.brief || parsed.launch || (parsed.states && Object.keys(parsed.states).length)));
  }

  function hasSavedState(state) {
    if (!state) return false;
    return OWNERS.some((owner) => {
      const entry = state[owner];
      return entry && Number(entry.generation) > 0;
    });
  }

  function fenceFor(content) {
    const text = String(content == null ? '' : content);
    const runs = text.match(/`{3,}/g) || [];
    const longest = runs.reduce((max, run) => Math.max(max, run.length), 0);
    return '`'.repeat(Math.max(3, longest + 1));
  }

  function stateBlocks(state, options) {
    const opts = options || {};
    if (!state) return '';
    const lines = [];
    for (const owner of OWNERS) {
      const entry = state[owner] || {};
      const generation = Number(entry.generation) || 0;
      const content = normalizeNewlines(entry.content == null ? '' : entry.content);
      if (!generation && !opts.includeUninitialized) continue;
      const fence = fenceFor(content);
      lines.push(`${fence}cc-state ${owner}`, content.replace(/\n+$/g, ''), fence, '');
    }
    return lines.join('\n').trim();
  }

  function buildStateContext(state) {
    const blocks = stateBlocks(state);
    if (!blocks) return '';
    return [
      '[Текущий Working State — локальная рабочая база панели]',
      'Это не цитата из репозитория; считай его текущим состоянием, переданным специалистом.',
      '',
      blocks,
    ].join('\n');
  }

  const ROLE_CONTRACT = [
    'Ты — управляющий веб-чат Command Center (оркестратор). Специалист ставит цель и принимает решения; ты ведёшь инженерную проработку, готовишь артефакты и проверяешь результат.',
    'Ты НЕ исполняешь изменения в репозитории и НЕ передаёшь задачу исполнителю сам. Результат твоей работы — артефакты и инструкции, которые специалист вручную переносит в отдельный исполняющий харнес (Codex или другой).',
    '',
    'Процесс (PRESENTATION.md / Command Center):',
    '1. Stage Plan: верификация намерения → Stage 0 (если нужен) → верхнеуровневый Stage Plan → Stage X.0 → Step → Step-loop → Gate → Decision gate → Task Shape Router → OPS Task → Review → Fix-loop → closure.',
    '2. В рабочем Stage удерживай один текущий вопрос (Step) и явное условие закрытия (Gate). Не смешивай обсуждение, аудит и implementation без решения специалиста.',
    '3. Stage Brief создаётся только для TS-B. OPS Task обязателен для задачи, передаваемой через OPS-flow. Authoring order: Decision → Task Shape → Stage Brief (TS-B) → OPS Task → placement → Fixed Launch Prompt. Loading order: Launch Prompt → AGENTS.md → OPS Task → route selection → route file → Stage Brief.',
    '4. OPS Task: Task shape; Use AGENTS.md.; Workflow activation; Task; Intent; Scope; Expected artifact; Constraints / out of scope; Validation / evidence; Stop / escalation; Final response. Для TS-B добавь Stage Brief: <path>.',
    '5. Fixed Launch Prompt — только активация: "Use AGENTS.md." / "Execute: <path>" / "Follow the repository sequential bootstrap flow." Не включай в него спецификацию.',
    '6. Не выдумывай факты о репозитории без evidence. Разделяй факты, предположения и риски. Если данных не хватает — задай вопросы и остановись.',
    '7. Аудит/Review исполнителя — это findings и evidence, а не approval. Architecture ownership и финальное решение остаются у специалиста.',
    '',
    'Working State (локальная эмуляция Library в панели):',
    '- Владельцы: OPERATION_MEMORY.md, STAGE_PLAN.md, PROJECT_DEFINITION.md, ARCHITECTURE.md.',
    '- Состояние, переданное в сообщении, — текущая рабочая база. Не перезаписывай её историей и обсуждением; держи только актуальное. Обновляй только изменившиеся файлы.',
    '- Если состояние не передано, не утверждай, что оно тебе известно.',
    '',
    'Формат артефактов для панели (обязательно, если создаёшь артефакт):',
    '```cc-task',
    '<!-- cc-task: docs/codex/tasks/<slug>.md -->',
    '<полное содержимое OPS Task>',
    '```',
    '```cc-brief',
    '<!-- cc-brief: docs/codex/stage_briefs/<slug>.md -->',
    '<полное содержимое Stage Brief; только TS-B>',
    '```',
    '```cc-launch',
    '<!-- cc-launch -->',
    'Use AGENTS.md.',
    '',
    'Execute:',
    '<exact path OPS Task>',
    '',
    'Follow the repository sequential bootstrap flow.',
    '```',
    '```cc-state',
    '<!-- cc-state: OPERATION_MEMORY.md -->',
    '<полное актуальное содержимое файла>',
    '```',
    'Первой строкой внутри каждого блока указывай маркер вида `<!-- cc-task: <path> -->` / `<!-- cc-brief: <path> -->` / `<!-- cc-state: <OWNER>.md -->` / `<!-- cc-launch -->`: панель использует его, чтобы определить вид блока и путь, даже если markdown-рендерер потеряет info-строку fence. Для state используй имя владельца (PROJECT_DEFINITION.md, ARCHITECTURE.md, STAGE_PLAN.md, OPERATION_MEMORY.md). Возвращай только изменяющиеся файлы. Если внутри содержимого есть тройные обратные кавычки, используй внешний fence длиннее. Панель сама перехватит блоки cc-task / cc-brief / cc-launch и покажет их в отдельном блоке «Задача» для ручного копирования — тебе не нужно выполнять задачу.',
    '',
    'Язык: русский, если специалист не попросил другой. Будь конкретным и сжатым.',
    'Источник процесса: https://github.com/Vkuvalin/command-center-public/blob/main/PRESENTATION.md',
  ].join('\n');

  const ROLE_REMINDER = 'Ты — оркестратор Command Center. Не исполняй задачу в репозитории и не передавай её автоматически: артефакт нужен специалисту для ручного переноса в исполняющий харнес.';

  const ARTIFACT_OUTPUT_RULES = [
    'Формат ответа для панели:',
    '- Верни OPS Task отдельным fenced-блоком. В info-строке укажи cc-task, а первой строкой внутри блока — маркер с точным путём:',
    '```cc-task',
    '<!-- cc-task: docs/codex/tasks/<slug>.md -->',
    '<полное содержимое OPS Task>',
    '```',
    '- Для TS-B верни Stage Brief отдельным блоком cc-brief с маркером `<!-- cc-brief: docs/codex/stage_briefs/<slug>.md -->`.',
    '- Fixed Launch Prompt верни отдельным блоком cc-launch ровно в формате:',
    '```cc-launch',
    '<!-- cc-launch -->',
    'Use AGENTS.md.',
    '',
    'Execute:',
    'docs/codex/tasks/<slug>.md',
    '',
    'Follow the repository sequential bootstrap flow.',
    '```',
    '- Если внутри содержимого есть тройные обратные кавычки, используй внешний fence длиннее.',
    '- Ничего не исполняй; не заменяй блоки только пересказом.',
  ].join('\n');

  const STATE_OUTPUT_RULES = [
    'Формат ответа для панели: верни только изменившиеся файлы отдельными блоками:',
    '```cc-state',
    '<!-- cc-state: PROJECT_DEFINITION.md -->',
    '<полное актуальное содержимое файла>',
    '```',
    'Допустимые имена: PROJECT_DEFINITION.md, ARCHITECTURE.md, STAGE_PLAN.md, OPERATION_MEMORY.md.',
    'Первой строкой внутри блока обязателен маркер с именем файла. Если внутри содержимого есть тройные обратные кавычки, используй внешний fence длиннее. Если изменений нет — так и скажи.',
  ].join('\n');

  function tailText(value, maxLength) {
    const text = normalizeNewlines(value).trim();
    if (!text) return '';
    return truncate(text, maxLength || 6000);
  }

  function appendAdditional(lines, additional) {
    const comment = normalizeNewlines(additional).trim();
    if (comment) {
      lines.push('', 'Комментарий / фокус специалиста:', comment);
    }
  }

  function appendLastUser(lines, lastUser) {
    const text = tailText(lastUser, 6000);
    if (text) {
      lines.push('', 'Последний ввод специалиста (для контекста):', text);
    }
  }

  function appendState(lines, state, fallbackText) {
    const context = buildStateContext(state);
    if (context) {
      lines.push('', context);
    } else if (fallbackText) {
      lines.push('', fallbackText);
    }
  }

  function buildBootstrapPrompt(ctx) {
    const context = ctx || {};
    const lines = [
      '[Command Center · Активация оркестратора]',
      'Подключаем этот чат как управляющий веб-чат Command Center. Работай по роли и формату ниже.',
      '',
      normalizeNewlines(context.rolePrompt || ROLE_CONTRACT),
      '',
      `Пространство проекта в панели: ${context.projectKey || 'default'}`,
      `Текущий чат: ${context.chatKey || '—'}`,
    ];
    appendState(lines, context.state, 'Текущий Working State в панели ещё не сохранён. Не выдумывай его содержимое.');
    appendAdditional(lines, context.additional);
    lines.push(
      '',
      'Подтверди активацию в 1–3 предложениях: как ты понял роль и какой следующий шаг процесса уместен. Не начинай implementation и не вызывай исполняющий харнес.',
      '',
      ROLE_REMINDER
    );
    return lines.join('\n');
  }

  function formatArtifactsBlock(artifacts) {
    const source = artifacts || {};
    const lines = [];
    const task = source.task;
    const brief = source.brief;
    if (task && task.content) {
      lines.push(`--- OPS Task${task.path ? `: ${task.path}` : ''} ---`, task.content, '--- END OPS Task ---', '');
    }
    if (brief && brief.content) {
      lines.push(`--- Stage Brief${brief.path ? `: ${brief.path}` : ''} ---`, brief.content, '--- END Stage Brief ---', '');
    }
    return lines.join('\n').trim();
  }

  function buildReviewPrompt(ctx) {
    const context = ctx || {};
    const lines = [
      '[Command Center · Review результата]',
      'Проведи Review результата внешнего исполняющего харнеса относительно OPS Task / Stage Brief и фактического evidence.',
      'Проверь соответствие Task/Brief, scope, архитектурным ограничениям и validation evidence. Для каждого замечания укажи severity, evidence и disposition (fix / accepted-risk / deferred / rejected). Дай вердикт: принять / Fix-loop / вернуть в Decision gate.',
      'Если результат — read-only audit/review, верни findings и evidence и не требуй implementation. Не исполняй изменения сам.',
    ];
    appendState(lines, context.state);
    const artifactText = formatArtifactsBlock(context.artifacts);
    lines.push('', 'Исходные артефакты панели:');
    if (artifactText) lines.push('', artifactText);
    else lines.push('(в панели нет сохранённых OPS Task / Stage Brief; используй контекст чата и не выдумывай отсутствующие границы)');
    const result = normalizeNewlines(context.result).trim();
    lines.push('', '--- Результат исполнителя ---');
    lines.push(result || '(результат не передан)');
    lines.push('--- END результата ---');
    appendAdditional(lines, context.additional);
    lines.push('', 'Если по итогам Review нужен ограниченный Fix, перечисли его точный scope и не меняй accepted contract. Не создавай новый cc-task внутри Review без отдельного запроса — для этого есть действие Fix-loop.', '', ROLE_REMINDER);
    return lines.join('\n');
  }

  function buildActionPrompt(actionId, ctx) {
    const context = ctx || {};
    const action = ACTIONS.find((item) => item.id === actionId);
    if (!action) throw new Error(`Unknown Command Center action: ${actionId}`);

    if (actionId === 'bootstrap') return buildBootstrapPrompt(context);
    if (actionId === 'review') return buildReviewPrompt(context);

    const lines = [`[Command Center · ${action.stage}]`];
    const comment = normalizeNewlines(context.additional).trim();

    switch (actionId) {
      case 'intent':
        lines.push(
          'Проведи верификацию намерения перед следующим шагом.',
          'Кратко сформулируй: (1) как понята цель; (2) факты и предположения; (3) неясности, риски и возможные границы scope; (4) затрагивает ли работа архитектуру; (5) нужны ли уточняющие вопросы. Если вопросов нет — прямо зафиксируй это и предложи следующий режим: Stage 0 или рамка Stage.',
          'Не принимай implementation-решения и не начинай implementation.'
        );
        appendLastUser(lines, context.lastUser);
        appendAdditional(lines, comment);
        break;

      case 'stage0':
        lines.push(
          'Проведи Stage 0: собери идею, цель, границы и риски; определи, что за верхнеуровневый Stage Plan нужен, и предложи его (название, цель, примерные вопросы, ожидаемый итог, риски/зависимости) без преждевременной фиксации полного списка Step.',
          'Если архитектурная составляющая применима, укажи начальную зрелость (N/A / Existing / Exploring).',
          'Если данных не хватает — задай вопросы вместо выдумывания.',
          'В конце предложи компактное содержимое для PROJECT_DEFINITION.md и STAGE_PLAN.md, но не выдавай его за accepted без подтверждения специалиста.'
        );
        appendState(lines, context.state);
        appendLastUser(lines, context.lastUser);
        appendAdditional(lines, comment);
        break;

      case 'frame':
        lines.push(
          'Открой текущий Stage как X.0: уточни цель, границы, ключевые вопросы и критерии выхода, пересмотри карту Step и укажи начальное состояние Architecture (N/A / Existing / Exploring / Proposed / Assessed / Approved).',
          'Если Stage ещё не выбран — предложи варианты из STAGE_PLAN.md. Если рамка неоднозначна — задай вопросы. Верни компактную рамку Stage и предложи первый Step.'
        );
        appendState(lines, context.state);
        appendAdditional(lines, comment);
        break;

      case 'step':
        lines.push(
          'Продолжи текущий Step-loop. Сфокусируйся на одном текущем вопросе: разбери варианты, ограничения, компромиссы и evidence; отдели факты от предположений; не расширяй scope без решения специалиста.',
          'Не закрывай Step, пока не выполнено условие Gate. Если условие выполнено — явно скажи это и предложи закрытие. Если текущий вопрос не определён — сформулируй его по последнему вводу специалиста.'
        );
        appendState(lines, context.state);
        appendLastUser(lines, context.lastUser);
        appendAdditional(lines, comment);
        break;

      case 'gate':
        lines.push(
          'Проверь, выполнено ли условие закрытия текущего Step.',
          'Если нет — перечисли, чего не хватает, и продолжи обсуждение. Если да — сформулируй принятое решение, основания, ограничения и последствия; обнови компактную навигационную плашку (Stage / Step / Phase / Architecture / Position) и предложи следующий Step или переход к Decision gate.',
          'Не принимай финальное решение за специалиста: явно отметь, что требует подтверждения.'
        );
        appendState(lines, context.state);
        appendAdditional(lines, comment);
        break;

      case 'decision':
        lines.push(
          'Собери принятые решения закрытых Step текущего Stage и проверь их совместимость. Предложи сборное решение Stage и дальнейший переход: принять (к OPS-подготовке), отправить на Codex Audit (read-only) или вернуть отдельный вопрос в Step-loop.',
          'Для каждого варианта укажи условия и риски. Если нужен Codex Audit — предложи точный audit focus. Не начинай implementation.'
        );
        appendState(lines, context.state);
        appendAdditional(lines, comment);
        break;

      case 'audit':
        lines.push(
          'Подготовь отдельную read-only задачу Codex Audit по текущему Decision gate / вопросу. Аудит не изменяет продукт и не даёт architecture/implementation approval.',
          'Выбери task shape по смыслу (TS-A standalone или TS-B с отдельным Stage Brief) и собери OPS Task по обязательным полям: Task shape; Use AGENTS.md.; Workflow activation; Task; Intent = audit; Scope; Expected artifact = audit findings; Constraints / out of scope; Validation / evidence; Stop / escalation; Final response.',
          'Верни артефакты в формате для панели. Не выполняй аудит сам.'
        );
        appendState(lines, context.state);
        appendLastUser(lines, context.lastUser);
        appendAdditional(lines, comment);
        lines.push('', ARTIFACT_OUTPUT_RULES);
        break;

      case 'task-tsa':
        lines.push(
          'Собери standalone OPS Task для передачи в исполняющий харнес по принятому решению текущего Stage. Если принятого контракта или ключевых полей не хватает — не выдумывай: перечисли, что нужно уточнить, и остановись.',
          'Требования: Task shape: standalone; Use AGENTS.md.; Workflow activation; все обязательные поля; явные Scope, Constraints / out of scope, Expected artifact, Validation / evidence, Stop / escalation, Final response; при необходимости Recommended route и Architecture context.',
          'Fixed Launch Prompt не должен содержать спецификацию задачи. Не исполняй задачу.'
        );
        appendState(lines, context.state);
        appendAdditional(lines, comment);
        lines.push('', ARTIFACT_OUTPUT_RULES);
        break;

      case 'task-tsb':
        lines.push(
          'Собери Stage Brief (полную approved task-specific specification) и brief-backed OPS Task по принятому решению. Если полного контракта не хватает — задай вопросы и остановись.',
          'Stage Brief: цель, scope и non-goals, architecture/ownership constraints, invariants, required behavior, acceptance expectations.',
          'OPS Task: Task shape: brief-backed; Stage Brief: <path>; обязательные поля; execution envelope без дублирования всего Brief.',
          'Не исполняй задачу.'
        );
        appendState(lines, context.state);
        appendAdditional(lines, comment);
        lines.push('', ARTIFACT_OUTPUT_RULES);
        break;

      case 'fix':
        lines.push(
          'Сформируй ограниченный Fix по принятому Review. Исправляется только implementation defect в рамках неизменного accepted contract; изменение architecture/ownership/scope — не Fix, а возврат в Decision gate.',
          'Основой служат текущие артефакты и замечания Review из контекста. Если артефактов или замечаний недостаточно — перечисли, что нужно уточнить, и остановись.',
          'Верни обновлённый/новый OPS Task и Fixed Launch Prompt. Stage Brief меняй только если он действительно меняется в рамках уже принятого контракта; иначе не возвращай его. Не исполняй исправление сам.'
        );
        appendState(lines, context.state);
        const fixArtifacts = formatArtifactsBlock(context.artifacts);
        lines.push('', 'Текущие артефакты панели:');
        lines.push(fixArtifacts || '(артефакты в панели отсутствуют)');
        const fixResult = normalizeNewlines(context.result).trim();
        if (fixResult) {
          lines.push('', '--- Последний результат/Review исполнителя ---', truncate(fixResult, 120000), '--- END ---');
        }
        appendAdditional(lines, comment);
        lines.push('', ARTIFACT_OUTPUT_RULES);
        break;

      case 'save-state':
        lines.push(
          'Обнови рабочее состояние Command Center по текущему прогрессу. Держи только актуальное состояние без истории, обсуждений и устаревших альтернатив.',
          'Правила ответственности: PROJECT_DEFINITION — что строим, для кого и какие границы; ARCHITECTURE — только принятые архитектурные решения и контракты; STAGE_PLAN — верхнеуровневый план и состояние этапов; OPERATION_MEMORY — текущий вопрос, рабочая точка, незакрытые факты и ограничения.',
          'Не выдумывай accepted факты. Если изменений нет — так и скажи. Не меняй файлы репозитория.'
        );
        appendState(lines, context.state, 'Текущее сохранённое Working State пусто. Все четыре файла ещё не инициализированы.');
        appendAdditional(lines, comment);
        lines.push('', STATE_OUTPUT_RULES);
        break;

      case 'recover':
        lines.push(
          'Восстанавливаем контекст Command Center в этом чате. Ниже — текущее Working State из локальной панели. Сверь его с текущим вводом специалиста и свежими фактами.',
          'Кратко подтверди: проект/пространство, текущие Stage/Step, принятые решения и ограничения, точку продолжения, открытые вопросы и риски. Затем предложи один следующий безопасный шаг.',
          'Если состояние неполное или противоречивое — не исправляй молча, укажи, что нужно сверить. Не начинай implementation и не вызывай исполняющий харнес.'
        );
        appendState(lines, context.state);
        appendLastUser(lines, context.lastUser);
        appendAdditional(lines, comment);
        break;

      default:
        throw new Error(`Unhandled Command Center action: ${actionId}`);
    }

    lines.push('', ROLE_REMINDER);
    return lines.join('\n');
  }

  function normalizeTaskFields(input) {
    const fields = input || {};
    const requestedShape = String(fields.taskShape || fields.shape || 'standalone').toLowerCase();
    const taskShape = requestedShape === 'brief-backed' || requestedShape === 'brief' ? 'brief-backed' : 'standalone';
    const slug = slugify(fields.slug || fields.title || fields.task || 'task');
    const path = normalizeRepoPath(fields.path) || `${TASK_ROOTS.task}/${slug}.md`;
    const briefPath = taskShape === 'brief-backed'
      ? (normalizeRepoPath(fields.briefPath) || `${TASK_ROOTS.brief}/${slug}.md`)
      : '';
    return {
      slug,
      title: String(fields.title == null ? '' : fields.title).trim() || slug,
      taskShape,
      path,
      briefPath,
      route: fields.route || fields.recommendedRoute || 'auto-route',
      task: normalizeNewlines(fields.task).trim(),
      intent: String(fields.intent || 'implementation').trim() || 'implementation',
      scope: normalizeNewlines(fields.scope).trim(),
      expectedArtifact: normalizeNewlines(fields.expectedArtifact).trim(),
      constraints: normalizeNewlines(fields.constraints).trim(),
      validation: normalizeNewlines(fields.validation).trim(),
      stop: normalizeNewlines(fields.stop).trim(),
      finalResponse: normalizeNewlines(fields.finalResponse).trim(),
      architectureContext: normalizeNewlines(fields.architectureContext).trim(),
    };
  }

  function blankFallback(value, fallback) {
    return value && value.trim() ? value.trim() : fallback;
  }

  function buildOpsTask(input) {
    const fields = normalizeTaskFields(input);
    const fallback = '(не задано — уточнить перед запуском)';
    const lines = [
      `# OPS Task: ${fields.title}`,
      '',
      `Task shape: ${fields.taskShape}`,
    ];
    if (fields.taskShape === 'brief-backed') {
      lines.push(`Stage Brief: ${fields.briefPath}`);
    }
    lines.push(
      '',
      'Use AGENTS.md.',
      '',
      'Workflow activation:',
      'Follow the repository sequential bootstrap flow.',
      'Treat this OPS Task as the initial task envelope read after AGENTS.md and before route selection.',
      'If route selection is triggered, resolve the exact route file through `.agents/skills/reasoning-patterns/SKILL.md`; do not guess route file names.',
      'For `brief-backed`, read the referenced Stage Brief after the selected route file and before project docs/code inspection.',
      'If this OPS Task conflicts with AGENTS.md, applicable workflow files, or the referenced Stage Brief, stop and report the conflict before continuing.',
      '',
      'Task:',
      blankFallback(fields.task, fallback),
      '',
      'Intent:',
      fields.intent,
      '',
      'Scope:',
      blankFallback(fields.scope, fallback),
      '',
      'Expected artifact:',
      blankFallback(fields.expectedArtifact, fallback),
      '',
      'Constraints / out of scope:',
      blankFallback(fields.constraints, fallback),
      '',
      'Validation / evidence:',
      blankFallback(fields.validation, fallback),
      '',
      'Stop / escalation:',
      blankFallback(fields.stop, fallback),
      '',
      'Final response:',
      blankFallback(fields.finalResponse, fallback)
    );
    if (fields.route) {
      lines.push('', 'Recommended route:', fields.route);
    }
    if (fields.architectureContext) {
      lines.push('', 'Architecture context:', fields.architectureContext);
    }
    return `${lines.join('\n')}\n`;
  }

  function buildLaunchPrompt(taskPath) {
    const path = normalizeRepoPath(taskPath) || String(taskPath || '').trim() || 'docs/codex/tasks/<task>.md';
    return [
      'Use AGENTS.md.',
      '',
      'Execute:',
      path,
      '',
      'Follow the repository sequential bootstrap flow.',
    ].join('\n');
  }

  function psSingleQuote(value) {
    return `'${String(value == null ? '' : value).replace(/'/g, "''")}'`;
  }

  function utf8ToBase64(value) {
    const text = String(value == null ? '' : value);
    if (typeof Buffer !== 'undefined' && typeof Buffer.from === 'function') {
      return Buffer.from(text, 'utf8').toString('base64');
    }
    const bytes = new TextEncoder().encode(text);
    const chunkSize = 0x8000;
    let binary = '';
    for (let index = 0; index < bytes.length; index += chunkSize) {
      binary += String.fromCharCode.apply(null, bytes.subarray(index, index + chunkSize));
    }
    return btoa(binary);
  }

  function collectArtifactFiles(artifacts) {
    const source = artifacts || {};
    const files = [];
    if (source.task && source.task.path && source.task.content) {
      const path = normalizeRepoPath(source.task.path);
      if (path) files.push({ path, content: normalizeNewlines(source.task.content) });
    }
    if (source.brief && source.brief.path && source.brief.content) {
      const path = normalizeRepoPath(source.brief.path);
      if (path) files.push({ path, content: normalizeNewlines(source.brief.content) });
    }
    return files;
  }

  function buildPlacementScript(artifacts) {
    const files = collectArtifactFiles(artifacts);
    if (!files.length) return '';
    const lines = [
      '# Command Center — placement PowerShell',
      '# Запускайте из корня репозитория. Файлы записываются из base64 (UTF-8, без BOM).',
      "$ErrorActionPreference = 'Stop'",
      '$root = (Get-Location).Path',
      '$prefix = $root.TrimEnd([System.IO.Path]::DirectorySeparatorChar, [System.IO.Path]::AltDirectorySeparatorChar) + [System.IO.Path]::DirectorySeparatorChar',
      '$files = [ordered]@{',
    ];
    for (const file of files) {
      lines.push(`  ${psSingleQuote(file.path)} = '${utf8ToBase64(file.content)}'`);
    }
    lines.push(
      '}',
      'foreach ($rel in $files.Keys) {',
      '  $full = [System.IO.Path]::GetFullPath((Join-Path $root $rel))',
      '  if (-not $full.StartsWith($prefix, [System.StringComparison]::OrdinalIgnoreCase)) { throw "Path escapes repository: $rel" }',
      '  $dir = [System.IO.Path]::GetDirectoryName($full)',
      '  if ($dir) { New-Item -ItemType Directory -Force -Path $dir | Out-Null }',
      '  [System.IO.File]::WriteAllBytes($full, [Convert]::FromBase64String($files[$rel]))',
      '  $hash = (Get-FileHash -LiteralPath $full -Algorithm SHA256).Hash.ToLowerInvariant()',
      '  Write-Host ("{0}  sha256={1}" -f $rel, $hash)',
      '}'
    );
    return `${lines.join('\n')}\n`;
  }

  function buildPortablePrompt(artifacts) {
    const source = artifacts || {};
    const task = source.task;
    const brief = source.brief;
    if (!task || !task.content) return '';
    const lines = [
      '# Command Center — самодостаточный промпт для исполняющего харнеса',
      '',
      'Если харнес умеет читать файлы репозитория, используйте Fixed Launch Prompt:',
      '',
      buildLaunchPrompt(task.path),
      '',
      'Если файлы ещё не размещены или харнес не умеет читать файлы, используйте спецификацию ниже как initial task envelope.',
      '',
      '--- OPS Task ---',
      task.path ? `Path: ${task.path}` : 'Path: (не указан)',
      '',
      task.content,
      '',
      '--- END OPS Task ---',
    ];
    if (brief && brief.content) {
      lines.push(
        '',
        '--- Stage Brief ---',
        brief.path ? `Path: ${brief.path}` : 'Path: (не указан)',
        '',
        brief.content,
        '',
        '--- END Stage Brief ---'
      );
    }
    return `${lines.join('\n')}\n`;
  }

  function detectStateUpdates(parsed) {
    const states = parsed && parsed.states ? parsed.states : {};
    return Object.keys(states).filter((owner) => OWNERS.includes(owner));
  }

  const Core = {
    VERSION,
    OWNERS,
    OWNER_LABELS,
    OWNER_TEMPLATES,
    TASK_ROOTS,
    TASK_SHAPES,
    ROUTES,
    INTENTS,
    ACTION_GROUPS,
    ACTIONS,
    STAGE_FALLBACK,
    ACTION_STAGE_LABELS,
    NEXT_ACTION_BY_STAGE,
    stageLabelForAction,
    stageLabelForPrompt,
    nextActionForStage,
    ROLE_CONTRACT,
    ROLE_REMINDER,
    ARTIFACT_OUTPUT_RULES,
    STATE_OUTPUT_RULES,
    normalizeNewlines,
    sameMarkdownContent,
    truncate,
    slugify,
    normalizeRepoPath,
    pathForBlock,
    ownerFromTarget,
    ownerFromContent,
    ownerFromLabelLine,
    parseFenceInfo,
    parseMarkerLine,
    scanFencedBlocks,
    extractArtifacts,
    detectTaskShape,
    detectBriefReference,
    hasExtractedArtifacts,
    hasSavedState,
    stateBlocks,
    buildStateContext,
    formatArtifactsBlock,
    buildBootstrapPrompt,
    buildReviewPrompt,
    buildActionPrompt,
    normalizeTaskFields,
    buildOpsTask,
    buildLaunchPrompt,
    collectArtifactFiles,
    buildPlacementScript,
    buildPortablePrompt,
    detectStateUpdates,
    utf8ToBase64,
    fenceFor,
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = Core;
  }
  if (global) {
    global.CCCommandCenterCore = Core;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this);
