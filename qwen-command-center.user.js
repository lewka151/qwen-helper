// ==UserScript==
// @name         Command Center — Qwen Orchestrator
// @namespace    command-center-qwen
// @version      1.3.0
// @description  Панель оркестратора Command Center для chat.qwen.ai: Stage Plan / OPS, перехват промптов и ответов, задачи в отдельном блоке для ручного переноса в исполняющий харнес.
// @match        https://chat.qwen.ai/*
// @run-at       document-idle
// @noframes
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_deleteValue
// @grant        GM_listValues
// @grant        GM_setClipboard
// @grant        GM_registerMenuCommand
// ==/UserScript==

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

/*
 * Command Center — Qwen Bridge (UI and Qwen DOM adapter).
 *
 * Runs inside Violentmonkey on https://chat.qwen.ai/*.
 * The core parser/builders are bundled above as globalThis.CCCommandCenterCore.
 */
(function () {
  'use strict';

  const Core = globalThis.CCCommandCenterCore;
  if (!Core) {
    console.warn('[Command Center][Qwen] Core is not loaded.');
    return;
  }
  if (window.top !== window.self) return;
  if (document.getElementById('ccq-host')) return;

  const HOST_ID = 'ccq-host';
  const STORAGE_PREFIX = 'ccq:v1:';
  const KEY_SETTINGS = `${STORAGE_PREFIX}settings`;
  const KEY_META = `${STORAGE_PREFIX}meta`;
  const KEY_PROJECT_PREFIX = `${STORAGE_PREFIX}project:`;
  const KEY_CHAT_PREFIX = `${STORAGE_PREFIX}chat:`;
  const MAX_SAVED_MESSAGES = 160;
  const MAX_STORED_MESSAGE_CHARS = 65000;
  const MAX_STORED_TOTAL_CHARS = 1500000;
  const MAX_HISTORY = 25;
  const TAB_IDS = ['panel', 'task', 'memory', 'feed', 'settings'];

  const TAB_DEFS = [
    { id: 'panel', label: 'Пульт' },
    { id: 'task', label: 'Задача' },
    { id: 'memory', label: 'Память' },
    { id: 'feed', label: 'Лента' },
    { id: 'settings', label: 'Настройки' },
  ];

  const DEFAULT_SETTINGS = {
    autoSend: true,
    autoParse: true,
    capture: true,
    autoOpen: true,
    rolePrompt: Core.ROLE_CONTRACT,
  };

  const STAGE_FALLBACK = Core.STAGE_FALLBACK || 'Свободный диалог';
  const ACTIVATION_STAGE = Core.stageLabelForAction('bootstrap') || 'Активация оркестратора';
  const PENDING_ACTIVATION_KEY = `${STORAGE_PREFIX}pending-activation-link`;
  const PENDING_ACTIVATION_TTL_MS = 2 * 60 * 1000;

  function defaultManualDraft() {
    return {
      slug: '',
      title: '',
      taskShape: 'standalone',
      route: 'auto-route',
      task: '',
      intent: 'implementation',
      scope: '',
      expectedArtifact: 'implementation changes in approved scope (diff / updated files)',
      constraints: 'Не расширять approved scope. Не менять architecture / ownership / public contracts вне задачи. Следовать AGENTS.md.',
      validation: 'Выполнить релевантные проверки. Вернуть команды, результаты и skipped validation с причиной.',
      stop: 'Остановиться и вернуть evidence, если требуется изменить accepted contract, architecture, ownership, scope или material risk.',
      finalResponse: 'Кратко: что изменено (файлы), validation evidence, риски и открытые вопросы.',
      briefPath: '',
      briefContent: '',
    };
  }

  /* ----------------------------------------------------------------------
   * GM storage (with localStorage fallback for local previews/tests)
   * -------------------------------------------------------------------- */

  function gmGetRaw(key) {
    try {
      if (typeof GM_getValue === 'function') {
        const value = GM_getValue(key, undefined);
        if (value === undefined || value === null) return null;
        return typeof value === 'string' ? value : JSON.stringify(value);
      }
    } catch (_) {}
    try {
      return window.localStorage.getItem(key);
    } catch (_) {
      return null;
    }
  }

  function gmSetRaw(key, value) {
    try {
      if (typeof GM_setValue === 'function') {
        GM_setValue(key, String(value));
        return true;
      }
    } catch (_) {}
    try {
      window.localStorage.setItem(key, String(value));
      return true;
    } catch (_) {
      return false;
    }
  }

  function gmDeleteRaw(key) {
    try {
      if (typeof GM_deleteValue === 'function') {
        GM_deleteValue(key);
        return;
      }
    } catch (_) {}
    try {
      window.localStorage.removeItem(key);
    } catch (_) {}
  }

  function gmListRawKeys() {
    try {
      if (typeof GM_listValues === 'function') {
        const keys = GM_listValues();
        if (Array.isArray(keys)) return keys.filter((key) => typeof key === 'string');
      }
    } catch (_) {}
    const keys = [];
    try {
      for (let index = 0; index < window.localStorage.length; index += 1) {
        const key = window.localStorage.key(index);
        if (key && key.startsWith(STORAGE_PREFIX)) keys.push(key);
      }
    } catch (_) {}
    return keys;
  }

  function readJson(key, fallback) {
    try {
      const raw = gmGetRaw(key);
      if (!raw) return fallback;
      const value = JSON.parse(raw);
      return value == null ? fallback : value;
    } catch (_) {
      return fallback;
    }
  }

  function writeJson(key, value) {
    try {
      return gmSetRaw(key, JSON.stringify(value));
    } catch (error) {
      console.warn('[Command Center][Qwen] Failed to save data.', error);
      return false;
    }
  }

  function loadSettings() {
    const stored = readJson(KEY_SETTINGS, {});
    const settings = { ...DEFAULT_SETTINGS };
    if (stored && typeof stored === 'object') {
      settings.autoSend = stored.autoSend !== false;
      settings.autoParse = stored.autoParse !== false;
      settings.capture = stored.capture !== false;
      settings.autoOpen = stored.autoOpen !== false;
      if (typeof stored.rolePrompt === 'string' && stored.rolePrompt.trim()) {
        settings.rolePrompt = stored.rolePrompt;
      }
    }
    return settings;
  }

  function saveSettings() {
    writeJson(KEY_SETTINGS, app.settings);
  }

  function loadMeta() {
    const stored = readJson(KEY_META, {});
    const meta = { chatProjects: {} };
    if (stored && typeof stored === 'object' && stored.chatProjects && typeof stored.chatProjects === 'object') {
      for (const [chatId, projectKey] of Object.entries(stored.chatProjects)) {
        if (typeof chatId === 'string' && typeof projectKey === 'string' && projectKey.trim()) {
          meta.chatProjects[chatId] = projectKey.trim();
        }
      }
    }
    return meta;
  }

  function saveMeta() {
    writeJson(KEY_META, app.meta);
  }

  function projectStorageKey(projectKey) {
    return KEY_PROJECT_PREFIX + encodeURIComponent(projectKey || 'default');
  }

  function chatStorageKey(chatKey) {
    return KEY_CHAT_PREFIX + encodeURIComponent(chatKey || 'default');
  }

  function normalizeProjectMapValue(value) {
    let result = String(value == null ? '' : value).trim();
    if (!result) return '';
    if (/^[0-9a-f-]{8,}$/i.test(result)) result = `project:${result}`;
    return result;
  }

  function readSessionJson(key) {
    try {
      const raw = window.sessionStorage.getItem(key);
      if (!raw) return null;
      const value = JSON.parse(raw);
      return value && typeof value === 'object' ? value : null;
    } catch (_) {
      return null;
    }
  }

  function writeSessionJson(key, value) {
    try {
      window.sessionStorage.setItem(key, JSON.stringify(value));
    } catch (_) {}
  }

  function clearSessionKey(key) {
    try {
      window.sessionStorage.removeItem(key);
    } catch (_) {}
  }

  /* ----------------------------------------------------------------------
   * Working-state and chat-log data
   * -------------------------------------------------------------------- */

  function createOwnerState() {
    return { content: '', generation: 0, updatedAt: 0, history: [] };
  }

  function createProjectState() {
    const owners = {};
    for (const owner of Core.OWNERS) owners[owner] = createOwnerState();
    return {
      owners,
      pendingStates: {},
      artifacts: { task: null, brief: null, launch: null, updatedAt: 0 },
      manualResult: '',
      updatedAt: 0,
    };
  }

  function normalizeHistory(raw) {
    if (!Array.isArray(raw)) return [];
    return raw
      .filter((item) => item && typeof item === 'object' && typeof item.content === 'string')
      .map((item) => ({
        generation: Number(item.generation) || 0,
        content: item.content,
        updatedAt: Number(item.updatedAt) || 0,
      }))
      .slice(0, MAX_HISTORY);
  }

  function normalizeArtifact(raw) {
    if (!raw || typeof raw !== 'object') return null;
    if (typeof raw.content !== 'string' || !raw.content.trim()) return null;
    return {
      path: typeof raw.path === 'string' ? raw.path : '',
      content: raw.content,
      updatedAt: Number(raw.updatedAt) || 0,
      origin: typeof raw.origin === 'string' ? raw.origin : 'assistant',
    };
  }

  function normalizeProject(raw) {
    const result = createProjectState();
    if (!raw || typeof raw !== 'object') return result;

    if (raw.owners && typeof raw.owners === 'object') {
      for (const owner of Core.OWNERS) {
        const source = raw.owners[owner];
        if (!source || typeof source !== 'object') continue;
        result.owners[owner] = {
          content: typeof source.content === 'string' ? source.content : '',
          generation: Number(source.generation) || 0,
          updatedAt: Number(source.updatedAt) || 0,
          history: normalizeHistory(source.history),
        };
      }
    }

    if (raw.pendingStates && typeof raw.pendingStates === 'object') {
      for (const owner of Core.OWNERS) {
        const pending = raw.pendingStates[owner];
        if (pending && typeof pending === 'object' && typeof pending.content === 'string') {
          result.pendingStates[owner] = {
            content: pending.content,
            updatedAt: Number(pending.updatedAt) || 0,
            source: typeof pending.source === 'string' ? pending.source : 'assistant',
          };
        }
      }
    }

    if (raw.artifacts && typeof raw.artifacts === 'object') {
      result.artifacts = {
        task: normalizeArtifact(raw.artifacts.task),
        brief: normalizeArtifact(raw.artifacts.brief),
        launch: normalizeArtifact(raw.artifacts.launch),
        updatedAt: Number(raw.artifacts.updatedAt) || 0,
      };
    }

    result.manualResult = typeof raw.manualResult === 'string' ? raw.manualResult : '';
    result.updatedAt = Number(raw.updatedAt) || 0;
    return result;
  }

  function loadProject(projectKey) {
    return normalizeProject(readJson(projectStorageKey(projectKey), null));
  }

  function saveProjectNow() {
    if (!app.project) return;
    app.project.updatedAt = Date.now();
    writeJson(projectStorageKey(app.scope.projectKey), app.project);
  }

  function scheduleProjectSave() {
    if (app.projectSaveTimer) clearTimeout(app.projectSaveTimer);
    app.projectSaveTimer = setTimeout(() => {
      app.projectSaveTimer = null;
      saveProjectNow();
    }, 350);
  }

  function createChatLog() {
    return { messages: [], currentStage: '', updatedAt: 0 };
  }

  function backfillChatStages(messages, initialStage) {
    let current = typeof initialStage === 'string' ? initialStage : '';
    for (const message of messages) {
      if (message.role === 'user') {
        const detected = Core.stageLabelForPrompt(message.text);
        if (detected) current = detected;
        if (!message.stage) message.stage = detected || current || STAGE_FALLBACK;
        current = message.stage || current;
      } else if (!message.stage) {
        message.stage = current || STAGE_FALLBACK;
      }
    }
    return current || initialStage || '';
  }

  function normalizeChatLog(raw) {
    const result = createChatLog();
    if (!raw || typeof raw !== 'object' || !Array.isArray(raw.messages)) return result;
    const now = Date.now();
    const messages = [];
    for (const item of raw.messages) {
      if (!item || typeof item !== 'object' || typeof item.text !== 'string') continue;
      if (item.role !== 'user' && item.role !== 'assistant') continue;
      if (item.pending && now - (Number(item.ts) || 0) > 2 * 60 * 1000) continue;
      messages.push({
        id: typeof item.id === 'string' && item.id ? item.id : `restored:${Math.random().toString(36).slice(2)}`,
        role: item.role,
        text: item.text,
        ts: Number(item.ts) || now,
        done: item.done !== false,
        pending: item.pending === true,
        source: typeof item.source === 'string' ? item.source : 'dom',
        stage: typeof item.stage === 'string' ? item.stage : '',
      });
    }
    result.messages = messages.slice(-MAX_SAVED_MESSAGES);
    result.currentStage = backfillChatStages(
      result.messages,
      typeof raw.currentStage === 'string' ? raw.currentStage : ''
    );
    result.updatedAt = Number(raw.updatedAt) || 0;
    return result;
  }

  function loadChatLog(chatKey) {
    return normalizeChatLog(readJson(chatStorageKey(chatKey), null));
  }

  function serializeChatLog() {
    if (!app.chatLog) return { messages: [], currentStage: '', updatedAt: 0 };
    const messages = app.chatLog.messages.map((message) => ({
      id: message.id,
      role: message.role,
      text: Core.truncate(message.text, MAX_STORED_MESSAGE_CHARS),
      ts: message.ts,
      done: message.done !== false,
      pending: message.pending === true,
      source: message.source || 'dom',
      stage: message.stage || '',
    }));
    while (messages.length > MAX_SAVED_MESSAGES) messages.shift();
    let totalChars = messages.reduce((total, message) => total + message.text.length, 0);
    while (messages.length > 1 && totalChars > MAX_STORED_TOTAL_CHARS) {
      const removed = messages.shift();
      totalChars -= removed.text.length;
    }
    return {
      messages,
      currentStage: app.currentStage || app.chatLog.currentStage || '',
      updatedAt: Date.now(),
    };
  }

  function saveChatNow() {
    if (!app.chatLog || !app.scope) return;
    writeJson(chatStorageKey(app.scope.chatKey), serializeChatLog());
  }

  function scheduleChatSave() {
    if (app.chatSaveTimer) return;
    app.chatSaveTimer = setTimeout(() => {
      app.chatSaveTimer = null;
      saveChatNow();
    }, 500);
  }

  function flushAllSaves() {
    if (app.chatSaveTimer) {
      clearTimeout(app.chatSaveTimer);
      app.chatSaveTimer = null;
    }
    if (app.projectSaveTimer) {
      clearTimeout(app.projectSaveTimer);
      app.projectSaveTimer = null;
    }
    saveChatNow();
    saveProjectNow();
  }

  /* ----------------------------------------------------------------------
   * Scope resolution
   * -------------------------------------------------------------------- */

  function safeDecode(value) {
    try {
      return decodeURIComponent(value);
    } catch (_) {
      return value;
    }
  }

  function parseRoute() {
    const path = location.pathname || '';
    const projectMatch = path.match(/\/(?:p|project)\/([^/?#]+)/i);
    const chatMatch = path.match(/\/(?:c|chat)\/([^/?#]+)/i);
    return {
      projectId: projectMatch ? safeDecode(projectMatch[1]) : '',
      chatId: chatMatch ? safeDecode(chatMatch[1]) : '',
    };
  }

  function getDomChatId() {
    try {
      const selectors = [
        '.qwen-chat-message [data-chat-id]',
        '.chat-user-message-container[data-chat-id]',
        '.chat-response-message [data-chat-id]',
        '.response-message-footer [data-chat-id]',
        '[data-chat-id]',
      ];
      for (const selector of selectors) {
        const nodes = document.querySelectorAll(selector);
        for (const node of nodes) {
          const id = node.getAttribute('data-chat-id');
          if (id) return id;
        }
      }
    } catch (_) {}
    return '';
  }

  function resolveScope() {
    const route = parseRoute();
    const domChatId = getDomChatId();
    const chatId = route.chatId || domChatId || '';
    const mapped = chatId ? app.meta.chatProjects[chatId] : '';
    let projectKey = 'default';
    let source = 'default';
    if (route.projectId) {
      projectKey = `project:${route.projectId}`;
      source = 'project-url';
    } else if (mapped) {
      projectKey = mapped;
      source = 'chat-map';
    } else if (chatId) {
      projectKey = `chat:${chatId}`;
      source = 'chat';
    }
    const chatKey = chatId ? `chat:${chatId}` : (route.projectId ? `project:${route.projectId}` : 'default');
    return {
      projectKey,
      chatKey,
      projectId: route.projectId,
      chatId,
      domChatId,
      source,
    };
  }

  function scopeChanged(previous, next) {
    return !previous || !next || previous.projectKey !== next.projectKey || previous.chatKey !== next.chatKey;
  }

  function shortId(value, length) {
    const text = String(value || '');
    const max = length || 8;
    if (text.length <= max + 1) return text;
    return `${text.slice(0, max)}…`;
  }

  function setCurrentStage(stage) {
    const value = String(stage == null ? '' : stage).trim();
    if (!value) return;
    if (app.currentStage !== value) {
      app.currentStage = value;
      updateHeadIndicators();
    }
    if (app.chatLog && app.chatLog.currentStage !== value) {
      app.chatLog.currentStage = value;
      scheduleChatSave();
    }
  }

  function headerStageFromText(text) {
    const header = String(text == null ? '' : text).match(/\[Command Center\s*[·•\-—]\s*([^\]\n]+)\]/i);
    if (!header) return '';
    return header[1].replace(/\s+/g, ' ').trim().toLowerCase();
  }

  function isActivationPrompt(text) {
    return headerStageFromText(text) === ACTIVATION_STAGE.toLowerCase();
  }

  function readPendingActivationLink() {
    return readSessionJson(PENDING_ACTIVATION_KEY) || app.pendingActivationLinkMemory || null;
  }

  function writePendingActivationLink(link) {
    app.pendingActivationLinkMemory = link;
    writeSessionJson(PENDING_ACTIVATION_KEY, link);
  }

  function clearPendingActivationLink() {
    app.pendingActivationLinkMemory = null;
    clearSessionKey(PENDING_ACTIVATION_KEY);
  }

  function domHasActivationPrompt(chatId) {
    try {
      const nodes = document.querySelectorAll('.qwen-chat-message-user .user-message-content, .chat-user-message-container .user-message-content');
      for (const node of nodes) {
        const holder = node.closest('[data-chat-id]');
        const nodeChatId = holder ? holder.getAttribute('data-chat-id') || '' : '';
        if (chatId && nodeChatId && nodeChatId !== chatId) continue;
        const text = node.textContent || '';
        if (isActivationPrompt(text)) return true;
        // Renderers may alter bracket formatting, so accept the explicit phrase as well.
        if (/Command Center/i.test(text) && /Активация оркестратора/i.test(text)) return true;
      }
    } catch (_) {}
    return false;
  }

  function beginActivationScope() {
    clearPendingActivationLink();
    const route = parseRoute();
    const token = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

    if (route.projectId) {
      const projectKey = `project:${route.projectId}`;
      if (route.chatId) {
        if (app.meta.chatProjects[route.chatId] !== projectKey) {
          app.meta.chatProjects[route.chatId] = projectKey;
          saveMeta();
        }
        return { token: null, mapped: true, kind: 'project', chatId: route.chatId, projectKey };
      }
      writePendingActivationLink({
        kind: 'project',
        projectKey,
        projectId: route.projectId,
        sourceChatId: '',
        createdAt: Date.now(),
        token,
      });
      return { token, kind: 'project', projectKey };
    }

    if (route.chatId) {
      if (!app.meta.chatProjects[route.chatId]) {
        app.meta.chatProjects[route.chatId] = `chat:${route.chatId}`;
        saveMeta();
      }
      return { token: null, mapped: true, kind: 'chat', chatId: route.chatId, projectKey: app.meta.chatProjects[route.chatId] };
    }

    writePendingActivationLink({
      kind: 'chat',
      sourceChatId: '',
      createdAt: Date.now(),
      token,
    });
    return { token, kind: 'chat' };
  }

  function rollbackActivationHandle(handle) {
    if (!handle || !handle.token) return;
    const pending = readPendingActivationLink();
    if (pending && pending.token === handle.token) clearPendingActivationLink();
  }

  function consumePendingActivationLink() {
    const pending = readPendingActivationLink();
    if (!pending) return null;
    if (!pending.createdAt || Date.now() - pending.createdAt > PENDING_ACTIVATION_TTL_MS) {
      clearPendingActivationLink();
      return null;
    }

    const route = parseRoute();
    const chatId = route.chatId;

    if (pending.kind === 'project') {
      if (route.projectId && route.projectId !== pending.projectId) {
        clearPendingActivationLink();
        return null;
      }
      if (!chatId || chatId === pending.sourceChatId) return null;
      // Require the activation prompt to be present in the new chat. This prevents
      // binding an unrelated chat if the user navigated manually before Qwen created it.
      if (!domHasActivationPrompt(chatId)) return null;
      const existing = app.meta.chatProjects[chatId];
      if (existing && existing !== pending.projectKey) {
        clearPendingActivationLink();
        return null;
      }
      if (!existing) {
        app.meta.chatProjects[chatId] = pending.projectKey;
        saveMeta();
        clearPendingActivationLink();
        return { kind: 'project', chatId, projectKey: pending.projectKey, assigned: true };
      }
      clearPendingActivationLink();
      return null;
    }

    if (pending.kind === 'chat') {
      if (route.projectId) {
        clearPendingActivationLink();
        return null;
      }
      if (!chatId) return null;
      const existing = app.meta.chatProjects[chatId];
      if (existing) {
        clearPendingActivationLink();
        return null;
      }
      const projectKey = `chat:${chatId}`;
      app.meta.chatProjects[chatId] = projectKey;
      saveMeta();
      clearPendingActivationLink();
      return { kind: 'chat', chatId, projectKey, assigned: true };
    }

    clearPendingActivationLink();
    return null;
  }

  function notifyActivationBinding(binding) {
    if (!binding || !binding.assigned) return;
    if (binding.kind === 'project') {
      showToast(`Чат ${shortId(binding.chatId, 8)} привязан к проекту ${shortId(binding.projectKey, 24)}.`, {
        actionLabel: 'Настройки',
        onAction: () => openTab('settings'),
        duration: 5200,
      });
    } else {
      showToast(`Новый чат открыт как пространство ${shortId(binding.projectKey, 26)}.`, {
        actionLabel: 'Настройки',
        onAction: () => openTab('settings'),
        duration: 5200,
      });
    }
  }

  function prepareOutboundHooks(text) {
    const detected = Core.stageLabelForPrompt(text);
    if (detected) setCurrentStage(detected);
    let activation = null;
    if (isActivationPrompt(text)) activation = beginActivationScope();
    return { activation };
  }

  function rollbackOutboundHooks(hooks) {
    if (hooks && hooks.activation) rollbackActivationHandle(hooks.activation);
  }

  /* ----------------------------------------------------------------------
   * Generic DOM/UI helpers
   * -------------------------------------------------------------------- */

  function delay(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  function h(tag, attrs, ...children) {
    const node = document.createElement(tag);
    if (attrs && typeof attrs === 'object') {
      for (const [key, value] of Object.entries(attrs)) {
        if (value == null || value === false) continue;
        if (key === 'class') node.className = value;
        else if (key === 'text') node.textContent = value;
        else if (key === 'dataset') Object.assign(node.dataset, value);
        else if (key === 'style' && typeof value === 'object') Object.assign(node.style, value);
        else if (key.startsWith('on') && typeof value === 'function') {
          node.addEventListener(key.slice(2).toLowerCase(), value);
        } else if (key in node && key !== 'list' && key !== 'form') {
          try {
            node[key] = value;
          } catch (_) {
            node.setAttribute(key, value === true ? '' : String(value));
          }
        } else {
          node.setAttribute(key, value === true ? '' : String(value));
        }
      }
    }
    const append = (child) => {
      if (child == null || child === false) return;
      if (Array.isArray(child)) {
        for (const item of child) append(item);
        return;
      }
      if (child instanceof Node) node.appendChild(child);
      else node.appendChild(document.createTextNode(String(child)));
    };
    for (const child of children) append(child);
    return node;
  }

  function isVisibleElement(element) {
    if (!element || !element.isConnected) return false;
    try {
      const style = window.getComputedStyle(element);
      if (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0') return false;
      const rect = element.getBoundingClientRect();
      return rect.width > 0 && rect.height > 0;
    } catch (_) {
      return false;
    }
  }

  function formatTime(ts) {
    try {
      return new Date(ts).toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' });
    } catch (_) {
      return '';
    }
  }

  function formatDateTime(ts) {
    if (!ts) return '—';
    try {
      return new Date(ts).toLocaleString('ru-RU', {
        day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit',
      });
    } catch (_) {
      return '—';
    }
  }

  function formatGeneration(generation) {
    const number = Number(generation) || 0;
    if (!number) return 'не сохранено';
    return `g${String(number).padStart(6, '0')}`;
  }

  function normalizeForMatch(text) {
    return String(text == null ? '' : text).replace(/\s+/g, ' ').trim();
  }

  function textsLookSame(left, right) {
    const a = normalizeForMatch(left);
    const b = normalizeForMatch(right);
    if (!a || !b) return false;
    if (a === b) return true;
    if (a.length > 240 && b.length > 240) {
      return a.slice(0, 160) === b.slice(0, 160) && a.slice(-160) === b.slice(-160);
    }
    return false;
  }

  function isTextEntry(element) {
    if (!element) return false;
    const tag = element.tagName;
    if (tag === 'TEXTAREA' || tag === 'INPUT' || tag === 'SELECT') return true;
    return element.isContentEditable === true;
  }

  async function copyText(text) {
    const value = String(text == null ? '' : text);
    if (!value) return false;
    try {
      if (typeof GM_setClipboard === 'function') {
        GM_setClipboard(value, 'text');
        return true;
      }
    } catch (_) {}
    try {
      if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
        await navigator.clipboard.writeText(value);
        return true;
      }
    } catch (_) {}
    try {
      const helper = document.createElement('textarea');
      helper.value = value;
      helper.style.cssText = 'position:fixed;left:-9999px;top:0;opacity:0;';
      document.body.appendChild(helper);
      helper.focus();
      helper.select();
      const ok = document.execCommand('copy');
      helper.remove();
      return ok;
    } catch (_) {
      return false;
    }
  }

  function safeFileName(path, fallback) {
    const base = String(path || '').split(/[\\/]/).filter(Boolean).pop() || fallback || 'file.txt';
    return base.replace(/[\\/:*?"<>|]+/g, '_');
  }

  function downloadText(filename, text, mime) {
    try {
      const blob = new Blob([String(text == null ? '' : text)], { type: mime || 'text/markdown;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = safeFileName(filename, 'command-center.md');
      link.style.display = 'none';
      document.body.appendChild(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 4000);
      return true;
    } catch (error) {
      console.warn('[Command Center][Qwen] Download failed.', error);
      return false;
    }
  }

  function showToast(message, options) {
    if (!app.toastEl) return;
    const opts = options || {};
    if (app.toastTimer) clearTimeout(app.toastTimer);
    app.toastEl.replaceChildren();
    app.toastEl.appendChild(h('span', { class: 'ccq-toast-text' }, String(message || '')));

    const actions = [];
    if (Array.isArray(opts.actions)) {
      for (const action of opts.actions) {
        if (action && action.label && typeof action.onAction === 'function') actions.push(action);
      }
    }
    if (opts.actionLabel && typeof opts.onAction === 'function') {
      actions.unshift({ label: opts.actionLabel, onAction: opts.onAction });
    }
    for (const action of actions) {
      app.toastEl.appendChild(h('button', {
        type: 'button',
        class: 'ccq-btn ccq-btn-sm ccq-btn-gold',
        onClick: () => {
          hideToast();
          action.onAction();
        },
      }, action.label));
    }
    app.toastEl.hidden = false;
    app.toastTimer = setTimeout(hideToast, opts.duration || 3600);
  }

  function hideToast() {
    if (app.toastTimer) {
      clearTimeout(app.toastTimer);
      app.toastTimer = null;
    }
    if (app.toastEl) app.toastEl.hidden = true;
  }

  /* ----------------------------------------------------------------------
   * Qwen composer adapter
   * -------------------------------------------------------------------- */

  function composerRoot(composer) {
    if (!composer) return document;
    return composer.closest('.message-input-container')
      || composer.closest('form')
      || composer.parentElement
      || document;
  }

  function findComposer() {
    const selectors = [
      '.message-input-container textarea.message-input-textarea',
      '.message-input-container-area textarea.message-input-textarea',
      'textarea.message-input-textarea',
      '.message-input-container textarea',
      '.message-input-editor textarea',
      '.message-input-container-area textarea',
    ];
    for (const selector of selectors) {
      const nodes = document.querySelectorAll(selector);
      for (const node of nodes) {
        if (isVisibleElement(node)) return node;
      }
    }

    const editableSelectors = [
      '.message-input-editor [contenteditable="true"]',
      '.message-input-container [contenteditable="true"]',
      '.message-input-container [role="textbox"][contenteditable="true"]',
    ];
    for (const selector of editableSelectors) {
      const nodes = document.querySelectorAll(selector);
      for (const node of nodes) {
        if (isVisibleElement(node)) return node;
      }
    }

    const fallback = Array.from(document.querySelectorAll('textarea')).filter((node) => {
      if (!isVisibleElement(node)) return false;
      if (node.closest('header, aside, nav, [role="search"]')) return false;
      const hint = `${node.getAttribute('placeholder') || ''} ${node.getAttribute('aria-label') || ''}`.toLowerCase();
      return /qwen|ask|спрос|сообщ|message|вопрос/i.test(hint);
    });
    return fallback[0] || null;
  }

  function readComposerText(composer) {
    if (!composer) return '';
    if (composer.tagName === 'TEXTAREA' || composer.tagName === 'INPUT') return composer.value || '';
    return composer.innerText || composer.textContent || '';
  }

  function dispatchInputEvent(element, text) {
    try {
      element.dispatchEvent(new InputEvent('input', {
        bubbles: true,
        cancelable: false,
        composed: true,
        inputType: 'insertText',
        data: text,
      }));
    } catch (_) {
      element.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
    }
    try {
      element.dispatchEvent(new Event('change', { bubbles: true, composed: true }));
    } catch (_) {}
  }

  function writeComposerText(composer, text) {
    if (!composer) return false;
    const value = String(text == null ? '' : text).replace(/\r\n?/g, '\n');
    if (composer.tagName === 'TEXTAREA' || composer.tagName === 'INPUT') {
      try {
        composer.focus({ preventScroll: true });
      } catch (_) {
        try { composer.focus(); } catch (_) {}
      }
      const proto = composer.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
      const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
      try {
        if (setter) setter.call(composer, value);
        else composer.value = value;
      } catch (_) {
        composer.value = value;
      }
      dispatchInputEvent(composer, value);
      try {
        composer.setSelectionRange?.(value.length, value.length);
      } catch (_) {}
      return true;
    }

    // contenteditable fallback (for possible Qwen editor migrations)
    try {
      composer.focus();
      const selection = window.getSelection();
      const range = document.createRange();
      range.selectNodeContents(composer);
      selection.removeAllRanges();
      selection.addRange(range);
      let inserted = false;
      try {
        inserted = document.execCommand('insertText', false, value);
      } catch (_) {
        inserted = false;
      }
      if (!inserted) {
        const fragment = document.createDocumentFragment();
        value.split('\n').forEach((line) => {
          const paragraph = document.createElement('p');
          if (line) paragraph.appendChild(document.createTextNode(line));
          else paragraph.appendChild(document.createElement('br'));
          fragment.appendChild(paragraph);
        });
        composer.replaceChildren(fragment);
      }
      dispatchInputEvent(composer, value);
      return true;
    } catch (error) {
      console.warn('[Command Center][Qwen] Could not write to the composer.', error);
      return false;
    }
  }

  function labelOf(element) {
    return [
      element.getAttribute('aria-label'),
      element.getAttribute('title'),
      element.getAttribute('data-testid'),
      element.getAttribute('data-session-switch-target'),
      element.className,
      element.id,
      element.textContent,
    ].filter(Boolean).join(' ').toLowerCase();
  }

  function isExcludedComposerButton(element) {
    const label = labelOf(element);
    if (/stop|останов|voice|mic|голос|микрофон|record|upload|attach|скреп|mode|режим|dropdown|menu|语音|麦克风|录音|停止/.test(label)) return true;
    if (element.closest('.record-btn-container, .mode-select, .qwen-thinking-selector, .omb')) return true;
    return false;
  }

  function findSendButton(composer) {
    if (!composer) return null;
    const root = composerRoot(composer);
    const explicitSelectors = [
      '.message-input-right-button-send button',
      '.message-input-right-button-send [role="button"]',
      'button.send-button',
      'button[data-session-switch-target="send-query"]',
      '[data-session-switch-target="send-query"]',
    ];
    for (const selector of explicitSelectors) {
      const nodes = root.querySelectorAll(selector);
      for (const node of nodes) {
        if (!isVisibleElement(node)) continue;
        if (node.disabled || node.getAttribute('aria-disabled') === 'true') continue;
        if (isExcludedComposerButton(node)) continue;
        return node;
      }
    }

    const labelled = root.querySelectorAll('button[aria-label], [role="button"][aria-label], button[title], [role="button"][title]');
    for (const node of labelled) {
      if (!isVisibleElement(node)) continue;
      if (node.disabled || node.getAttribute('aria-disabled') === 'true') continue;
      if (isExcludedComposerButton(node)) continue;
      const label = labelOf(node);
      if (/(send|отправ|发送|submit)/i.test(label)) return node;
    }

    const submit = root.querySelector('button[type="submit"], input[type="submit"]');
    if (submit && isVisibleElement(submit) && !submit.disabled && !isExcludedComposerButton(submit)) return submit;
    return null;
  }

  async function waitForSendButton(composer, timeoutMs) {
    const deadline = Date.now() + (timeoutMs || 1800);
    while (Date.now() < deadline) {
      const button = findSendButton(composer);
      if (button) return button;
      await delay(90);
    }
    return null;
  }

  function pressEnter(composer) {
    if (!composer) return false;
    try {
      composer.focus();
      const event = new KeyboardEvent('keydown', {
        key: 'Enter',
        code: 'Enter',
        keyCode: 13,
        which: 13,
        bubbles: true,
        cancelable: true,
        composed: true,
      });
      composer.dispatchEvent(event);
      return true;
    } catch (error) {
      console.warn('[Command Center][Qwen] Could not press Enter.', error);
      return false;
    }
  }

  function hasStopButton() {
    try {
      const nodes = document.querySelectorAll('button, [role="button"]');
      for (const node of nodes) {
        if (!isVisibleElement(node)) continue;
        const label = labelOf(node);
        if (/(stop|останов|停止)/i.test(label)) {
          if (node.closest('.message-input-container') || node.closest('[class*="response"]') || node.closest('[class*="chat"]')) return true;
        }
      }
    } catch (_) {}
    return false;
  }

  function isQwenBusy() {
    if (app.live && app.live.size > 0) {
      for (const live of app.live.values()) {
        if (!live.footer) return true;
      }
    }
    return hasStopButton();
  }

  async function waitForSendConfirmation(composer, pendingRecord, timeoutMs) {
    const deadline = Date.now() + (timeoutMs || 3000);
    while (Date.now() < deadline) {
      if (pendingRecord && pendingRecord.pending === false) return 'dom';
      const current = composer.isConnected ? composer : findComposer();
      if (!current) return 'composer';
      if (!readComposerText(current).trim()) return 'composer';
      await delay(100);
    }
    return '';
  }

  function recordPendingOutbound(prompt, source, label) {
    if (!app.chatLog) return null;
    const detected = Core.stageLabelForPrompt(prompt);
    if (detected) setCurrentStage(detected);
    const stage = detected || app.currentStage || STAGE_FALLBACK;
    if (!app.currentStage) setCurrentStage(stage);
    const now = Date.now();
    const record = {
      id: `pending:${now}:${Math.random().toString(36).slice(2, 7)}`,
      role: 'user',
      text: prompt,
      ts: now,
      done: true,
      pending: true,
      source: source || 'panel',
      label: label || '',
      stage,
    };
    app.chatLog.messages.push(record);
    scheduleChatSave();
    refreshFeedIfNeeded();
    return record;
  }

  function removePendingRecord(record) {
    if (!record || !app.chatLog) return;
    const index = app.chatLog.messages.indexOf(record);
    if (index >= 0) app.chatLog.messages.splice(index, 1);
    scheduleChatSave();
    refreshFeedIfNeeded();
  }

  function expirePendingRecordLater(record) {
    if (!record) return;
    setTimeout(() => {
      if (!record || !record.pending) return;
      if (app.chatLog && app.chatLog.messages.includes(record)) {
        record.pending = false;
        scheduleChatSave();
        refreshFeedIfNeeded();
      }
    }, 25000);
  }

  function queueManualOutbound(composer) {
    if (!app.settings.capture || !app.chatLog) return;
    const text = readComposerText(composer).trim();
    if (!text) return;
    const recent = app.chatLog.messages.find((message) => message.role === 'user'
      && message.pending
      && textsLookSame(message.text, text)
      && Date.now() - message.ts < 5000);
    if (recent) return;

    const hooks = prepareOutboundHooks(text);
    const record = recordPendingOutbound(text, 'manual', '');
    if (!record) {
      rollbackOutboundHooks(hooks);
      return;
    }

    // If Enter inserted a newline (or the composer rejected the send), do not leave
    // a phantom "sending" message in the local log.
    setTimeout(() => {
      if (!record.pending) return;
      const current = findComposer();
      if (current && readComposerText(current).trim()) {
        rollbackOutboundHooks(hooks);
        removePendingRecord(record);
      }
    }, 900);
    expirePendingRecordLater(record);
  }

  async function sendPromptToChat(prompt, options) {
    const precheck = String(prompt == null ? '' : prompt).trim();
    if (!precheck) {
      showToast('Пустой промпт не отправлен.');
      return false;
    }
    if (app.sending) {
      showToast('Предыдущий промпт ещё отправляется — дождитесь подтверждения.');
      return false;
    }
    if (Date.now() - (app.lastSendAt || 0) < 500) {
      showToast('Промпт только что отправлен — дождитесь начала ответа Qwen.');
      return false;
    }
    app.sending = true;
    app.lastSendAt = Date.now();
    try {
      return await sendPromptToChatUnlocked(prompt, options);
    } finally {
      app.sending = false;
    }
  }

  async function sendPromptToChatUnlocked(prompt, options) {
    const optionsValue = options || {};
    const text = String(prompt == null ? '' : prompt).replace(/\r\n?/g, '\n').trim();
    if (!text) {
      showToast('Пустой промпт не отправлен.');
      return false;
    }
    if (isQwenBusy()) {
      showToast('Qwen ещё отвечает — дождитесь завершения или остановите генерацию.');
      return false;
    }
    const composer = findComposer();
    if (!composer) {
      showToast('Поле ввода Qwen не найдено. Откройте чат и повторите.');
      return false;
    }
    const existing = readComposerText(composer);
    if (existing.trim() && existing.trim() !== text) {
      showToast('В поле ввода Qwen уже есть черновик. Очистите его или отправьте вручную.');
      return false;
    }

    if (!writeComposerText(composer, text)) {
      showToast('Не удалось записать промпт в поле ввода Qwen.');
      return false;
    }

    let verified = false;
    for (let attempt = 0; attempt < 10; attempt += 1) {
      const current = composer.isConnected ? composer : findComposer();
      if (current && readComposerText(current).replace(/\r\n?/g, '\n').trim() === text.replace(/\r\n?/g, '\n').trim()) {
        verified = true;
        break;
      }
      await delay(50);
    }
    if (!verified) {
      // Do not blind-send text we could not verify in the controlled composer.
      showToast('Промпт записан в поле ввода, но его содержимое не удалось подтвердить. Проверьте поле вручную.');
      return false;
    }

    const hooks = prepareOutboundHooks(text);
    const pendingRecord = recordPendingOutbound(text, optionsValue.source || 'panel', optionsValue.label || '');
    if (!pendingRecord) {
      rollbackOutboundHooks(hooks);
      showToast('Не удалось зарегистрировать исходящий промпт.');
      return false;
    }
    await delay(90);
    let button = await waitForSendButton(composer, 1800);
    let method = '';
    if (button) {
      button.click();
      method = 'button';
    } else {
      pressEnter(composer);
      method = 'enter';
    }

    let confirmed = await waitForSendConfirmation(composer, pendingRecord, 3800);
    if (!confirmed) {
      if (method === 'button') {
        // A click on a wrong/disabled-looking button may not send. Try Enter once.
        pressEnter(composer);
        confirmed = await waitForSendConfirmation(composer, pendingRecord, 2200);
        if (confirmed) method = 'button+enter';
      } else {
        const sendButton = await waitForSendButton(composer, 700);
        if (sendButton) {
          sendButton.click();
          confirmed = await waitForSendConfirmation(composer, pendingRecord, 3800);
          if (confirmed) method = 'enter+button';
        }
      }
    }

    if (!confirmed) {
      rollbackOutboundHooks(hooks);
      removePendingRecord(pendingRecord);
      showToast('Не удалось подтвердить отправку промпта. Текст остался в поле ввода Qwen.');
      return false;
    }

    expirePendingRecordLater(pendingRecord);
    app.lastSendMethod = method;
    scheduleChatSave();
    return true;
  }

  /* ----------------------------------------------------------------------
   * Message text extraction and capture
   * -------------------------------------------------------------------- */

  const SKIP_TAGS = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE', 'BUTTON', 'SVG', 'CANVAS']);
  const SKIP_CLASS_PATTERNS = [
    'qwen-chat-tool-status-card',
    'qwen-chat-thinking-tool-status-card',
    'qwen-chat-tool-status-card-wraper',
    'qwen-markdown-code-header-wrapper',
    'qwen-markdown-code-header',
  ];
  const BLOCK_TAGS = new Set([
    'P', 'DIV', 'SECTION', 'ARTICLE', 'HEADER', 'FOOTER', 'MAIN', 'ASIDE', 'UL', 'OL', 'TABLE',
    'THEAD', 'TBODY', 'TFOOT', 'BLOCKQUOTE', 'HR', 'DD', 'DT', 'DL', 'FIGURE', 'FIGCAPTION',
  ]);

  function shouldSkipElement(element) {
    if (SKIP_TAGS.has(element.tagName)) return true;
    const className = typeof element.className === 'string' ? element.className : '';
    if (!className) return false;
    return SKIP_CLASS_PATTERNS.some((pattern) => className.includes(pattern));
  }

  function codeLanguage(pre, code) {
    try {
      if (code && typeof code.className === 'string') {
        const match = code.className.match(/(?:^|\s)language-([A-Za-z0-9_+-]+)/);
        if (match) return match[1];
      }
      const dataLang = (code && code.getAttribute('data-lang')) || pre.getAttribute('data-lang');
      if (dataLang) return dataLang.trim().split(/\s+/)[0];
      const header = pre.querySelector('.qwen-markdown-code-header');
      if (header) {
        for (const child of Array.from(header.children)) {
          if (child.querySelector('button, svg')) continue;
          const text = (child.textContent || '').trim();
          if (text) return text.split(/\s+/)[0];
        }
      }
    } catch (_) {}
    return '';
  }

  function domToMarkdown(root) {
    if (!root) return '';
    if (root.nodeType === Node.TEXT_NODE) return root.nodeValue || '';
    if (root.nodeType !== Node.ELEMENT_NODE && root.nodeType !== Node.DOCUMENT_FRAGMENT_NODE) return '';
    if (root.nodeType === Node.ELEMENT_NODE) {
      if (shouldSkipElement(root)) return '';
      const tag = root.tagName;

      if (tag === 'PRE') {
        const monacoLines = root.querySelectorAll('.view-lines .view-line');
        const code = root.querySelector('code');
        let content = '';
        if (monacoLines.length) {
          // Qwen may render fenced code with Monaco; each .view-line is one logical line.
          content = Array.from(monacoLines)
            .map((line) => (line.textContent || '').replace(/\u00a0/g, ' '))
            .join('\n');
        } else if (code) {
          content = code.textContent || '';
        } else {
          const clone = root.cloneNode(true);
          clone.querySelectorAll('.qwen-markdown-code-header-wrapper, .qwen-markdown-code-header, .qwen-markdown-code-header-actions, button, svg').forEach((node) => node.remove());
          content = clone.textContent || '';
        }
        content = content.replace(/\r\n?/g, '\n').replace(/\n+$/g, '');
        const language = codeLanguage(root, code);
        const fence = Core.fenceFor(content);
        return `\n${fence}${language}\n${content}\n${fence}\n`;
      }
      if (tag === 'CODE') {
        if (root.closest('pre')) return root.textContent || '';
        const inline = (root.textContent || '').replace(/\n+/g, ' ');
        return inline ? `\`${inline}\`` : '';
      }
      if (tag === 'BR') return '\n';
      if (tag === 'A') {
        const text = childrenToMarkdown(root).trim();
        const href = root.getAttribute('href') || '';
        if (text && href && /^https?:\/\//i.test(href) && text !== href) return `[${text}](${href})`;
        return text || href || '';
      }
      if (tag === 'IMG') {
        const alt = root.getAttribute('alt') || '';
        return alt ? `[${alt}]` : '';
      }
      if (tag === 'LI') {
        const inner = childrenToMarkdown(root).trim();
        if (!inner) return '';
        return `\n- ${inner.replace(/\n/g, '\n  ')}\n`;
      }
      if (/^H[1-6]$/.test(tag)) {
        const level = Number(tag.slice(1));
        const text = childrenToMarkdown(root).trim();
        return text ? `\n${'#'.repeat(level)} ${text}\n\n` : '';
      }
      if (tag === 'TR') {
        const cells = Array.from(root.children).map((cell) => childrenToMarkdown(cell).trim().replace(/\s+/g, ' '));
        return `\n| ${cells.join(' | ')} |\n`;
      }
      if (tag === 'BLOCKQUOTE') {
        const inner = childrenToMarkdown(root).trim();
        return inner ? `\n> ${inner.replace(/\n/g, '\n> ')}\n\n` : '';
      }
      if (tag === 'HR') return '\n---\n\n';

      const inner = childrenToMarkdown(root);
      if (BLOCK_TAGS.has(tag) || tag === 'LI') {
        const trimmed = inner.replace(/^\n+|\n+$/g, '');
        return trimmed ? `\n${trimmed}\n\n` : '';
      }
      return inner;
    }

    return childrenToMarkdown(root);
  }

  function childrenToMarkdown(element) {
    let output = '';
    for (const child of Array.from(element.childNodes || [])) {
      if (child.nodeType === Node.TEXT_NODE) output += child.nodeValue || '';
      else if (child.nodeType === Node.ELEMENT_NODE) {
        if (child.getAttribute('aria-hidden') === 'true') continue;
        output += domToMarkdown(child);
      }
    }
    return output;
  }

  function cleanExtractedText(text) {
    // Do not collapse whitespace: code blocks inside captured tasks must survive verbatim.
    return String(text == null ? '' : text).replace(/\u200b/g, '').trim();
  }

  function extractUserText(messageElement) {
    const content = messageElement.querySelector('.user-message-content')
      || messageElement.querySelector('.chat-user-message-container')
      || messageElement;
    return cleanExtractedText(domToMarkdown(content));
  }

  function extractAssistantText(messageElement) {
    const blocks = Array.from(messageElement.querySelectorAll('.response-message-content'));
    let root = null;
    for (let index = blocks.length - 1; index >= 0; index -= 1) {
      if ((blocks[index].textContent || '').trim()) {
        root = blocks[index];
        break;
      }
    }
    if (!root) {
      const markdowns = messageElement.querySelectorAll('.custom-qwen-markdown, .qwen-markdown');
      if (markdowns.length) root = markdowns[markdowns.length - 1];
    }
    if (!root) root = messageElement;
    return cleanExtractedText(domToMarkdown(root));
  }

  function assistantIsComplete(messageElement) {
    return Boolean(messageElement.querySelector('.response-message-footer') || messageElement.querySelector('.copy-response-button'));
  }

  function messageChatId(element) {
    try {
      const holder = element.querySelector('[data-chat-id]') || element.closest('[data-chat-id]');
      return holder ? holder.getAttribute('data-chat-id') || '' : '';
    } catch (_) {
      return '';
    }
  }

  function collectMessageElements() {
    const wrappers = Array.from(document.querySelectorAll('.qwen-chat-message'));
    const fallback = Array.from(document.querySelectorAll('.chat-user-message-container, .chat-response-message'))
      .filter((element) => !element.closest('.qwen-chat-message'));
    const nodes = [...wrappers, ...fallback].filter(isVisibleElement);
    nodes.sort((left, right) => {
      if (left === right) return 0;
      const position = left.compareDocumentPosition(right);
      if (position & Node.DOCUMENT_POSITION_FOLLOWING) return -1;
      if (position & Node.DOCUMENT_POSITION_PRECEDING) return 1;
      return 0;
    });
    return nodes;
  }

  function messageRoleOf(element) {
    if (element.classList.contains('qwen-chat-message-user')) return 'user';
    if (element.classList.contains('qwen-chat-message-assistant')) return 'assistant';
    if (element.matches('.chat-user-message-container')) return 'user';
    if (element.matches('.chat-response-message')) return 'assistant';
    if (element.querySelector('.chat-user-message-container')) return 'user';
    if (element.querySelector('.chat-response-message')) return 'assistant';
    return '';
  }

  function stableElementId(element, role) {
    if (app.elementIds.has(element)) return app.elementIds.get(element);
    let id = '';
    try {
      if (role === 'user') {
        const holder = element.querySelector('[data-msg-id]') || element.closest('[data-msg-id]');
        const msgId = holder ? holder.getAttribute('data-msg-id') : '';
        if (msgId) id = `u:${msgId}`;
      } else {
        const holder = element.querySelector('.chat-response-message[id]') || element.closest('.chat-response-message[id]');
        let msgId = '';
        if (holder && holder.id && holder.id.startsWith('chat-response-message-')) {
          msgId = holder.id.slice('chat-response-message-'.length);
        }
        if (!msgId) {
          const dataHolder = element.querySelector('[data-msg-id]') || element.closest('[data-msg-id]');
          msgId = dataHolder ? dataHolder.getAttribute('data-msg-id') || '' : '';
        }
        if (msgId) id = `a:${msgId}`;
      }
    } catch (_) {}
    if (!id) {
      app.autoId += 1;
      id = `${role}:auto-${Date.now()}-${app.autoId}`;
    }
    app.elementIds.set(element, id);
    return id;
  }

  function findRecordById(id) {
    if (!app.chatLog) return null;
    return app.chatLog.messages.find((message) => message.id === id) || null;
  }

  function addOrUpdateUserRecord(id, text) {
    if (!app.chatLog) return null;
    const detected = Core.stageLabelForPrompt(text);
    const existing = findRecordById(id);
    if (existing) {
      existing.text = text;
      existing.pending = false;
      existing.done = true;
      if (!existing.stage) existing.stage = detected || app.currentStage || STAGE_FALLBACK;
      return existing;
    }
    const now = Date.now();
    let pending = app.chatLog.messages.find((message) => message.role === 'user'
      && message.pending
      && textsLookSame(message.text, text)
      && now - message.ts < 120000);
    if (!pending) {
      // Qwen may normalize markdown in the rendered user message. The send is
      // synchronous, so a single recent pending prompt is the same message.
      const recentPending = app.chatLog.messages.filter((message) => message.role === 'user'
        && message.pending
        && now - message.ts < 20000);
      if (recentPending.length === 1) pending = recentPending[0];
    }
    if (detected) setCurrentStage(detected);
    if (pending) {
      pending.id = id;
      pending.text = text;
      pending.pending = false;
      pending.done = true;
      if (!pending.stage) pending.stage = detected || app.currentStage || STAGE_FALLBACK;
      return pending;
    }
    const stage = detected || app.currentStage || STAGE_FALLBACK;
    if (!app.currentStage) setCurrentStage(stage);
    const record = {
      id,
      role: 'user',
      text,
      ts: Date.now(),
      done: true,
      pending: false,
      source: 'dom',
      stage,
    };
    app.chatLog.messages.push(record);
    return record;
  }

  function getLastUserPrompt() {
    if (!app.chatLog) return '';
    const messages = app.chatLog.messages;
    for (let index = messages.length - 1; index >= 0; index -= 1) {
      const message = messages[index];
      if (message.role === 'user' && !message.pending && message.text.trim()) return message.text;
    }
    return '';
  }

  function refreshFeedIfNeeded() {
    if (app.activeTab === 'feed' && app.bodyEl) renderActiveTab({ preserveScroll: true });
    updateHeadIndicators();
  }

  function ensureAssistantStageBadge(messageElement, stage) {
    if (!messageElement) return;
    const container = messageElement.querySelector('.message-hoc-container');
    if (!container) return;
    const label = stage || STAGE_FALLBACK;
    let badge = container.querySelector('[data-ccq-stage-badge]');
    if (!badge) {
      badge = document.createElement('div');
      badge.className = 'ccq-stage-badge';
      badge.setAttribute('data-ccq-stage-badge', '');
      badge.title = 'Стадия Command Center';
      badge.style.cssText = 'display:inline-flex;align-items:center;width:fit-content;max-width:100%;margin:0 0 6px 0;padding:2px 9px;border:1px solid rgba(117,178,240,.45);border-radius:999px;background:rgba(15,23,34,.92);color:#dcecff;font:500 11px/1.45 "Segoe UI",system-ui,Arial,sans-serif;white-space:normal;text-align:left;pointer-events:none;user-select:none;';
      container.insertBefore(badge, container.firstChild);
    }
    const text = `Стадия: ${label}`;
    if (badge.textContent !== text) badge.textContent = text;
    badge.setAttribute('data-ccq-stage', label);
  }

  function nextActionForRecord(record) {
    if (!record) return '';
    return Core.nextActionForStage(record.stage || STAGE_FALLBACK, record.text || '');
  }

  function ensureAssistantNextButton(messageElement, record, isLatest) {
    if (!messageElement) return;
    const container = messageElement.querySelector('.message-hoc-container');
    if (!container) return;
    const existing = container.querySelector('[data-ccq-next-button]');
    const nextId = isLatest && record && record.done ? nextActionForRecord(record) : '';
    if (!nextId) {
      if (existing) existing.remove();
      return;
    }

    let button = existing;
    if (!button) {
      button = document.createElement('button');
      button.type = 'button';
      button.className = 'ccq-next-stage-btn';
      button.setAttribute('data-ccq-next-button', '');
      button.textContent = 'Далее';
      button.style.cssText = 'display:inline-flex;align-items:center;justify-content:center;gap:6px;margin:0 0 6px 8px;padding:4px 11px;border:1px solid rgba(117,178,240,.55);border-radius:999px;background:rgba(35,77,119,.94);color:#f4f9ff;font:600 11px/1.4 "Segoe UI",system-ui,Arial,sans-serif;cursor:pointer;white-space:nowrap;vertical-align:top;';
      button.addEventListener('click', (event) => {
        event.preventDefault();
        event.stopPropagation();
        handleNextFromChat(record).catch((error) => {
          console.warn('[Command Center][Qwen] Next action failed.', error);
          showToast('Не удалось выполнить действие «Далее».');
        });
      });
      const badge = container.querySelector('[data-ccq-stage-badge]');
      if (badge && badge.parentNode === container) container.insertBefore(button, badge.nextSibling);
      else container.insertBefore(button, container.firstChild);
    }
    const nextStage = Core.stageLabelForAction(nextId) || nextId;
    button.title = `Следующее действие: ${nextStage}`;
    button.setAttribute('aria-label', `Далее — ${nextStage}`);
    button.setAttribute('data-ccq-next-action', nextId);
    button.setAttribute('data-ccq-next-stage', nextStage);
  }

  function ensureAssistantControls(messageElement, record, isLatest) {
    if (!messageElement || !record) return;
    ensureAssistantStageBadge(messageElement, record.stage || STAGE_FALLBACK);
    ensureAssistantNextButton(messageElement, record, isLatest);
  }

  async function handleNextFromChat(record) {
    const actionId = nextActionForRecord(record);
    if (!actionId) {
      showToast('Для этого ответа следующий шаг не определён.');
      return;
    }
    if (actionId === 'review' && !(app.project && app.project.manualResult || '').trim()) {
      openTab('task');
      showToast('Скопируйте OPS Task в исполняющий харнес, затем вставьте результат во вкладке «Задача» и нажмите Review.');
      return;
    }
    await runAction(actionId);
  }

  function scanMessages() {
    if (!app.settings.capture || !app.chatLog || !app.scope) return;
    const nodes = collectMessageElements();
    const entries = nodes.map((element) => ({ element, role: messageRoleOf(element) }));
    let lastAssistantIndex = -1;
    for (let index = entries.length - 1; index >= 0; index -= 1) {
      if (entries[index].role === 'assistant') {
        lastAssistantIndex = index;
        break;
      }
    }
    let structuralChanged = false;
    let textChangedAny = false;

    for (let nodeIndex = 0; nodeIndex < entries.length; nodeIndex += 1) {
      const { element, role } = entries[nodeIndex];
      if (!role) continue;

      // Ignore stale nodes from a chat that is still mounted while the URL already changed.
      const elementChatId = messageChatId(element);
      if (app.scope.chatId && elementChatId && elementChatId !== app.scope.chatId) continue;

      if (role === 'user') {
        const text = extractUserText(element);
        if (!text) continue;
        const id = stableElementId(element, 'user');
        const before = findRecordById(id);
        const beforeText = before ? before.text : '';
        const record = addOrUpdateUserRecord(id, text);
        if (!before || beforeText !== record.text) {
          structuralChanged = true;
          textChangedAny = true;
        }
      } else {
        const id = stableElementId(element, 'assistant');
        let record = findRecordById(id);

        // Only the latest assistant message can still be streaming. Skip the
        // costly text extraction for already-finalized historical messages.
        if (record && record.done && !app.live.has(id) && nodeIndex !== lastAssistantIndex) {
          ensureAssistantControls(element, record, false);
          continue;
        }

        const text = extractAssistantText(element);
        if (!text) continue;
        const footer = assistantIsComplete(element);

        // Already captured, finalized and unchanged: this is a historical message
        // re-mounted by SPA navigation. Do not parse it again.
        if (record && record.done && !app.live.has(id) && record.text === text) {
          if (!record.stage) record.stage = app.currentStage || STAGE_FALLBACK;
          ensureAssistantControls(element, record, nodeIndex === lastAssistantIndex);
          continue;
        }

        const isNew = !record;
        if (!record) {
          record = {
            id,
            role: 'assistant',
            text,
            ts: Date.now(),
            done: false,
            pending: false,
            source: 'dom',
            stage: app.currentStage || STAGE_FALLBACK,
          };
          app.chatLog.messages.push(record);
          structuralChanged = true;
        } else if (!record.stage) {
          record.stage = app.currentStage || STAGE_FALLBACK;
        }

        const live = app.live.get(id) || {
          chatKey: app.scope.chatKey,
          text: '',
          footer: false,
          timer: null,
          changedAt: 0,
          element: null,
        };
        const textChanged = live.text !== text;
        const footerChanged = live.footer !== footer;
        if (textChanged) {
          live.text = text;
          live.changedAt = Date.now();
          record.text = text;
          record.done = false;
          textChangedAny = true;
        }
        if (footerChanged) live.footer = footer;
        live.element = element;
        live.chatKey = app.scope.chatKey;
        app.live.set(id, live);
        ensureAssistantControls(element, record, nodeIndex === lastAssistantIndex);

        if (textChanged || footerChanged || isNew) {
          scheduleAssistantFinalize(id, footer ? 720 : 1700);
        } else if (!live.timer) {
          scheduleAssistantFinalize(id, footer ? 720 : 1700);
        }
      }
    }

    if (textChangedAny) scheduleChatSave();
    if (structuralChanged) refreshFeedIfNeeded();
    updateHeadIndicators();
  }

  function scheduleAssistantFinalize(id, delayMs) {
    const live = app.live.get(id);
    if (!live) return;
    if (live.timer) clearTimeout(live.timer);
    live.timer = setTimeout(() => {
      live.timer = null;
      finalizeAssistant(id);
    }, delayMs);
  }

  function finalizeAssistant(id) {
    const live = app.live.get(id);
    if (!live) return;
    const record = findRecordById(id);
    if (!record) {
      app.live.delete(id);
      updateHeadIndicators();
      return;
    }
    const footer = live.footer || false;
    const stableFor = Date.now() - (live.changedAt || 0);
    if (!footer && stableFor < 1500) {
      scheduleAssistantFinalize(id, 1600 - stableFor);
      return;
    }
    record.done = true;
    record.text = live.text || record.text;
    app.live.delete(id);
    scheduleChatSave();
    handleAssistantFinal(record);
    refreshFeedIfNeeded();
    updateHeadIndicators();
    scheduleScan(40);
  }

  function finalizeAllLiveAssistants() {
    const ids = Array.from(app.live.keys());
    for (const id of ids) {
      const live = app.live.get(id);
      if (live && live.timer) {
        clearTimeout(live.timer);
        live.timer = null;
      }
      const record = findRecordById(id);
      if (record) {
        record.done = true;
        if (live && live.text) record.text = live.text;
        handleAssistantFinal(record);
      }
      app.live.delete(id);
    }
  }

  /* ----------------------------------------------------------------------
   * Artifact and working-state capture from assistant messages
   * -------------------------------------------------------------------- */

  function handleAssistantFinal(record) {
    if (!record || !app.settings.autoParse || !app.project) return;
    let parsed;
    try {
      parsed = Core.extractArtifacts(record.text);
    } catch (error) {
      console.warn('[Command Center][Qwen] Artifact parsing failed.', error);
      return;
    }
    const foundTask = Boolean(parsed.task && parsed.task.content);
    const foundBrief = Boolean(parsed.brief && parsed.brief.content);
    const stateOwners = Core.detectStateUpdates(parsed);
    if (!foundTask && !foundBrief && !parsed.launch && !stateOwners.length) return;

    const now = Date.now();
    let projectChanged = false;
    let taskArtifactsChanged = false;
    let stateUpdatesCount = 0;
    const labels = [];
    const currentArtifacts = app.project.artifacts || {};
    const addArtifactLabel = (label) => {
      if (!labels.includes(label)) labels.push(label);
    };

    if (parsed.brief && parsed.brief.content) {
      const path = parsed.brief.path || '';
      const current = currentArtifacts.brief;
      const changed = !current
        || (current.path || '') !== path
        || !Core.sameMarkdownContent(current.content, parsed.brief.content);
      if (changed) {
        app.project.artifacts.brief = {
          path,
          content: parsed.brief.content,
          updatedAt: now,
          origin: 'assistant',
        };
        projectChanged = true;
        taskArtifactsChanged = true;
        addArtifactLabel('Stage Brief');
      }
    }

    if (parsed.task && parsed.task.content) {
      const previousTask = currentArtifacts.task;
      const shape = Core.detectTaskShape(parsed.task.content);
      const briefReference = Core.detectBriefReference(parsed.task.content) || '';
      const taskPath = parsed.task.path || '';
      const taskChanged = !previousTask
        || (previousTask.path || '') !== taskPath
        || !Core.sameMarkdownContent(previousTask.content, parsed.task.content);
      if (taskChanged) {
        app.project.artifacts.task = {
          path: taskPath,
          content: parsed.task.content,
          updatedAt: now,
          origin: 'assistant',
        };
        projectChanged = true;
        taskArtifactsChanged = true;
        addArtifactLabel('OPS Task');
      }

      // If no Brief was returned, decide whether the old Brief belongs to this task.
      if (!parsed.brief) {
        const currentBrief = app.project.artifacts.brief;
        if (currentBrief) {
          let shouldClear = false;
          if (shape === 'standalone') {
            shouldClear = true;
          } else if (shape === 'brief-backed') {
            if (!currentBrief.path || (briefReference && currentBrief.path !== briefReference)) shouldClear = true;
          } else if (taskChanged && previousTask && taskPath && previousTask.path !== taskPath) {
            shouldClear = true;
          }
          if (shouldClear) {
            app.project.artifacts.brief = null;
            projectChanged = true;
            taskArtifactsChanged = true;
            addArtifactLabel('Stage Brief');
          }
        }
      }
    }

    if (parsed.launch && parsed.launch.content) {
      const currentLaunch = currentArtifacts.launch;
      const changed = !currentLaunch || !Core.sameMarkdownContent(currentLaunch.content, parsed.launch.content);
      if (changed) {
        app.project.artifacts.launch = {
          path: '',
          content: parsed.launch.content,
          updatedAt: now,
          origin: 'assistant',
        };
        projectChanged = true;
        taskArtifactsChanged = true;
        addArtifactLabel('Launch Prompt');
      }
    }

    if (stateOwners.length) {
      for (const owner of stateOwners) {
        const entry = parsed.states[owner];
        if (!entry) continue;
        const ownerState = app.project.owners[owner];
        const currentEffective = ownerState && Number(ownerState.generation) > 0
          ? ownerState.content
          : (Core.OWNER_TEMPLATES[owner] || '');
        // Do not queue or report a file that is already identical to memory.
        if (Core.sameMarkdownContent(currentEffective, entry.content)) continue;
        const existingPending = app.project.pendingStates[owner];
        if (existingPending && Core.sameMarkdownContent(existingPending.content, entry.content)) continue;
        app.project.pendingStates[owner] = {
          content: entry.content,
          updatedAt: now,
          source: record.id,
        };
        stateUpdatesCount += 1;
        projectChanged = true;
      }
      if (stateUpdatesCount) labels.push(`Working State ×${stateUpdatesCount}`);
    }

    if (!projectChanged) return;
    if (taskArtifactsChanged) app.project.artifacts.updatedAt = now;
    saveProjectNow();
    updateTabBar();
    updateHeadIndicators();

    const message = `Перехвачено из ответа: ${labels.join(', ')}.`;
    const actions = [];
    if (taskArtifactsChanged) {
      actions.push({ label: 'Открыть задачу', onAction: () => openTab('task') });
    }
    if (stateUpdatesCount > 0) {
      actions.push({ label: 'Открыть память', onAction: () => openTab('memory') });
    }
    showToast(message, actions.length ? { actions, duration: 5200 } : { duration: 5200 });

    if ((app.activeTab === 'task' || app.activeTab === 'memory')
      && !isTextEntry(app.shadow && app.shadow.activeElement)) {
      renderActiveTab({ preserveScroll: true });
    }
  }

  function applyPendingState(owner) {
    if (!app.project) return;
    const pending = app.project.pendingStates[owner];
    if (!pending) return;
    const changed = saveOwnerContent(owner, pending.content);
    delete app.project.pendingStates[owner];
    delete app.stateDrafts[owner];
    saveProjectNow();
    updateTabBar();
    updateHeadIndicators();
    renderActiveTab({ preserveScroll: true });
    showToast(changed ? `Применено обновление ${owner}.` : `Содержимое ${owner} не изменилось.`);
  }

  function rejectPendingState(owner) {
    if (!app.project) return;
    delete app.project.pendingStates[owner];
    saveProjectNow();
    updateTabBar();
    updateHeadIndicators();
    renderActiveTab({ preserveScroll: true });
    showToast(`Обновление ${owner} отклонено.`);
  }

  function saveOwnerContent(ownerName, content) {
    if (!app.project) return false;
    const owner = app.project.owners[ownerName];
    if (!owner) return false;
    const normalized = Core.normalizeNewlines(content);
    if (Number(owner.generation) > 0 && owner.content === normalized) return false;
    const now = Date.now();
    if (Number(owner.generation) > 0) {
      owner.history.unshift({
        generation: Number(owner.generation),
        content: owner.content,
        updatedAt: owner.updatedAt || 0,
      });
      owner.history = owner.history.slice(0, MAX_HISTORY);
      let historyChars = owner.history.reduce((total, entry) => total + String(entry.content || '').length, 0);
      while (owner.history.length > 1 && historyChars > 600000) {
        const removed = owner.history.pop();
        historyChars -= String(removed.content || '').length;
      }
    }
    owner.content = normalized;
    owner.generation = (Number(owner.generation) || 0) + 1;
    owner.updatedAt = now;
    app.project.updatedAt = now;
    saveProjectNow();
    return true;
  }

  /* ----------------------------------------------------------------------
   * Prompt actions
   * -------------------------------------------------------------------- */

  function buildActionContext() {
    return {
      projectKey: app.scope ? app.scope.projectKey : '',
      chatKey: app.scope ? app.scope.chatKey : '',
      state: app.project ? app.project.owners : null,
      artifacts: app.project ? app.project.artifacts : null,
      result: app.project ? app.project.manualResult : '',
      lastUser: getLastUserPrompt(),
      additional: app.promptComment,
      rolePrompt: app.settings.rolePrompt || Core.ROLE_CONTRACT,
    };
  }

  function updatePromptCounter() {
    if (!app.promptEditorEl || !app.promptCountEl) return;
    app.promptCountEl.textContent = `${app.promptEditorEl.value.length.toLocaleString('ru-RU')} симв.`;
  }

  function focusPromptEditor() {
    if (!app.promptEditorEl) return;
    try {
      app.promptEditorEl.focus();
      app.promptEditorEl.setSelectionRange?.(app.promptEditorEl.value.length, app.promptEditorEl.value.length);
    } catch (_) {}
  }

  async function runAction(actionId) {
    const action = Core.ACTIONS.find((item) => item.id === actionId);
    if (!action) return;

    if (actionId === 'recover' && !Core.hasSavedState(app.project && app.project.owners)) {
      showToast('Working State ещё не сохранён — сохраните или примените состояние в «Памяти».', {
        actionLabel: 'Память',
        onAction: () => openTab('memory'),
      });
      return;
    }
    if (actionId === 'review' && !(app.project && app.project.manualResult || '').trim()) {
      showToast('Вставьте результат исполнителя во вкладке «Задача» и повторите Review.', {
        actionLabel: 'Задача',
        onAction: () => openTab('task'),
      });
      return;
    }

    let prompt;
    try {
      prompt = Core.buildActionPrompt(actionId, buildActionContext());
    } catch (error) {
      console.warn('[Command Center][Qwen] Prompt build failed.', error);
      showToast(`Не удалось собрать промпт: ${error.message || error}`);
      return;
    }

    app.promptDraft = prompt;
    app.promptComment = '';
    if (app.promptEditorEl) {
      app.promptEditorEl.value = prompt;
      updatePromptCounter();
    }
    if (app.promptCommentEl) app.promptCommentEl.value = '';

    if (app.settings.autoSend) {
      const sent = await sendPromptToChat(prompt, { source: 'panel', label: action.title });
      if (sent) {
        showToast(`Отправлено: ${action.title}`);
      } else {
        openTab('panel');
      }
      return;
    }

    openTab('panel');
    app.bodyEl?.scrollTo({ top: 0, behavior: 'smooth' });
    focusPromptEditor();
    showToast('Промпт подготовлен. Проверьте его и отправьте.');
  }

  async function sendFromEditor() {
    if (!app.promptEditorEl) return;
    const prompt = app.promptEditorEl.value;
    app.promptDraft = prompt;
    if (!prompt.trim()) {
      showToast('Редактор промпта пуст.');
      return;
    }
    const sent = await sendPromptToChat(prompt, { source: 'panel', label: 'Ручной промпт' });
    if (sent) showToast('Промпт отправлен в Qwen.');
  }

  function setPromptDraft(text) {
    app.promptDraft = String(text == null ? '' : text);
    if (app.promptEditorEl) {
      app.promptEditorEl.value = app.promptDraft;
      updatePromptCounter();
    }
  }

  /* ----------------------------------------------------------------------
   * UI shell
   * -------------------------------------------------------------------- */

  function buildShell() {
    const host = document.createElement('ccq-host');
    host.id = HOST_ID;
    host.style.cssText = 'position:fixed;top:0;right:0;height:100vh;width:0;z-index:2147483000;pointer-events:none;';
    const shadow = host.attachShadow({ mode: 'open' });
    const style = document.createElement('style');
    style.textContent = CSS_TEXT;
    shadow.appendChild(style);

    const liveDot = h('span', { class: 'ccq-live-dot' });
    const liveLabel = h('span', { class: 'ccq-live-label' }, 'Qwen отвечает');
    const liveEl = h('span', { class: 'ccq-live', hidden: true }, liveDot, liveLabel);

    const scopeEl = h('div', { class: 'ccq-scope', text: 'Пространство: —' });
    const stageEl = h('div', { class: 'ccq-stage-line', hidden: true });
    const closeButton = h('button', {
      type: 'button',
      class: 'ccq-icon-btn',
      title: 'Закрыть панель (Alt+Q)',
      'aria-label': 'Закрыть панель Command Center',
      onClick: () => setPanelOpen(false),
    }, '×');

    const header = h('div', { class: 'ccq-head' },
      h('div', { class: 'ccq-brand' },
        h('div', { class: 'ccq-logo' }, 'CC'),
        h('div', { class: 'ccq-brand-text' },
          h('div', { class: 'ccq-brand-title' }, 'Command Center'),
          h('div', { class: 'ccq-brand-sub' }, 'Qwen · оркестратор'),
          scopeEl,
          stageEl
        )
      ),
      h('div', { class: 'ccq-head-actions' }, liveEl, closeButton)
    );

    const tabsEl = h('div', { class: 'ccq-tabs', role: 'tablist', 'aria-label': 'Разделы Command Center' });
    const bodyEl = h('div', { class: 'ccq-body' });

    const panel = h('aside', {
      class: 'ccq-panel',
      'aria-label': 'Command Center — панель оркестратора Qwen',
    }, header, tabsEl, bodyEl);

    const launcher = h('button', {
      type: 'button',
      class: 'ccq-launcher',
      title: 'Command Center (Alt+Q)',
      'aria-label': 'Открыть панель Command Center',
      onClick: () => setPanelOpen(true),
    }, 'CC');

    const toastEl = h('div', {
      class: 'ccq-toast',
      hidden: true,
      role: 'status',
      'aria-live': 'polite',
    });

    shadow.append(panel, launcher, toastEl);
    document.body.appendChild(host);

    // Events from inputs inside the panel must not trigger Qwen global shortcuts.
    for (const type of ['keydown', 'keyup', 'keypress', 'mousedown', 'click', 'touchstart']) {
      panel.addEventListener(type, (event) => event.stopPropagation());
    }
    panel.addEventListener('wheel', (event) => event.stopPropagation(), { passive: true });

    app.host = host;
    app.shadow = shadow;
    app.panel = panel;
    app.launcher = launcher;
    app.toastEl = toastEl;
    app.scopeEl = scopeEl;
    app.stageEl = stageEl;
    app.liveEl = liveEl;
    app.liveLabel = liveLabel;
    app.tabsEl = tabsEl;
    app.bodyEl = bodyEl;

    setPanelOpen(Boolean(app.settings.autoOpen));
  }

  function setPanelOpen(open) {
    app.panelOpen = Boolean(open);
    if (app.panel) app.panel.style.display = app.panelOpen ? 'flex' : 'none';
    if (app.launcher) app.launcher.style.display = app.panelOpen ? 'none' : 'flex';
    if (app.panelOpen) {
      updateHeadIndicators();
      if (app.bodyEl && !app.bodyEl.childElementCount) renderActiveTab();
    }
  }

  function togglePanel() {
    setPanelOpen(!app.panelOpen);
  }

  function switchTab(tabId) {
    if (!TAB_IDS.includes(tabId)) return;
    app.activeTab = tabId;
    if (app.bodyEl) app.bodyEl.scrollTop = 0;
    renderTabBar();
    renderActiveTab();
    updateHeadIndicators();
  }

  function openTab(tabId) {
    setPanelOpen(true);
    switchTab(tabId);
  }

  function renderTabBar() {
    if (!app.tabsEl) return;
    app.tabsEl.replaceChildren();
    for (const tab of TAB_DEFS) {
      const button = h('button', {
        type: 'button',
        class: `ccq-tab${app.activeTab === tab.id ? ' is-active' : ''}`,
        role: 'tab',
        'aria-selected': app.activeTab === tab.id ? 'true' : 'false',
        'data-tab': tab.id,
        onClick: () => switchTab(tab.id),
      }, tab.label);
      if (tab.id === 'task' && app.project && app.project.artifacts && app.project.artifacts.task) {
        button.appendChild(h('span', { class: 'ccq-tab-badge', title: 'Есть артефакты задачи' }, '●'));
      } else if (tab.id === 'memory') {
        const count = app.project ? Object.keys(app.project.pendingStates || {}).length : 0;
        if (count) button.appendChild(h('span', { class: 'ccq-tab-badge ccq-tab-badge-number', title: 'Есть обновления Working State' }, String(count)));
      }
      app.tabsEl.appendChild(button);
    }
  }

  function updateTabBar() {
    renderTabBar();
  }

  function updateHeadIndicators() {
    if (app.scopeEl && app.scope) {
      const scope = app.scope;
      const project = shortId(scope.projectKey, 22);
      const chat = scope.chatId ? shortId(scope.chatId, 10) : (scope.chatKey !== 'default' ? shortId(scope.chatKey, 18) : '—');
      app.scopeEl.textContent = `Пространство: ${project} · Чат: ${chat}`;
      app.scopeEl.title = [
        `projectKey: ${scope.projectKey}`,
        `chatKey: ${scope.chatKey}`,
        `source: ${scope.source}`,
        `projectId: ${scope.projectId || '—'}`,
        `chatId: ${scope.chatId || '—'}`,
      ].join('\n');
    }
    if (app.stageEl) {
      const stage = app.currentStage || '';
      app.stageEl.hidden = !stage;
      app.stageEl.textContent = stage ? `Стадия: ${stage}` : '';
      app.stageEl.title = stage ? `Текущая стадия Command Center: ${stage}` : '';
    }
    if (app.liveEl) {
      let live = false;
      if (app.live && app.live.size > 0) {
        for (const entry of app.live.values()) {
          if (!entry.footer) { live = true; break; }
        }
      }
      app.liveEl.hidden = !live;
    }
    if (app.launcher) {
      const hasState = app.project && Object.keys(app.project.pendingStates || {}).length > 0;
      const hasTask = app.project && app.project.artifacts && app.project.artifacts.task;
      app.launcher.classList.toggle('has-indicator', Boolean(hasState || hasTask));
    }
  }

  function renderActiveTab(options) {
    if (!app.bodyEl) return;
    const opts = options || {};
    const previousScroll = app.bodyEl.scrollTop;
    app.promptEditorEl = null;
    app.promptCountEl = null;
    app.promptCommentEl = null;

    let content;
    try {
      if (app.activeTab === 'panel') content = renderPanelTab();
      else if (app.activeTab === 'task') content = renderTaskTab();
      else if (app.activeTab === 'memory') content = renderMemoryTab();
      else if (app.activeTab === 'feed') content = renderFeedTab();
      else content = renderSettingsTab();
    } catch (error) {
      console.warn('[Command Center][Qwen] Render failed.', error);
      content = h('div', { class: 'ccq-card ccq-error' },
        h('strong', {}, 'Ошибка отображения'),
        h('p', {}, String(error && error.message || error))
      );
    }
    app.bodyEl.replaceChildren(content);
    if (opts.preserveScroll) app.bodyEl.scrollTop = previousScroll;
    updateTabBar();
    updateHeadIndicators();
  }

  /* ----------------------------------------------------------------------
   * Tab: Пульт
   * -------------------------------------------------------------------- */

  function renderPanelTab() {
    const wrapper = h('div', { class: 'ccq-tab-content' });

    wrapper.appendChild(h('div', { class: 'ccq-callout' },
      h('strong', {}, 'Артефакты — только для ручного переноса. '),
      'Панель отправляет промпты в Qwen и перехватывает ответы. OPS Task, Stage Brief и Fixed Launch Prompt попадают в отдельный блок «Задача»; ничего не исполняется в репозитории автоматически.'
    ));

    const countEl = h('span', { class: 'ccq-muted' });
    const promptEditor = h('textarea', {
      class: 'ccq-textarea ccq-prompt-editor',
      rows: 6,
      spellcheck: false,
      placeholder: 'Промпт появится здесь после выбора действия. Можно отредактировать или написать свой.',
    });
    promptEditor.value = app.promptDraft || '';

    const commentEditor = h('textarea', {
      class: 'ccq-textarea',
      rows: 2,
      spellcheck: false,
      placeholder: 'Например: focus audit — persistence and ownership contracts',
    });
    commentEditor.value = app.promptComment || '';

    const updateCount = () => {
      countEl.textContent = `${promptEditor.value.length.toLocaleString('ru-RU')} симв.`;
    };
    promptEditor.addEventListener('input', () => {
      app.promptDraft = promptEditor.value;
      updateCount();
    });
    commentEditor.addEventListener('input', () => {
      app.promptComment = commentEditor.value;
    });

    const autoToggle = h('input', {
      type: 'checkbox',
      checked: Boolean(app.settings.autoSend),
      onChange: (event) => {
        app.settings.autoSend = event.target.checked;
        saveSettings();
        showToast(app.settings.autoSend ? 'Автоотправка включена.' : 'Автоотправка выключена: промпты будут только подготавливаться.');
      },
    });

    app.promptEditorEl = promptEditor;
    app.promptCountEl = countEl;
    app.promptCommentEl = commentEditor;
    updateCount();

    wrapper.appendChild(h('section', { class: 'ccq-section ccq-dock' },
      h('div', { class: 'ccq-section-title' }, 'Промпт в Qwen'),
      h('label', { class: 'ccq-label' }, 'Комментарий к действию (необязательно)'),
      commentEditor,
      h('label', { class: 'ccq-label', style: { marginTop: '9px' } }, 'Промпт (можно отредактировать)'),
      promptEditor,
      h('div', { class: 'ccq-row ccq-row-between ccq-prompt-meta' },
        h('span', { class: 'ccq-row ccq-check-inline' },
          h('label', { class: 'ccq-check' }, autoToggle, h('span', {}, 'Автоотправка')),
          countEl
        ),
        h('button', {
          type: 'button',
          class: 'ccq-btn ccq-btn-primary',
          onClick: () => sendFromEditor(),
        }, 'Отправить в чат')
      ),
      h('div', { class: 'ccq-hint' },
        'Промпт отправляется через поле ввода Qwen. Если в поле уже есть ваш черновик, панель не станет его перезаписывать.'
      )
    ));

    for (const group of Core.ACTION_GROUPS) {
      const actions = Core.ACTIONS.filter((action) => action.group === group.id);
      if (!actions.length) continue;
      const groupNode = h('section', { class: 'ccq-section ccq-group' },
        h('div', { class: 'ccq-section-title' },
          h('span', { class: `ccq-dot ccq-dot-${group.id}` }),
          group.title
        ),
        h('div', { class: 'ccq-hint ccq-group-hint' }, group.hint),
        h('div', { class: 'ccq-actions-grid' }, actions.map((action) => h('button', {
          type: 'button',
          class: 'ccq-action',
          'data-group': action.group,
          title: action.desc,
          onClick: () => runAction(action.id),
        },
          h('span', { class: 'ccq-action-title' }, action.title),
          h('span', { class: 'ccq-action-desc' }, action.desc),
          action.group === 'handoff' ? h('span', { class: 'ccq-action-tag' }, '→ блок «Задача»') : null,
          action.id === 'review' && app.project && !(app.project.manualResult || '').trim()
            ? h('span', { class: 'ccq-action-tag ccq-action-tag-warn' }, 'нужен результат исполнителя')
            : null
        )))
      );
      wrapper.appendChild(groupNode);
    }

    return wrapper;
  }

  /* ----------------------------------------------------------------------
   * Tab: Задача
   * -------------------------------------------------------------------- */

  function artifactContentForDisplay(artifact) {
    return artifact && typeof artifact.content === 'string' ? artifact.content : '';
  }

  function renderArtifactCard(kind, title, artifact, hint) {
    if (!artifact || !artifact.content) return null;
    const pathValue = artifact.path || '';
    const contentArea = h('textarea', {
      class: 'ccq-textarea ccq-artifact-content',
      rows: 10,
      spellcheck: false,
      readonly: true,
      onInput: (event) => {
        artifact.content = event.target.value;
        artifact.updatedAt = Date.now();
        app.project.artifacts.updatedAt = Date.now();
        scheduleProjectSave();
      },
    });
    contentArea.value = artifact.content;

    // Allow editing while keeping the card usable for manual fixes.
    contentArea.removeAttribute('readonly');

    const pathInput = h('input', {
      type: 'text',
      class: 'ccq-input ccq-path-input',
      value: pathValue,
      spellcheck: false,
      placeholder: kind === 'task' ? 'docs/codex/tasks/<slug>.md' : 'docs/codex/stage_briefs/<slug>.md',
      onChange: (event) => {
        const normalized = Core.normalizeRepoPath(event.target.value);
        if (!normalized) {
          showToast('Недопустимый путь: нужен относительный путь внутри репозитория.');
          event.target.value = artifact.path || '';
          return;
        }
        artifact.path = normalized;
        artifact.updatedAt = Date.now();
        app.project.artifacts.updatedAt = Date.now();
        saveProjectNow();
        renderActiveTab({ preserveScroll: true });
      },
    });

    const download = () => {
      const name = safeFileName(artifact.path, kind === 'task' ? 'task.md' : 'stage_brief.md');
      if (!downloadText(name, artifact.content, 'text/markdown;charset=utf-8')) {
        showToast('Не удалось скачать файл.');
      }
    };

    return h('article', { class: `ccq-card ccq-artifact ccq-artifact-${kind}` },
      h('div', { class: 'ccq-card-head' },
        h('div', { class: 'ccq-card-title' }, title),
        h('div', { class: 'ccq-card-actions' },
          h('button', {
            type: 'button',
            class: 'ccq-btn ccq-btn-sm',
            onClick: async () => {
              if (await copyText(artifact.content)) showToast(`${title} скопирован.`);
              else showToast('Не удалось скопировать в буфер.');
            },
          }, 'Копировать'),
          h('button', { type: 'button', class: 'ccq-btn ccq-btn-sm', onClick: download }, 'Скачать .md')
        )
      ),
      h('label', { class: 'ccq-label' }, 'Путь в репозитории'),
      pathInput,
      h('label', { class: 'ccq-label', style: { marginTop: '8px' } }, 'Содержимое'),
      contentArea,
      hint ? h('div', { class: 'ccq-hint', style: { marginTop: '6px' } }, hint) : null
    );
  }

  function renderTaskTab() {
    const wrapper = h('div', { class: 'ccq-tab-content' });
    const artifacts = app.project.artifacts || {};
    const task = artifacts.task;
    const brief = artifacts.brief;
    const hasArtifacts = Boolean((task && task.content) || (brief && brief.content));

    wrapper.appendChild(h('div', { class: 'ccq-callout ccq-callout-gold' },
      h('strong', {}, 'Отдельный блок для переноса в исполняющий харнес. '),
      'Qwen не делегирует и не исполняет задачу. Скопируйте OPS Task (и Stage Brief для TS-B) в файлы репозитория, затем передайте Fixed Launch Prompt в Codex или другой харнес.'
    ));

    if (!hasArtifacts) {
      wrapper.appendChild(h('div', { class: 'ccq-card ccq-empty' },
        h('div', { class: 'ccq-empty-title' }, 'Артефактов пока нет'),
        h('p', { class: 'ccq-hint' },
          'Во вкладке «Пульт» нажмите «Активировать оркестратор», затем одно из действий передачи: «Codex Audit», «OPS Task · TS-A» или «Stage Brief + OPS Task · TS-B». Ответ Qwen в формате cc-task / cc-brief будет перехвачен и появится здесь.'
        ),
        h('button', { type: 'button', class: 'ccq-btn', onClick: () => switchTab('panel') }, 'Открыть Пульт')
      ));
    }

    if (task && task.content) {
      const shape = Core.detectTaskShape(task.content);
      const briefReference = Core.detectBriefReference(task.content);
      if (shape === 'brief-backed' && !(brief && brief.content)) {
        wrapper.appendChild(h('div', { class: 'ccq-warning' },
          `Task имеет Task shape: brief-backed${briefReference ? ` и ссылается на ${briefReference}` : ''}, но Stage Brief в панели отсутствует. Запросите Stage Brief или приложите его вручную.`
        ));
      }
      wrapper.appendChild(renderArtifactCard('task', 'OPS Task', task,
        task.path ? `Файл для размещения: ${task.path}` : 'Путь не указан — укажите путь файла задачи в репозитории.'));
    }

    if (brief && brief.content) {
      wrapper.appendChild(renderArtifactCard('brief', 'Stage Brief', brief,
        brief.path ? `Файл для размещения: ${brief.path}` : 'Путь не указан — укажите путь файла Stage Brief.'));
    }

    if (task && task.content) {
      const launchText = task.path ? Core.buildLaunchPrompt(task.path) : (artifacts.launch && artifacts.launch.content ? artifacts.launch.content : '');
      if (launchText) {
        const launchArea = h('textarea', {
          class: 'ccq-textarea',
          rows: 5,
          readonly: true,
          spellcheck: false,
        });
        launchArea.value = launchText;
        wrapper.appendChild(h('article', { class: 'ccq-card ccq-artifact ccq-artifact-launch' },
          h('div', { class: 'ccq-card-head' },
            h('div', { class: 'ccq-card-title' }, 'Fixed Launch Prompt'),
            h('div', { class: 'ccq-card-actions' },
              h('button', {
                type: 'button',
                class: 'ccq-btn ccq-btn-sm ccq-btn-gold',
                onClick: async () => {
                  if (await copyText(launchText)) showToast('Fixed Launch Prompt скопирован.');
                  else showToast('Не удалось скопировать в буфер.');
                },
              }, 'Копировать')
            )
          ),
          launchArea,
          h('div', { class: 'ccq-hint', style: { marginTop: '6px' } },
            'Этот промпт только активирует repo-side workflow и указывает точный путь OPS Task. Он не содержит спецификацию задачи.'
          )
        ));
      }

      const portable = Core.buildPortablePrompt(artifacts);
      if (portable) {
        const portableArea = h('textarea', { class: 'ccq-textarea', rows: 8, readonly: true, spellcheck: false });
        portableArea.value = portable;
        wrapper.appendChild(h('details', { class: 'ccq-details' },
          h('summary', {}, 'Самодостаточный промпт (если харнес не читает файлы)'),
          h('div', { class: 'ccq-details-body' },
            portableArea,
            h('div', { class: 'ccq-row', style: { marginTop: '8px' } },
              h('button', {
                type: 'button',
                class: 'ccq-btn ccq-btn-sm',
                onClick: async () => {
                  if (await copyText(portable)) showToast('Самодостаточный промпт скопирован.');
                  else showToast('Не удалось скопировать в буфер.');
                },
              }, 'Копировать')
            ),
            h('div', { class: 'ccq-hint', style: { marginTop: '6px' } },
              'Fallback: Fixed Launch Prompt + полный OPS Task + Stage Brief. Используйте, если файлы ещё не размещены в репозитории.'
            )
          )
        ));
      }

      const placement = Core.buildPlacementScript(artifacts);
      if (placement) {
        const placementArea = h('textarea', { class: 'ccq-textarea', rows: 8, readonly: true, spellcheck: false });
        placementArea.value = placement;
        wrapper.appendChild(h('details', { class: 'ccq-details' },
          h('summary', {}, 'PowerShell для размещения файлов'),
          h('div', { class: 'ccq-details-body' },
            placementArea,
            h('div', { class: 'ccq-row', style: { marginTop: '8px' } },
              h('button', {
                type: 'button',
                class: 'ccq-btn ccq-btn-sm',
                onClick: async () => {
                  if (await copyText(placement)) showToast('PowerShell-скрипт скопирован.');
                  else showToast('Не удалось скопировать в буфер.');
                },
              }, 'Копировать')
            ),
            h('div', { class: 'ccq-hint', style: { marginTop: '6px' } },
              'Запускайте из корня репозитория. Скрипт пишет файлы из base64 (UTF-8, без BOM) и печатает SHA-256 после записи.'
            )
          )
        ));
      }

    }

    if (hasArtifacts) {
      wrapper.appendChild(h('div', { class: 'ccq-row ccq-row-end' },
        h('button', {
          type: 'button',
          class: 'ccq-btn ccq-btn-sm ccq-btn-danger',
          onClick: () => {
            if (!window.confirm('Очистить перехваченные артефакты задачи в этом пространстве?')) return;
            app.project.artifacts = { task: null, brief: null, launch: null, updatedAt: Date.now() };
            saveProjectNow();
            updateTabBar();
            renderActiveTab();
            showToast('Артефакты задачи очищены.');
          },
        }, 'Очистить артефакты')
      ));
    }

    const resultArea = h('textarea', {
      class: 'ccq-textarea',
      rows: 8,
      spellcheck: false,
      placeholder: 'Вставьте сюда ответ/отчёт исполнителя: изменения, diff, результаты проверок, findings.',
    });
    resultArea.value = app.project.manualResult || '';
    resultArea.addEventListener('input', () => {
      app.project.manualResult = resultArea.value;
      app.project.updatedAt = Date.now();
      scheduleProjectSave();
    });

    wrapper.appendChild(h('section', { class: 'ccq-section' },
      h('div', { class: 'ccq-section-title' }, 'Результат из исполняющего харнеса'),
      h('div', { class: 'ccq-hint ccq-section-hint' },
        'Вставьте результат сюда и отправьте его на Review в Qwen. Review работает относительно OPS Task / Stage Brief и ничего не исполняет само.'
      ),
      resultArea,
      h('div', { class: 'ccq-row', style: { marginTop: '8px' } },
        h('button', {
          type: 'button',
          class: 'ccq-btn ccq-btn-primary',
          onClick: () => runAction('review'),
        }, 'Review в Qwen'),
        h('button', {
          type: 'button',
          class: 'ccq-btn',
          onClick: () => runAction('fix'),
        }, 'Fix-loop')
      )
    ));

    wrapper.appendChild(renderManualBuilder());

    return wrapper;
  }

  function renderManualBuilder() {
    const draft = app.manualDraft;
    const details = h('details', { class: 'ccq-details ccq-manual-builder' },
      h('summary', {}, 'Собрать OPS Task вручную')
    );
    const body = h('div', { class: 'ccq-details-body' });

    const field = (labelText, input, hint) => h('label', { class: 'ccq-field' },
      h('span', { class: 'ccq-label' }, labelText),
      input,
      hint ? h('span', { class: 'ccq-hint ccq-field-hint' }, hint) : null
    );

    const textInput = (key, placeholder) => {
      const input = h('input', {
        type: 'text',
        class: 'ccq-input',
        value: draft[key] || '',
        placeholder: placeholder || '',
        spellcheck: false,
        onInput: (event) => { draft[key] = event.target.value; },
      });
      return input;
    };
    const textArea = (key, rows, placeholder) => {
      const area = h('textarea', {
        class: 'ccq-textarea',
        rows: rows || 3,
        placeholder: placeholder || '',
        spellcheck: false,
        onInput: (event) => { draft[key] = event.target.value; },
      });
      area.value = draft[key] || '';
      return area;
    };
    const select = (key, values) => {
      const node = h('select', {
        class: 'ccq-select',
        onChange: (event) => { draft[key] = event.target.value; },
      });
      for (const value of values) {
        node.appendChild(h('option', { value, text: value }));
      }
      node.value = draft[key] || values[0];
      return node;
    };

    body.append(
      h('div', { class: 'ccq-form-grid' },
        field('Slug (для пути файла)', textInput('slug', 'e.g. fix-qwen-capture')),
        field('Заголовок', textInput('title', 'Короткое название задачи'))
      ),
      h('div', { class: 'ccq-form-grid' },
        field('Task shape', select('taskShape', ['standalone', 'brief-backed'])),
        field('Recommended route', select('route', Core.ROUTES))
      ),
      field('Task', textArea('task', 3, 'Что именно нужно сделать; самостоятельный проверяемый результат.')),
      h('div', { class: 'ccq-form-grid' },
        field('Intent', select('intent', Core.INTENTS)),
        field('Expected artifact', textArea('expectedArtifact', 2))
      ),
      field('Scope', textArea('scope', 2, 'Что разрешено читать/менять; границы.')),
      field('Constraints / out of scope', textArea('constraints', 2)),
      field('Validation / evidence', textArea('validation', 2)),
      field('Stop / escalation', textArea('stop', 2)),
      field('Final response', textArea('finalResponse', 2))
    );

    const briefPathField = field('Stage Brief path', textInput('briefPath', 'docs/codex/stage_briefs/<slug>.md'));
    const briefContentField = field('Stage Brief content (обязательно для TS-B)', textArea('briefContent', 5, 'Полная task-specific specification.'));
    const briefFields = h('div', { class: 'ccq-brief-fields' }, briefPathField, briefContentField);
    const shapeSelect = body.querySelector('select');
    // The first select in the DOM is Task shape.
    const refreshBriefVisibility = () => {
      briefFields.style.display = draft.taskShape === 'brief-backed' ? '' : 'none';
    };
    if (shapeSelect) {
      shapeSelect.addEventListener('change', refreshBriefVisibility);
    }
    refreshBriefVisibility();
    body.appendChild(briefFields);

    body.appendChild(h('div', { class: 'ccq-row', style: { marginTop: '10px' } },
      h('button', {
        type: 'button',
        class: 'ccq-btn ccq-btn-primary',
        onClick: () => {
          const current = app.manualDraft;
          if (!String(current.task || '').trim()) {
            showToast('Заполните поле Task.');
            return;
          }
          if (current.taskShape === 'brief-backed' && !String(current.briefContent || '').trim()) {
            showToast('Для TS-B заполните Stage Brief content.');
            return;
          }
          if (!String(current.slug || '').trim()) {
            current.slug = Core.slugify(current.title || current.task || `task-${new Date().toISOString().slice(0, 10)}`);
          }
          const normalized = Core.normalizeTaskFields({
            ...current,
            title: current.title || current.slug,
          });
          const taskContent = Core.buildOpsTask({
            ...current,
            slug: normalized.slug,
            title: normalized.title,
            taskShape: normalized.taskShape,
            briefPath: normalized.briefPath,
          });
          const now = Date.now();
          app.project.artifacts = {
            task: {
              path: normalized.path,
              content: taskContent,
              updatedAt: now,
              origin: 'manual',
            },
            brief: normalized.taskShape === 'brief-backed'
              ? {
                path: normalized.briefPath,
                content: Core.normalizeNewlines(current.briefContent).replace(/\n+$/g, ''),
                updatedAt: now,
                origin: 'manual',
              }
              : null,
            launch: {
              path: '',
              content: Core.buildLaunchPrompt(normalized.path),
              updatedAt: now,
              origin: 'manual',
            },
            updatedAt: now,
          };
          saveProjectNow();
          updateTabBar();
          renderActiveTab();
          app.bodyEl?.scrollTo({ top: 0, behavior: 'smooth' });
          showToast('OPS Task собран и показан в блоке «Задача».');
        },
      }, 'Собрать OPS Task'),
      h('button', {
        type: 'button',
        class: 'ccq-btn',
        onClick: () => {
          app.manualDraft = defaultManualDraft();
          renderActiveTab({ preserveScroll: true });
        },
      }, 'Сбросить поля')
    ));

    details.appendChild(body);
    return details;
  }

  /* ----------------------------------------------------------------------
   * Tab: Память
   * -------------------------------------------------------------------- */

  function renderPendingStates() {
    const pendingOwners = Core.OWNERS.filter((owner) => app.project.pendingStates[owner]);
    if (!pendingOwners.length) return null;
    const section = h('section', { class: 'ccq-section' },
      h('div', { class: 'ccq-section-title' }, `Предлагаемые обновления из ответа Qwen · ${pendingOwners.length}`),
      h('div', { class: 'ccq-row', style: { marginBottom: '8px' } },
        h('button', {
          type: 'button',
          class: 'ccq-btn ccq-btn-sm ccq-btn-primary',
          onClick: () => {
            for (const owner of pendingOwners) applyPendingState(owner);
            showToast('Все обновления Working State применены.');
          },
        }, 'Применить все'),
        h('button', {
          type: 'button',
          class: 'ccq-btn ccq-btn-sm',
          onClick: () => {
            for (const owner of pendingOwners) delete app.project.pendingStates[owner];
            saveProjectNow();
            updateTabBar();
            updateHeadIndicators();
            renderActiveTab({ preserveScroll: true });
            showToast('Все обновления Working State отклонены.');
          },
        }, 'Отклонить все')
      ),
      pendingOwners.map((owner) => {
        const pending = app.project.pendingStates[owner];
        const preview = h('pre', { class: 'ccq-pre' });
        preview.textContent = pending.content;
        return h('article', { class: 'ccq-card ccq-pending' },
          h('div', { class: 'ccq-card-head' },
            h('div', { class: 'ccq-card-title' }, owner),
            h('span', { class: 'ccq-hint' }, formatDateTime(pending.updatedAt))
          ),
          h('details', { class: 'ccq-details ccq-pending-details' },
            h('summary', {}, 'Показать предлагаемое содержимое'),
            h('div', { class: 'ccq-details-body' }, preview)
          ),
          h('div', { class: 'ccq-row', style: { marginTop: '8px' } },
            h('button', {
              type: 'button',
              class: 'ccq-btn ccq-btn-sm ccq-btn-primary',
              onClick: () => applyPendingState(owner),
            }, 'Применить'),
            h('button', {
              type: 'button',
              class: 'ccq-btn ccq-btn-sm',
              onClick: () => rejectPendingState(owner),
            }, 'Отклонить')
          )
        );
      })
    );
    return section;
  }

  function renderMemoryTab() {
    const wrapper = h('div', { class: 'ccq-tab-content' });
    const owner = app.selectedOwner;
    const ownerState = app.project.owners[owner];

    wrapper.appendChild(h('div', { class: 'ccq-callout' },
      h('strong', {}, 'Локальная эмуляция Library. '),
      'Четыре владельца Working State хранятся в Violentmonkey и передаются Qwen в промптах активации/восстановления. Это не хранилище Qwen и не файлы репозитория.'
    ));

    const pendingSection = renderPendingStates();
    if (pendingSection) wrapper.appendChild(pendingSection);

    const ownerRow = h('div', { class: 'ccq-owner-tabs' });
    for (const name of Core.OWNERS) {
      const state = app.project.owners[name];
      const isActive = name === owner;
      const pending = app.project.pendingStates[name];
      ownerRow.appendChild(h('button', {
        type: 'button',
        class: `ccq-owner-tab${isActive ? ' is-active' : ''}`,
        title: `${name} · ${formatGeneration(state.generation)}`,
        onClick: () => {
          app.selectedOwner = name;
          renderActiveTab({ preserveScroll: true });
        },
      },
        h('span', { class: 'ccq-owner-name' }, name),
        h('span', { class: 'ccq-owner-meta' }, `${formatGeneration(state.generation)}${pending ? ' +1' : ''}`)
      ));
    }
    wrapper.appendChild(ownerRow);

    const displayContent = app.stateDrafts[owner] !== undefined
      ? app.stateDrafts[owner]
      : (Number(ownerState.generation) > 0 ? ownerState.content : Core.OWNER_TEMPLATES[owner]);

    const originalContent = Number(ownerState.generation) > 0 ? ownerState.content : Core.OWNER_TEMPLATES[owner];
    const editor = h('textarea', {
      class: 'ccq-textarea ccq-state-editor',
      rows: 16,
      spellcheck: false,
    });
    editor.value = displayContent;
    editor.addEventListener('input', () => {
      if (editor.value === originalContent) delete app.stateDrafts[owner];
      else app.stateDrafts[owner] = editor.value;
      updateDirtyHint();
    });

    const statusHint = h('div', { class: 'ccq-hint' });
    const dirtyHint = h('div', { class: 'ccq-hint ccq-dirty-hint' });
    const updateDirtyHint = () => {
      const hasDraft = app.stateDrafts[owner] !== undefined;
      dirtyHint.textContent = hasDraft ? 'Есть несохранённый черновик в этой сессии.' : '';
      dirtyHint.hidden = !hasDraft;
    };
    statusHint.textContent = Number(ownerState.generation) > 0
      ? `Поколение ${formatGeneration(ownerState.generation)} · обновлено ${formatDateTime(ownerState.updatedAt)}`
      : 'Файл ещё не инициализирован. При сохранении будет создано g000001.';
    updateDirtyHint();

    const saveButton = h('button', {
      type: 'button',
      class: 'ccq-btn ccq-btn-primary',
      onClick: () => {
        const content = editor.value;
        const changed = saveOwnerContent(owner, content);
        delete app.stateDrafts[owner];
        if (changed) {
          updateTabBar();
          updateHeadIndicators();
          showToast(`${owner} сохранён как ${formatGeneration(app.project.owners[owner].generation)}.`);
        } else {
          showToast(`Нет изменений для ${owner}.`);
        }
        renderActiveTab({ preserveScroll: true });
      },
    }, 'Сохранить');

    wrapper.appendChild(h('section', { class: 'ccq-section' },
      h('div', { class: 'ccq-section-head' },
        h('div', null,
          h('div', { class: 'ccq-section-title', style: { marginBottom: '2px' } }, owner),
          h('div', { class: 'ccq-hint' }, Core.OWNER_LABELS[owner] || '')
        ),
        h('span', { class: 'ccq-badge' }, formatGeneration(ownerState.generation))
      ),
      statusHint,
      editor,
      dirtyHint,
      h('div', { class: 'ccq-row ccq-row-between', style: { marginTop: '9px' } },
        h('div', { class: 'ccq-row' },
          saveButton,
          h('button', {
            type: 'button',
            class: 'ccq-btn',
            onClick: () => {
              if (app.stateDrafts[owner] === undefined) {
                showToast('Несохранённого черновика нет.');
                return;
              }
              delete app.stateDrafts[owner];
              renderActiveTab({ preserveScroll: true });
            },
          }, 'Сбросить черновик')
        ),
        h('div', { class: 'ccq-row' },
          h('button', {
            type: 'button',
            class: 'ccq-btn ccq-btn-sm',
            onClick: async () => {
              if (await copyText(editor.value)) showToast(`${owner} скопирован.`);
              else showToast('Не удалось скопировать в буфер.');
            },
          }, 'Копировать'),
          h('button', {
            type: 'button',
            class: 'ccq-btn ccq-btn-sm',
            onClick: () => downloadText(owner, editor.value, 'text/markdown;charset=utf-8'),
          }, 'Скачать')
        )
      ),
      ownerState.history && ownerState.history.length
        ? h('details', { class: 'ccq-details', style: { marginTop: '10px' } },
          h('summary', {}, `История поколений · ${ownerState.history.length}`),
          h('div', { class: 'ccq-details-body' },
            h('div', { class: 'ccq-history-list' }, ownerState.history.slice(0, 12).map((entry, index) => h('div', { class: 'ccq-history-item' },
              h('div', { class: 'ccq-history-meta' },
                h('strong', {}, formatGeneration(entry.generation)),
                h('span', { class: 'ccq-hint' }, formatDateTime(entry.updatedAt)),
                h('span', { class: 'ccq-hint' }, Core.truncate(entry.content.replace(/\s+/g, ' '), 110))
              ),
              h('button', {
                type: 'button',
                class: 'ccq-btn ccq-btn-sm',
                onClick: () => {
                  const changed = saveOwnerContent(owner, entry.content);
                  delete app.stateDrafts[owner];
                  updateTabBar();
                  updateHeadIndicators();
                  renderActiveTab({ preserveScroll: true });
                  showToast(changed
                    ? `${owner}: ${formatGeneration(entry.generation)} восстановлен как ${formatGeneration(app.project.owners[owner].generation)}.`
                    : 'Содержимое совпадает с текущим.');
                },
              }, 'Восстановить')
            )))
          )
        )
        : null
    ));

    const stateBlocks = Core.stateBlocks(app.project.owners);
    wrapper.appendChild(h('section', { class: 'ccq-section' },
      h('div', { class: 'ccq-section-title' }, 'Действия с состоянием'),
      h('div', { class: 'ccq-hint ccq-section-hint' },
        'Состояние можно отправить в чат как контекст или получить его обновления от Qwen через действие «Сохранить Working State» на Пульте.'
      ),
      h('div', { class: 'ccq-row' },
        h('button', {
          type: 'button',
          class: 'ccq-btn',
          onClick: async () => {
            if (!Core.hasSavedState(app.project.owners)) {
              showToast('Сохранённого Working State ещё нет.');
              return;
            }
            if (await copyText(stateBlocks)) showToast('Working State скопирован (блоки cc-state).');
            else showToast('Не удалось скопировать в буфер.');
          },
        }, 'Копировать состояние'),
        h('button', {
          type: 'button',
          class: 'ccq-btn ccq-btn-primary',
          onClick: () => runAction('recover'),
        }, 'Восстановить контекст в чате')
      )
    ));

    return wrapper;
  }

  /* ----------------------------------------------------------------------
   * Tab: Лента
   * -------------------------------------------------------------------- */

  function renderFeedTab() {
    const wrapper = h('div', { class: 'ccq-tab-content' });
    const messages = app.chatLog ? app.chatLog.messages : [];
    const visible = messages.slice(-100).reverse();

    wrapper.appendChild(h('div', { class: 'ccq-callout' },
      h('strong', {}, 'Перехват сообщений через DOM. '),
      'Панель сохраняет исходящие промпты и ответы Qwen в локальный журнал. Сетевые запросы не читаются, ничего не отправляется наружу.'
    ));

    if (!app.settings.capture) {
      wrapper.appendChild(h('div', { class: 'ccq-warning' },
        'Перехват выключен в настройках. Новые сообщения не попадут в ленту.',
        h('button', { type: 'button', class: 'ccq-btn ccq-btn-sm', style: { marginLeft: '8px' }, onClick: () => switchTab('settings') }, 'Настройки')
      ));
    }

    if (!visible.length) {
      wrapper.appendChild(h('div', { class: 'ccq-card ccq-empty' },
        h('div', { class: 'ccq-empty-title' }, 'Пока нет перехваченных сообщений'),
        h('p', { class: 'ccq-hint' }, 'Напишите в чат Qwen или отправьте действие панели. Сообщения появятся здесь с возможностью копирования.')
      ));
      return wrapper;
    }

    for (const message of visible) {
      const isAssistant = message.role === 'assistant';
      const preview = Core.truncate(message.text.replace(/\s+/g, ' ').trim(), 150);
      const textArea = h('pre', { class: 'ccq-pre ccq-feed-text' });
      textArea.textContent = message.text;
      const badge = isAssistant
        ? h('span', { class: 'ccq-badge ccq-badge-assistant' }, 'Qwen')
        : h('span', { class: 'ccq-badge ccq-badge-user' }, 'Вы');
      const status = message.pending
        ? h('span', { class: 'ccq-badge ccq-badge-pending' }, 'отправляется')
        : (isAssistant && !message.done ? h('span', { class: 'ccq-badge ccq-badge-pending' }, 'идёт ответ') : null);

      const details = h('details', { class: `ccq-feed-item ${isAssistant ? 'is-assistant' : 'is-user'}` },
        h('summary', { class: 'ccq-feed-summary' },
          badge,
          status,
          h('span', { class: 'ccq-feed-preview' }, preview),
          h('span', { class: 'ccq-feed-time' }, formatTime(message.ts))
        ),
        h('div', { class: 'ccq-feed-body' },
          textArea,
          h('div', { class: 'ccq-row', style: { marginTop: '8px' } },
            h('button', {
              type: 'button',
              class: 'ccq-btn ccq-btn-sm',
              onClick: async () => {
                if (await copyText(message.text)) showToast('Сообщение скопировано.');
                else showToast('Не удалось скопировать в буфер.');
              },
            }, 'Копировать'),
            h('button', {
              type: 'button',
              class: 'ccq-btn ccq-btn-sm',
              onClick: () => {
                setPromptDraft(app.promptDraft ? `${app.promptDraft}\n\n${message.text}` : message.text);
                switchTab('panel');
                showToast('Сообщение добавлено в редактор промпта.');
              },
            }, '→ В промпт')
          )
        )
      );
      wrapper.appendChild(details);
    }

    return wrapper;
  }

  /* ----------------------------------------------------------------------
   * Tab: Настройки
   * -------------------------------------------------------------------- */

  function settingToggle(key, label, hint, onChange) {
    const input = h('input', {
      type: 'checkbox',
      checked: Boolean(app.settings[key]),
      onChange: (event) => {
        app.settings[key] = event.target.checked;
        saveSettings();
        if (onChange) onChange(event.target.checked);
      },
    });
    return h('label', { class: 'ccq-setting-row' },
      input,
      h('span', { class: 'ccq-setting-text' },
        h('span', { class: 'ccq-setting-label' }, label),
        hint ? h('span', { class: 'ccq-hint' }, hint) : null
      )
    );
  }

  function renderSettingsTab() {
    const wrapper = h('div', { class: 'ccq-tab-content' });

    wrapper.appendChild(h('div', { class: 'ccq-callout' },
      h('strong', {}, `Command Center · Qwen Bridge v${Core.VERSION}. `),
      'Данные и настройки хранятся локально в Violentmonkey. Сетевые запросы к сторонним сервисам не выполняются.'
    ));

    wrapper.appendChild(h('section', { class: 'ccq-section' },
      h('div', { class: 'ccq-section-title' }, 'Отправка и перехват'),
      settingToggle('autoSend', 'Автоотправка промптов из панели', 'Клик по действию сразу отправляет промпт в Qwen. Если выключено, промпт только подготавливается в редакторе.'),
      settingToggle('capture', 'Перехватывать сообщения чата', 'Сохранять в локальную ленту промпты и ответы Qwen. Данные не покидают браузер.', (enabled) => {
        if (enabled) setTimeout(scanMessages, 50);
      }),
      settingToggle('autoParse', 'Извлекать артефакты из ответов', 'Автоматически разбирать cc-task / cc-brief / cc-launch / cc-state и складывать их в «Задачу» и «Память».'),
      settingToggle('autoOpen', 'Открывать панель при загрузке', 'Изменение применяется после перезагрузки страницы.')
    ));

    const scopeSection = h('section', { class: 'ccq-section' },
      h('div', { class: 'ccq-section-title' }, 'Пространство проекта'),
      h('div', { class: 'ccq-hint ccq-section-hint' },
        'Активация оркестратора на /p/<project> автоматически привязывает появившийся чат /c/<chat> к project:<project>. Если активация начата с главной страницы, новый чат становится отдельным пространством chat:<chat>. Другие чаты можно привязать к проекту вручную ниже.'
      )
    );
    const scopeInfo = h('div', { class: 'ccq-kv' });
    scopeInfo.append(
      h('span', { class: 'ccq-kv-key' }, 'projectKey'),
      h('span', { class: 'ccq-kv-val' }, app.scope ? app.scope.projectKey : '—'),
      h('span', { class: 'ccq-kv-key' }, 'chatKey'),
      h('span', { class: 'ccq-kv-val' }, app.scope ? app.scope.chatKey : '—')
    );
    scopeSection.appendChild(scopeInfo);

    if (app.scope && app.scope.chatId) {
      const chatId = app.scope.chatId;
      const mappingInput = h('input', {
        type: 'text',
        class: 'ccq-input',
        value: app.meta.chatProjects[chatId] || '',
        placeholder: 'project:<id из ссылки /p/...> или свой ключ',
        spellcheck: false,
      });
      scopeSection.appendChild(h('div', { class: 'ccq-field' },
        h('span', { class: 'ccq-label' }, `Привязка чата ${shortId(chatId, 12)}`),
        mappingInput
      ));
      scopeSection.appendChild(h('div', { class: 'ccq-row', style: { marginTop: '8px' } },
        h('button', {
          type: 'button',
          class: 'ccq-btn ccq-btn-primary',
          onClick: () => {
            const value = normalizeProjectMapValue(mappingInput.value);
            if (!value) {
              showToast('Введите ключ пространства.');
              return;
            }
            app.meta.chatProjects[chatId] = value;
            saveMeta();
            clearPendingActivationLink();
            reloadScopedData({ forceProject: true });
            showToast(`Чат привязан к пространству ${value}.`);
          },
        }, 'Привязать'),
        h('button', {
          type: 'button',
          class: 'ccq-btn',
          onClick: () => {
            delete app.meta.chatProjects[chatId];
            saveMeta();
            clearPendingActivationLink();
            reloadScopedData({ forceProject: true });
            showToast('Привязка чата снята.');
          },
        }, 'Отвязать')
      ));
    } else {
      scopeSection.appendChild(h('div', { class: 'ccq-hint', style: { marginTop: '8px' } },
        'Откройте чат по ссылке /c/<chat> или проект /p/<project>, чтобы привязать пространство.'
      ));
    }
    wrapper.appendChild(scopeSection);

    const roleTextarea = h('textarea', {
      class: 'ccq-textarea',
      rows: 12,
      spellcheck: false,
    });
    roleTextarea.value = app.roleDraft !== undefined ? app.roleDraft : app.settings.rolePrompt;
    roleTextarea.addEventListener('input', () => {
      app.roleDraft = roleTextarea.value;
    });
    wrapper.appendChild(h('section', { class: 'ccq-section' },
      h('div', { class: 'ccq-section-title' }, 'Роль оркестратора / bootstrap'),
      h('div', { class: 'ccq-hint ccq-section-hint' },
        'Текст подставляется в действие «Активировать оркестратор». Изменения применяются к следующей активации или восстановлению, текущий чат они не переписывают.'
      ),
      roleTextarea,
      h('div', { class: 'ccq-row', style: { marginTop: '8px' } },
        h('button', {
          type: 'button',
          class: 'ccq-btn ccq-btn-primary',
          onClick: () => {
            app.settings.rolePrompt = app.roleDraft !== undefined ? app.roleDraft : app.settings.rolePrompt;
            saveSettings();
            app.roleDraft = app.settings.rolePrompt;
            showToast('Роль оркестратора сохранена.');
          },
        }, 'Сохранить роль'),
        h('button', {
          type: 'button',
          class: 'ccq-btn',
          onClick: () => {
            app.settings.rolePrompt = Core.ROLE_CONTRACT;
            app.roleDraft = Core.ROLE_CONTRACT;
            saveSettings();
            renderActiveTab({ preserveScroll: true });
            showToast('Роль сброшена к стандартной.');
          },
        }, 'Сбросить к стандарту')
      )
    ));

    const fileInput = h('input', {
      type: 'file',
      accept: 'application/json,.json',
      style: { display: 'none' },
      onChange: async (event) => {
        const file = event.target.files && event.target.files[0];
        event.target.value = '';
        if (file) await importBackupFile(file);
      },
    });

    wrapper.appendChild(h('section', { class: 'ccq-section' },
      h('div', { class: 'ccq-section-title' }, 'Данные'),
      h('div', { class: 'ccq-hint ccq-section-hint' },
        'Резервная копия включает настройки, Working State, историю поколений, перехваченные артефакты и журналы чатов, которые есть в хранилище Violentmonkey.'
      ),
      h('div', { class: 'ccq-row' },
        h('button', { type: 'button', class: 'ccq-btn', onClick: exportBackup }, 'Скачать резервную копию'),
        h('button', {
          type: 'button',
          class: 'ccq-btn',
          onClick: () => fileInput.click(),
        }, 'Импортировать копию'),
        fileInput,
        h('button', { type: 'button', class: 'ccq-btn ccq-btn-danger', onClick: resetAllData }, 'Сбросить все данные')
      )
    ));

    wrapper.appendChild(h('div', { class: 'ccq-hint ccq-footer-note' },
      'Горячая клавиша панели: Alt+Q. Команды также доступны в меню Violentmonkey. Селекторы рассчитаны на разметку chat.qwen.ai из примеров; при обновлении сайта возможны корректировки.'
    ));

    return wrapper;
  }

  /* ----------------------------------------------------------------------
   * Backup, reset, scope reload
   * -------------------------------------------------------------------- */

  function exportBackup() {
    try {
      const entries = {};
      for (const key of gmListRawKeys()) {
        if (!key.startsWith(STORAGE_PREFIX)) continue;
        const raw = gmGetRaw(key);
        if (raw != null) entries[key] = raw;
      }
      const backup = {
        format: 'command-center-qwen-backup',
        version: 1,
        exportedAt: new Date().toISOString(),
        entries,
      };
      const name = `command-center-qwen-backup-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')}.json`;
      downloadText(name, JSON.stringify(backup, null, 2), 'application/json;charset=utf-8');
      showToast('Резервная копия скачана.');
    } catch (error) {
      console.warn('[Command Center][Qwen] Export failed.', error);
      showToast('Не удалось создать резервную копию.');
    }
  }

  async function importBackupFile(file) {
    let backup;
    try {
      const text = await file.text();
      backup = JSON.parse(text);
    } catch (_) {
      showToast('Не удалось прочитать JSON резервной копии.');
      return;
    }
    if (!backup || backup.format !== 'command-center-qwen-backup' || !backup.entries || typeof backup.entries !== 'object') {
      showToast('Файл не похож на резервную копию Command Center.');
      return;
    }
    if (!window.confirm('Импорт заменит все локальные данные Command Center в этом браузере. Продолжить?')) return;
    try {
      for (const key of gmListRawKeys()) {
        if (key.startsWith(STORAGE_PREFIX)) gmDeleteRaw(key);
      }
      for (const [key, value] of Object.entries(backup.entries)) {
        if (typeof key !== 'string' || !key.startsWith(STORAGE_PREFIX)) continue;
        if (typeof value !== 'string') continue;
        gmSetRaw(key, value);
      }
      resetRuntimeFromStorage();
      showToast('Резервная копия импортирована.');
    } catch (error) {
      console.warn('[Command Center][Qwen] Import failed.', error);
      showToast('Ошибка импорта резервной копии.');
    }
  }

  function resetAllData() {
    if (!window.confirm('Удалить все локальные данные Command Center: настройки, состояние, артефакты и журналы чатов?')) return;
    for (const key of gmListRawKeys()) {
      if (key.startsWith(STORAGE_PREFIX)) gmDeleteRaw(key);
    }
    resetRuntimeFromStorage();
    showToast('Локальные данные Command Center сброшены.');
  }

  function resetRuntimeFromStorage() {
    if (app.chatSaveTimer) {
      clearTimeout(app.chatSaveTimer);
      app.chatSaveTimer = null;
    }
    if (app.projectSaveTimer) {
      clearTimeout(app.projectSaveTimer);
      app.projectSaveTimer = null;
    }
    for (const live of app.live.values()) {
      if (live.timer) clearTimeout(live.timer);
    }
    app.live.clear();
    app.elementIds = new WeakMap();
    clearPendingActivationLink();
    app.currentStage = '';
    app.settings = loadSettings();
    app.meta = loadMeta();
    app.scope = null;
    app.project = null;
    app.chatLog = null;
    app.roleDraft = undefined;
    app.promptDraft = '';
    app.promptComment = '';
    app.manualDraft = defaultManualDraft();
    app.stateDrafts = {};
    app.selectedOwner = Core.OWNERS[0];
    const next = resolveScope();
    loadScopeIntoRuntime(next);
    switchTab(app.activeTab || 'panel');
    if (app.panelOpen) renderActiveTab();
  }

  function loadScopeIntoRuntime(scope) {
    app.scope = scope;
    app.project = loadProject(scope.projectKey);
    app.chatLog = loadChatLog(scope.chatKey);
    app.currentStage = app.chatLog.currentStage || '';
    app.stateDrafts = {};
    app.selectedOwner = Core.OWNERS[0];
  }

  function reloadScopedData(options) {
    const opts = options || {};
    const next = resolveScope();
    const changed = scopeChanged(app.scope, next);
    const forceProject = Boolean(opts.forceProject);
    if (!changed && !forceProject) return;
    if (app.scope) {
      finalizeAllLiveAssistants();
      saveChatNow();
      saveProjectNow();
    }
    const projectChanged = !app.scope || app.scope.projectKey !== next.projectKey || forceProject;
    const chatChanged = !app.scope || app.scope.chatKey !== next.chatKey;
    if (projectChanged) {
      app.project = loadProject(next.projectKey);
      app.stateDrafts = {};
      app.selectedOwner = Core.OWNERS[0];
    }
    if (chatChanged) {
      app.chatLog = loadChatLog(next.chatKey);
      app.currentStage = app.chatLog.currentStage || '';
      app.elementIds = new WeakMap();
    }
    app.scope = next;
    updateTabBar();
    updateHeadIndicators();
    renderActiveTab({ preserveScroll: Boolean(app.bodyEl) });
    scheduleScan(50);
  }

  /* ----------------------------------------------------------------------
   * Route tracking / scanning / observers
   * -------------------------------------------------------------------- */

  function checkRouteAndHost() {
    if (!app.host) return;
    if (!app.host.isConnected && document.body) document.body.appendChild(app.host);
    const binding = consumePendingActivationLink();
    const next = resolveScope();
    if (binding) {
      reloadScopedData({ forceProject: false });
      notifyActivationBinding(binding);
    } else if (scopeChanged(app.scope, next)) {
      reloadScopedData({ forceProject: false });
    }
  }

  function scheduleScan(delayMs) {
    if (app.scanTimer) return;
    app.scanTimer = setTimeout(() => {
      app.scanTimer = null;
      checkRouteAndHost();
      if (app.settings.capture) scanMessages();
    }, delayMs == null ? 220 : delayMs);
  }

  function attachObservers() {
    const observer = new MutationObserver(() => scheduleScan(180));
    try {
      observer.observe(document.documentElement || document.body, {
        childList: true,
        subtree: true,
        characterData: true,
      });
    } catch (error) {
      console.warn('[Command Center][Qwen] MutationObserver failed.', error);
    }

    document.addEventListener('keydown', (event) => {
      if (event.repeat) return;
      if (event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey && (event.code === 'KeyQ' || event.key.toLowerCase() === 'q')) {
        event.preventDefault();
        event.stopPropagation();
        togglePanel();
      }
    }, true);

    window.addEventListener('pagehide', () => {
      try { flushAllSaves(); } catch (_) {}
    });

    // Intercept manual prompts at the composer before they are sent. Programmatic
    // panel sends are untrusted and are handled by sendPromptToChat itself.
    document.addEventListener('keydown', (event) => {
      if (!event.isTrusted || event.repeat) return;
      if (event.key !== 'Enter' || event.shiftKey || event.isComposing) return;
      const composer = findComposer();
      if (!composer || composer.tagName !== 'TEXTAREA') return;
      if (!(event.target === composer || composer.contains(event.target))) return;
      queueManualOutbound(composer);
    }, true);

    document.addEventListener('click', (event) => {
      if (!event.isTrusted || event.button !== 0) return;
      const composer = findComposer();
      if (!composer) return;
      const root = composerRoot(composer);
      if (!root.contains(event.target)) return;
      const sendButton = findSendButton(composer);
      if (!sendButton) return;
      if (!(sendButton === event.target || sendButton.contains(event.target))) return;
      queueManualOutbound(composer);
    }, true);

    setInterval(() => {
      checkRouteAndHost();
      if (app.settings.capture) scanMessages();
    }, 1800);
  }

  function registerMenuCommands() {
    if (typeof GM_registerMenuCommand !== 'function') return;
    try {
      GM_registerMenuCommand('Command Center: открыть/закрыть панель', togglePanel);
      GM_registerMenuCommand('Command Center: открыть вкладку «Задача»', () => {
        setPanelOpen(true);
        switchTab('task');
      });
      GM_registerMenuCommand('Command Center: открыть вкладку «Память»', () => {
        setPanelOpen(true);
        switchTab('memory');
      });
      GM_registerMenuCommand('Command Center: активировать роль в чате', () => {
        setPanelOpen(true);
        switchTab('panel');
        runAction('bootstrap');
      });
    } catch (error) {
      console.warn('[Command Center][Qwen] Menu registration failed.', error);
    }
  }

  /* ----------------------------------------------------------------------
   * Init
   * -------------------------------------------------------------------- */

  function init() {
    if (!document.body) {
      setTimeout(init, 250);
      return;
    }
    if (document.getElementById(HOST_ID)) return;

    app.settings = loadSettings();
    app.meta = loadMeta();
    app.manualDraft = defaultManualDraft();
    const initialActivationBinding = consumePendingActivationLink();
    const initialScope = resolveScope();
    loadScopeIntoRuntime(initialScope);

    buildShell();
    registerMenuCommands();
    attachObservers();

    renderTabBar();
    renderActiveTab();
    setPanelOpen(Boolean(app.settings.autoOpen));
    updateHeadIndicators();
    if (initialActivationBinding) notifyActivationBinding(initialActivationBinding);
    scheduleScan(60);
  }

  /* ----------------------------------------------------------------------
   * CSS (shadow DOM isolated)
   * -------------------------------------------------------------------- */

  const CSS_TEXT = `
    :host { all: initial; }
    .ccq-panel, .ccq-launcher, .ccq-toast {
      font-family: "Segoe UI", system-ui, -apple-system, BlinkMacSystemFont, Arial, sans-serif;
      font-size: 12.5px;
      line-height: 1.45;
      color: #e8eef7;
      -webkit-font-smoothing: antialiased;
      box-sizing: border-box;
      pointer-events: auto;
    }
    .ccq-panel *, .ccq-launcher *, .ccq-toast * { box-sizing: border-box; }
    .ccq-panel button, .ccq-panel input, .ccq-panel textarea, .ccq-panel select, .ccq-toast button {
      font: inherit;
      color: inherit;
    }
    .ccq-panel {
      position: fixed; top: 0; right: 0; z-index: 2147483001;
      width: min(470px, 100vw); height: 100vh;
      display: flex; flex-direction: column;
      background: #0f1722;
      border-left: 1px solid #2b3d52;
      box-shadow: -18px 0 48px rgba(0, 0, 0, .42);
    }
    .ccq-launcher {
      position: fixed; right: 16px; bottom: 96px; z-index: 2147483001;
      width: 48px; height: 48px; padding: 0;
      display: flex; align-items: center; justify-content: center;
      border: 1px solid #5c8fbe; border-radius: 50%;
      background: linear-gradient(145deg, #1c3a57, #122333);
      color: #dcecff; font-weight: 700; font-size: 13px; letter-spacing: .03em;
      box-shadow: 0 8px 26px rgba(0, 0, 0, .45), 0 0 0 3px rgba(117, 178, 240, .12);
      cursor: pointer; transition: transform .15s ease, box-shadow .15s ease;
      pointer-events: auto;
    }
    .ccq-launcher:hover { transform: translateY(-1px); box-shadow: 0 10px 30px rgba(0, 0, 0, .5), 0 0 0 4px rgba(117, 178, 240, .18); }
    .ccq-launcher.has-indicator::after {
      content: ""; position: absolute; top: 4px; right: 4px; width: 8px; height: 8px;
      background: #e6bb62; border: 1px solid #0f1722; border-radius: 50%;
    }
    .ccq-panel::-webkit-scrollbar, .ccq-body::-webkit-scrollbar, .ccq-textarea::-webkit-scrollbar, .ccq-pre::-webkit-scrollbar { width: 9px; height: 9px; }
    .ccq-body::-webkit-scrollbar-thumb, .ccq-textarea::-webkit-scrollbar-thumb, .ccq-pre::-webkit-scrollbar-thumb { background: #2c4259; border-radius: 8px; }
    .ccq-head { display: flex; align-items: center; gap: 10px; padding: 12px 14px 10px; border-bottom: 1px solid #223247; flex: 0 0 auto; }
    .ccq-brand { display: flex; align-items: center; gap: 10px; min-width: 0; flex: 1; }
    .ccq-logo {
      width: 38px; height: 38px; border-radius: 11px; flex: 0 0 auto;
      display: flex; align-items: center; justify-content: center;
      background: radial-gradient(circle at 30% 25%, #24415e, #101a27 75%);
      border: 1px solid #3c5f85; color: #b9dbff; font-weight: 800; font-size: 12px; letter-spacing: .04em;
      box-shadow: inset 0 0 0 1px rgba(255,255,255,.04);
    }
    .ccq-brand-text { min-width: 0; }
    .ccq-brand-title { font-size: 14px; font-weight: 700; color: #f3f7fc; letter-spacing: .01em; }
    .ccq-brand-sub { font-size: 10.5px; color: #91a5ba; margin-top: 1px; }
    .ccq-scope { font-size: 10.5px; color: #6e859d; margin-top: 3px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; max-width: 300px; }
    .ccq-stage-line { font-size: 10.5px; color: #d7b56d; margin-top: 2px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; max-width: 300px; }
    .ccq-stage-line::before { content: ""; display: inline-block; width: 5px; height: 5px; border-radius: 50%; background: #e6bb62; margin-right: 5px; vertical-align: 1px; }
    .ccq-stage-line[hidden] { display: none !important; }
    .ccq-head-actions { display: flex; align-items: center; gap: 8px; flex: 0 0 auto; }
    .ccq-live { display: inline-flex; align-items: center; gap: 5px; font-size: 10.5px; color: #9fd8b8; white-space: nowrap; }
    .ccq-live[hidden] { display: none !important; }
    .ccq-live-dot { width: 6px; height: 6px; border-radius: 50%; background: #6ec7a0; box-shadow: 0 0 0 3px rgba(110,199,160,.15); animation: ccq-pulse 1.4s ease-in-out infinite; }
    @keyframes ccq-pulse { 0%, 100% { opacity: .45; } 50% { opacity: 1; } }
    .ccq-icon-btn {
      width: 28px; height: 28px; border: 1px solid #2e4259; border-radius: 8px;
      background: #142131; color: #aabdd1; font-size: 18px; line-height: 1;
      cursor: pointer; display: inline-flex; align-items: center; justify-content: center;
    }
    .ccq-icon-btn:hover { color: #fff; border-color: #4e7399; }
    .ccq-tabs { display: flex; gap: 2px; padding: 0 8px; border-bottom: 1px solid #223247; overflow-x: auto; flex: 0 0 auto; scrollbar-width: none; }
    .ccq-tabs::-webkit-scrollbar { display: none; }
    .ccq-tab {
      position: relative; border: 0; border-bottom: 2px solid transparent; background: transparent;
      color: #93a6ba; padding: 10px 11px 9px; cursor: pointer; white-space: nowrap;
      font-size: 12px; border-radius: 8px 8px 0 0;
    }
    .ccq-tab:hover { color: #dbe8f7; background: rgba(117,178,240,.06); }
    .ccq-tab.is-active { color: #f3f8ff; background: rgba(117,178,240,.10); border-bottom-color: #75b2f0; }
    .ccq-tab-badge { display: inline-block; margin-left: 5px; font-size: 9px; color: #e6bb62; vertical-align: 1px; }
    .ccq-tab-badge-number { min-width: 15px; padding: 0 4px; border-radius: 8px; background: #3b3018; color: #f0d18d; font-size: 9.5px; line-height: 15px; text-align: center; }
    .ccq-body { flex: 1 1 auto; min-height: 0; overflow-y: auto; overscroll-behavior: contain; padding: 14px 14px 26px; }
    .ccq-tab-content { display: flex; flex-direction: column; gap: 12px; }
    .ccq-callout {
      background: rgba(117,178,240,.07); border: 1px solid rgba(117,178,240,.2);
      color: #a9c3dc; border-radius: 10px; padding: 9px 11px; font-size: 11.5px; line-height: 1.55;
    }
    .ccq-callout strong { color: #dcecff; font-weight: 600; }
    .ccq-callout-gold { background: rgba(230,187,98,.06); border-color: rgba(230,187,98,.2); color: #cbb88e; }
    .ccq-callout-gold strong { color: #f4dfad; }
    .ccq-section { margin: 0; }
    .ccq-section-title { display: flex; align-items: center; gap: 7px; margin: 0 0 7px; color: #9eb0c4; font-size: 10.5px; font-weight: 600; letter-spacing: .07em; text-transform: uppercase; }
    .ccq-section-hint { margin-bottom: 8px; }
    .ccq-section-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 10px; }
    .ccq-hint { color: #8498ad; font-size: 11px; line-height: 1.5; }
    .ccq-muted { color: #7e93a9; font-size: 10.5px; }
    .ccq-dock { background: #111c29; border: 1px solid #25384d; border-radius: 12px; padding: 11px; }
    .ccq-label { display: block; color: #8ea2b8; font-size: 10.5px; margin: 0 0 4px; }
    .ccq-input, .ccq-textarea, .ccq-select {
      width: 100%; background: #0b131d; color: #e7eef8;
      border: 1px solid #2a3d54; border-radius: 8px; padding: 8px 10px;
      font-size: 12px; line-height: 1.5; outline: none; transition: border-color .15s ease, box-shadow .15s ease;
    }
    .ccq-textarea { resize: vertical; min-height: 60px; display: block; }
    .ccq-select { appearance: auto; }
    .ccq-input:focus, .ccq-textarea:focus, .ccq-select:focus { border-color: #75b2f0; box-shadow: 0 0 0 2px rgba(117,178,240,.14); }
    .ccq-textarea[readonly] { color: #c8d7e7; }
    .ccq-artifact-content { font-family: "Cascadia Mono", "SFMono-Regular", Consolas, "Liberation Mono", monospace; font-size: 11px; line-height: 1.55; }
    .ccq-prompt-editor { font-family: "Cascadia Mono", "SFMono-Regular", Consolas, "Liberation Mono", monospace; font-size: 11px; line-height: 1.5; }
    .ccq-row { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
    .ccq-row-between { justify-content: space-between; }
    .ccq-row-end { justify-content: flex-end; }
    .ccq-prompt-meta { margin-top: 8px; }
    .ccq-check-inline { gap: 8px; }
    .ccq-check { display: inline-flex; align-items: center; gap: 5px; color: #a5b7c9; font-size: 11px; cursor: pointer; }
    .ccq-check input { accent-color: #75b2f0; margin: 0; }
    .ccq-btn {
      display: inline-flex; align-items: center; justify-content: center; gap: 6px;
      min-height: 30px; padding: 6px 11px; border-radius: 8px;
      border: 1px solid #30455e; background: #152334; color: #d6e4f3;
      cursor: pointer; font-size: 11.5px; font-weight: 500; white-space: nowrap;
      transition: background .12s ease, border-color .12s ease, color .12s ease;
    }
    .ccq-btn:hover { background: #1d3046; border-color: #45688d; color: #fff; }
    .ccq-btn-primary { background: #234d77; border-color: #3d76ad; color: #f4f9ff; }
    .ccq-btn-primary:hover { background: #2b5d8e; border-color: #5a95cf; }
    .ccq-btn-gold { background: #3d3119; border-color: #786031; color: #f1d99f; }
    .ccq-btn-gold:hover { background: #4a3b1e; border-color: #a08345; }
    .ccq-btn-danger { background: #3d1f26; border-color: #713946; color: #f2c0ca; }
    .ccq-btn-danger:hover { background: #4b252e; border-color: #964c5d; }
    .ccq-btn-sm { min-height: 25px; padding: 3px 8px; font-size: 10.5px; border-radius: 7px; }
    .ccq-row .ccq-btn { flex: 0 0 auto; }
    .ccq-actions-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(205px, 1fr)); gap: 8px; }
    .ccq-group-hint { margin-bottom: 8px; }
    .ccq-action {
      display: flex; flex-direction: column; align-items: flex-start; gap: 4px;
      text-align: left; background: #121e2c; border: 1px solid #263a51; border-radius: 10px;
      padding: 9px 10px; cursor: pointer; transition: border-color .15s ease, background .15s ease, transform .12s ease;
      color: #dbe7f5;
    }
    .ccq-action:hover { border-color: #5480ab; background: #17283a; transform: translateY(-1px); }
    .ccq-action-title { font-size: 12px; font-weight: 600; color: #e5effa; }
    .ccq-action-desc { font-size: 10.5px; line-height: 1.45; color: #8da1b6; }
    .ccq-action-tag { margin-top: 2px; font-size: 9.5px; color: #e0c07c; }
    .ccq-action-tag-warn { color: #d19a9c; }
    .ccq-action[data-group="handoff"] { border-color: #4d3e20; }
    .ccq-action[data-group="handoff"]:hover { border-color: #8f7336; }
    .ccq-action[data-group="return"] { border-color: #4a2b33; }
    .ccq-action[data-group="return"]:hover { border-color: #8d4d5b; }
    .ccq-action[data-group="memory"] { border-color: #3a3047; }
    .ccq-action[data-group="memory"]:hover { border-color: #7d669b; }
    .ccq-dot { width: 6px; height: 6px; border-radius: 50%; display: inline-block; }
    .ccq-dot-start { background: #75b2f0; } .ccq-dot-stage { background: #6ec7a0; } .ccq-dot-handoff { background: #e6bb62; }
    .ccq-dot-return { background: #ed9bae; } .ccq-dot-memory { background: #b6a0e5; }
    .ccq-card { background: #111d2b; border: 1px solid #263a50; border-radius: 11px; padding: 10px; }
    .ccq-card-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; margin-bottom: 7px; }
    .ccq-card-title { font-size: 12px; font-weight: 600; color: #e2ecf7; }
    .ccq-card-actions { display: flex; gap: 6px; flex-wrap: wrap; justify-content: flex-end; }
    .ccq-artifact-task { border-color: #524323; }
    .ccq-artifact-brief { border-color: #3c4d63; }
    .ccq-artifact-launch { border-color: #3d5a48; }
    .ccq-artifact .ccq-path-input { margin-bottom: 2px; }
    .ccq-empty { text-align: center; padding: 18px 14px; }
    .ccq-empty-title { font-weight: 600; color: #d4e2f1; margin-bottom: 5px; }
    .ccq-empty .ccq-hint { margin-bottom: 10px; }
    .ccq-warning { background: rgba(200, 80, 95, .08); border: 1px solid rgba(200, 80, 95, .35); color: #efc0c7; border-radius: 9px; padding: 8px 10px; font-size: 11px; line-height: 1.5; }
    .ccq-details { background: #101b28; border: 1px solid #24374c; border-radius: 10px; overflow: hidden; }
    .ccq-details > summary { cursor: pointer; padding: 9px 11px; color: #b8c9da; font-size: 11.5px; user-select: none; list-style: none; }
    .ccq-details > summary::-webkit-details-marker { display: none; }
    .ccq-details > summary::before { content: "▸"; display: inline-block; width: 14px; color: #6f8aa3; }
    .ccq-details[open] > summary::before { content: "▾"; }
    .ccq-details-body { padding: 0 11px 11px; }
    .ccq-details-body > .ccq-textarea { margin-top: 2px; }
    .ccq-pre { margin: 0; max-height: 260px; overflow: auto; white-space: pre-wrap; overflow-wrap: anywhere; background: #0a1119; border: 1px solid #223347; border-radius: 8px; padding: 8px; font-family: "Cascadia Mono", "SFMono-Regular", Consolas, "Liberation Mono", monospace; font-size: 10.5px; line-height: 1.5; color: #cbdbea; }
    .ccq-form-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 9px; margin-bottom: 9px; }
    .ccq-field { display: block; margin-bottom: 8px; }
    .ccq-field-hint { display: block; margin-top: 3px; }
    .ccq-manual-builder .ccq-details-body { padding-top: 4px; }
    .ccq-brief-fields { padding: 9px; border: 1px dashed #354a61; border-radius: 9px; margin-top: 4px; }
    .ccq-brief-fields .ccq-field:last-child { margin-bottom: 0; }
    .ccq-owner-tabs { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 6px; }
    .ccq-owner-tab { min-width: 0; display: flex; flex-direction: column; align-items: flex-start; gap: 2px; padding: 7px 9px; border: 1px solid #2b3f55; background: #111d2b; color: #9eb1c5; border-radius: 9px; cursor: pointer; }
    .ccq-owner-tab:hover { border-color: #4b6b8e; color: #dce9f7; }
    .ccq-owner-tab.is-active { border-color: #75b2f0; background: #182a3d; color: #f1f7ff; box-shadow: 0 0 0 1px rgba(117,178,240,.18); }
    .ccq-owner-name { font-size: 10.5px; font-weight: 600; }
    .ccq-owner-meta { font-size: 9.5px; color: #8095aa; }
    .ccq-badge { display: inline-flex; align-items: center; justify-content: center; min-height: 18px; padding: 1px 7px; border-radius: 999px; font-size: 9.5px; white-space: nowrap; border: 1px solid #31475f; background: #142231; color: #a9bdd2; }
    .ccq-badge-user { border-color: #365e8b; color: #a6cdf6; background: #15273a; }
    .ccq-badge-assistant { border-color: #356350; color: #9dd9bb; background: #10271f; }
    .ccq-badge-pending { border-color: #6e5a2f; color: #e7c987; background: #2d2617; }
    .ccq-state-editor { margin-top: 3px; font-family: "Cascadia Mono", "SFMono-Regular", Consolas, "Liberation Mono", monospace; font-size: 11px; line-height: 1.55; }
    .ccq-dirty-hint { color: #d7b56d; margin-top: 5px; }
    .ccq-dirty-hint[hidden] { display: none !important; }
    .ccq-history-list { display: flex; flex-direction: column; gap: 6px; max-height: 300px; overflow-y: auto; }
    .ccq-history-item { display: flex; align-items: center; justify-content: space-between; gap: 8px; padding: 7px 8px; background: #0c1520; border: 1px solid #213245; border-radius: 8px; }
    .ccq-history-meta { display: flex; flex-direction: column; gap: 2px; min-width: 0; }
    .ccq-history-meta .ccq-hint { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; max-width: 270px; }
    .ccq-feed-item { background: #101b28; border: 1px solid #24374c; border-radius: 10px; overflow: hidden; }
    .ccq-feed-item.is-user { border-left: 2px solid #3e6d9c; }
    .ccq-feed-item.is-assistant { border-left: 2px solid #37725b; }
    .ccq-feed-summary { display: flex; align-items: center; gap: 7px; padding: 8px 10px; cursor: pointer; list-style: none; }
    .ccq-feed-summary::-webkit-details-marker { display: none; }
    .ccq-feed-preview { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: #a6b8ca; font-size: 11px; }
    .ccq-feed-time { color: #6f849a; font-size: 10px; flex: 0 0 auto; }
    .ccq-feed-body { padding: 0 10px 10px; border-top: 1px solid #203044; padding-top: 8px; }
    .ccq-feed-text { max-height: 380px; }
    .ccq-pending { border-color: #4a3e22; }
    .ccq-pending .ccq-card-title { color: #f0db9e; }
    .ccq-pending-details { margin-top: 7px; }
    .ccq-setting-row { display: flex; align-items: flex-start; gap: 8px; padding: 7px 0; border-bottom: 1px solid #1c2b3c; cursor: pointer; }
    .ccq-setting-row:last-child { border-bottom: 0; }
    .ccq-setting-row input { margin: 2px 0 0; accent-color: #75b2f0; }
    .ccq-setting-text { display: flex; flex-direction: column; gap: 2px; }
    .ccq-setting-label { color: #d4e2f1; font-size: 11.5px; }
    .ccq-kv { display: grid; grid-template-columns: 80px minmax(0, 1fr); gap: 4px 8px; background: #0c1520; border: 1px solid #223448; border-radius: 8px; padding: 8px; font-size: 10.5px; }
    .ccq-kv-key { color: #7f96ac; }
    .ccq-kv-val { color: #c2d3e5; overflow-wrap: anywhere; font-family: "Cascadia Mono", "SFMono-Regular", Consolas, monospace; }
    .ccq-error { border-color: #7a3c4a; color: #efc0c7; }
    .ccq-footer-note { padding-top: 2px; }
    .ccq-toast {
      position: fixed; right: 16px; bottom: 24px; left: auto; transform: none;
      z-index: 2147483002; max-width: min(440px, calc(100vw - 30px));
      display: flex; flex-wrap: wrap; align-items: center; gap: 10px;
      background: #102132; border: 1px solid #3a5f84; border-radius: 10px;
      padding: 9px 12px; color: #dceafa; box-shadow: 0 12px 34px rgba(0,0,0,.45);
      font-size: 11.5px;
    }
    .ccq-toast[hidden] { display: none !important; }
    .ccq-toast-text { overflow-wrap: anywhere; flex: 1 1 170px; min-width: 0; }
    .ccq-toast .ccq-btn { flex: 0 0 auto; }
    @media (max-width: 560px) {
      .ccq-panel { width: 100vw; }
      .ccq-form-grid { grid-template-columns: 1fr; }
      .ccq-brand-title { font-size: 13px; }
    }
  `;

  const app = {
    settings: loadSettings(),
    meta: loadMeta(),
    scope: null,
    project: null,
    chatLog: null,
    currentStage: '',
    pendingActivationLinkMemory: null,
    activeTab: 'panel',
    selectedOwner: Core.OWNERS[0],
    stateDrafts: {},
    promptDraft: '',
    promptComment: '',
    roleDraft: undefined,
    manualDraft: defaultManualDraft(),
    panelOpen: false,
    sending: false,
    lastSendAt: 0,
    autoId: 0,
    elementIds: new WeakMap(),
    live: new Map(),
    scanTimer: null,
    chatSaveTimer: null,
    projectSaveTimer: null,
    toastTimer: null,
    lastSendMethod: '',
    host: null,
    shadow: null,
    panel: null,
    launcher: null,
    toastEl: null,
    scopeEl: null,
    stageEl: null,
    liveEl: null,
    liveLabel: null,
    tabsEl: null,
    bodyEl: null,
    promptEditorEl: null,
    promptCountEl: null,
    promptCommentEl: null,
  };

  init();
})();
