import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { existsSync, mkdirSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
let chromium;
try {
  ({ chromium } = require('playwright'));
} catch (error) {
  console.error('Playwright is not available. Install it or set NODE_PATH, then re-run: node tests/smoke.mjs');
  console.error(String(error && error.message || error));
  process.exit(2);
}

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const html = await readFile(resolve(root, 'tests/mock-qwen.html'), 'utf8');
const userscript = resolve(root, 'qwen-command-center.user.js');
const screenshotDir = resolve(root, 'tests/artifacts');
mkdirSync(screenshotDir, { recursive: true });

const CHAT_ID = '4f184bd7-deb4-40bc-b844-c350bce27031';
const CHAT_KEY = `chat:${CHAT_ID}`;
const projectStorage = `ccq:v1:project:${encodeURIComponent(CHAT_KEY)}`;
const chatStorage = `ccq:v1:chat:${encodeURIComponent(CHAT_KEY)}`;

const server = createServer((request, response) => {
  const pathname = request.url ? new URL(request.url, 'http://127.0.0.1').pathname : '';
  if (pathname === '/favicon.ico') {
    response.writeHead(204);
    response.end();
    return;
  }
  if (pathname === '/' || pathname.startsWith('/c/') || pathname.startsWith('/p/')) {
    response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    response.end(html);
    return;
  }
  response.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
  response.end('not found');
});
await new Promise((resolveListen) => server.listen(0, '127.0.0.1', resolveListen));
const port = server.address().port;
const url = `http://127.0.0.1:${port}/c/${CHAT_ID}`;

const chromeCandidates = [
  process.env.CHROME_PATH,
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
].filter(Boolean);
const executablePath = chromeCandidates.find((candidate) => existsSync(candidate));

const browser = await chromium.launch({
  headless: true,
  executablePath,
  args: ['--no-sandbox', '--disable-dev-shm-usage'],
});
const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
const page = await context.newPage();
const pageErrors = [];
page.on('pageerror', (error) => pageErrors.push(String(error && error.stack || error)));
page.on('console', (message) => {
  if (message.type() === 'error') pageErrors.push(`console: ${message.text()}`);
});

const gmShim = () => {
  window.GM_getValue = (key, fallback) => {
    const value = localStorage.getItem(key);
    return value === null ? fallback : value;
  };
  window.GM_setValue = (key, value) => {
    localStorage.setItem(key, String(value));
  };
  window.GM_deleteValue = (key) => {
    localStorage.removeItem(key);
  };
  window.GM_listValues = () => {
    const keys = [];
    for (let index = 0; index < localStorage.length; index += 1) {
      const key = localStorage.key(index);
      if (key !== null) keys.push(key);
    }
    return keys;
  };
  window.GM_setClipboard = (text) => {
    window.__ccqClipboard = String(text);
  };
  window.GM_registerMenuCommand = (label, callback) => {
    window.__ccqMenus = window.__ccqMenus || [];
    window.__ccqMenus.push([label, callback]);
  };
};
await context.addInitScript(gmShim);

function assert(condition, message) {
  if (!condition) throw new Error(`Assertion failed: ${message}`);
}

async function shadowEval(fn, arg) {
  return page.evaluate(({ fnSource, argValue }) => {
    const host = document.getElementById('ccq-host');
    const root = host && host.shadowRoot;
    if (!root) throw new Error('Command Center shadow root not found');
    const fn = new Function('root', 'arg', `return (${fnSource})(root, arg);`);
    return fn(root, argValue);
  }, { fnSource: fn.toString(), argValue: arg });
}

async function clickAction(text) {
  await shadowEval((root, wanted) => {
    const button = Array.from(root.querySelectorAll('button.ccq-action'))
      .find((node) => node.textContent.includes(wanted));
    if (!button) throw new Error(`Action not found: ${wanted}`);
    button.click();
    return true;
  }, text);
}

async function clickTab(text) {
  await shadowEval((root, wanted) => {
    const button = Array.from(root.querySelectorAll('button.ccq-tab'))
      .find((node) => node.textContent.includes(wanted));
    if (!button) throw new Error(`Tab not found: ${wanted}`);
    button.click();
    return true;
  }, text);
}

async function readStorage(key) {
  return page.evaluate((storageKey) => {
    const raw = localStorage.getItem(storageKey);
    return raw ? JSON.parse(raw) : null;
  }, key);
}

async function waitFor(fn, label, timeout = 15000) {
  const started = Date.now();
  while (Date.now() - started < timeout) {
    const value = await fn();
    if (value) return value;
    await new Promise((resolveWait) => setTimeout(resolveWait, 120));
  }
  throw new Error(`Timed out waiting for: ${label}`);
}

async function runScopeScenario({ label, startPath, chatId, expectedProjectKey }) {
  const scopeContext = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
  const scopePage = await scopeContext.newPage();
  const errors = [];
  scopePage.on('pageerror', (error) => errors.push(String(error && error.stack || error)));
  scopePage.on('console', (message) => {
    if (message.type() === 'error') errors.push(`console: ${message.text()}`);
  });
  try {
    await scopeContext.addInitScript(gmShim);
    await scopePage.goto(`http://127.0.0.1:${port}${startPath}`, { waitUntil: 'domcontentloaded' });
    await scopePage.evaluate(() => window.__mock.clearMessages());
    await scopePage.evaluate((id) => window.__mock.setChatId(id), chatId);
    await scopePage.addScriptTag({ path: userscript });
    await scopePage.waitForFunction(() => {
      const host = document.getElementById('ccq-host');
      return Boolean(host && host.shadowRoot && host.shadowRoot.querySelector('.ccq-panel'));
    }, null, { timeout: 10000 });

    if (startPath.startsWith('/p/')) {
      await scopePage.waitForFunction((expected) => {
        const root = document.getElementById('ccq-host').shadowRoot;
        const scope = root.querySelector('.ccq-scope');
        return Boolean(scope && scope.title.includes(`projectKey: ${expected}`));
      }, expectedProjectKey, { timeout: 10000 });
    }

    await scopePage.evaluate(() => {
      const root = document.getElementById('ccq-host').shadowRoot;
      const button = Array.from(root.querySelectorAll('button.ccq-action'))
        .find((node) => node.textContent.includes('Активировать оркестратор'));
      if (!button) throw new Error('Activation action not found');
      button.click();
    });
    await scopePage.waitForFunction(() => window.__mock.sent.length === 1, null, { timeout: 10000 });

    // Emulate Qwen navigating from the start page to the freshly created chat.
    await scopePage.evaluate((id) => history.pushState({}, '', `/c/${id}`), chatId);

    await scopePage.waitForFunction(({ key, id, expected }) => {
      const raw = localStorage.getItem(key);
      if (!raw) return false;
      const meta = JSON.parse(raw);
      return Boolean(meta && meta.chatProjects && meta.chatProjects[id] === expected);
    }, { key: 'ccq:v1:meta', id: chatId, expected: expectedProjectKey }, { timeout: 10000 });
    await scopePage.waitForFunction((expected) => {
      const root = document.getElementById('ccq-host').shadowRoot;
      const scope = root.querySelector('.ccq-scope');
      return Boolean(scope && scope.title.includes(`projectKey: ${expected}`));
    }, expectedProjectKey, { timeout: 10000 });
    await scopePage.waitForFunction(() => {
      const root = document.getElementById('ccq-host').shadowRoot;
      const stage = root.querySelector('.ccq-stage-line');
      return Boolean(stage && stage.textContent.includes('Активация оркестратора'));
    }, null, { timeout: 10000 });
    await scopePage.waitForFunction(() => {
      const messages = Array.from(document.querySelectorAll('.qwen-chat-message-assistant'));
      const activation = messages.find((message) => message.textContent.includes('Активация принята'));
      const badge = activation && activation.querySelector('.message-hoc-container [data-ccq-stage-badge]');
      return Boolean(badge && badge.textContent.includes('Активация оркестратора'));
    }, null, { timeout: 10000 });

    const info = await scopePage.evaluate(() => {
      const root = document.getElementById('ccq-host').shadowRoot;
      const meta = JSON.parse(localStorage.getItem('ccq:v1:meta') || '{}');
      const activation = Array.from(document.querySelectorAll('.qwen-chat-message-assistant'))
        .find((message) => message.textContent.includes('Активация принята'));
      return {
        scopeText: root.querySelector('.ccq-scope')?.title || '',
        stageText: root.querySelector('.ccq-stage-line')?.textContent || '',
        badgeText: activation?.querySelector('.message-hoc-container [data-ccq-stage-badge]')?.textContent || '',
        meta,
      };
    });
    assert(info.meta.chatProjects[chatId] === expectedProjectKey, `${label}: chat-to-project mapping saved`);
    assert(info.scopeText.includes(`projectKey: ${expectedProjectKey}`), `${label}: project key active`);
    assert(info.scopeText.includes(`chatKey: chat:${chatId}`), `${label}: chat key active`);
    assert(info.stageText.includes('Активация оркестратора'), `${label}: panel shows activation stage`);
    assert(info.badgeText.includes('Активация оркестратора'), `${label}: answer badge shows activation stage`);
    assert(errors.length === 0, `${label}: no page errors: ${errors.join('\n')}`);
    console.log(`scope smoke passed - ${label}: ${expectedProjectKey} / chat:${chatId}`);
  } finally {
    await scopeContext.close();
  }
}

async function runMonacoStateScenario() {
  const monacoChatId = 'b2222222-2222-4222-8222-222222222222';
  const projectKey = `chat:${monacoChatId}`;
  const projectStorageKey = `ccq:v1:project:${encodeURIComponent(projectKey)}`;
  const projectContent = [
    '# Project Definition: Астрофизический обзор',
    '',
    '## Цель',
    'Предоставить структурированную информацию о редких звёздах.',
    '',
    '## Критерии успеха',
    '- Научная точность',
    '- Читаемость',
  ].join('\n');
  const stageContent = [
    '# Stage Plan: STAGE-1-ASTRO-SYNTHESIS',
    '',
    '## Цель этапа',
    'Сгенерировать и отформатировать финальный ответ.',
    '',
    '## Шаги',
    '1. Собрать фактуру.',
    '2. Проверить формат.',
  ].join('\n');

  const monacoContext = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
  const monacoPage = await monacoContext.newPage();
  const errors = [];
  monacoPage.on('pageerror', (error) => errors.push(String(error && error.stack || error)));
  monacoPage.on('console', (message) => {
    if (message.type() === 'error') errors.push(`console: ${message.text()}`);
  });

  try {
    await monacoContext.addInitScript(gmShim);
    await monacoPage.goto(`http://127.0.0.1:${port}/c/${monacoChatId}`, { waitUntil: 'domcontentloaded' });
    await monacoPage.evaluate(() => window.__mock.clearMessages());
    await monacoPage.evaluate((id) => window.__mock.setChatId(id), monacoChatId);
    await monacoPage.addScriptTag({ path: userscript });
    await monacoPage.waitForFunction(() => {
      const host = document.getElementById('ccq-host');
      return Boolean(host && host.shadowRoot && host.shadowRoot.querySelector('.ccq-panel'));
    }, null, { timeout: 10000 });

    await monacoPage.evaluate(({ projectContent, stageContent, chatId }) => {
      const messageList = document.getElementById('messages');

      function makePre(text) {
        const pre = document.createElement('pre');
        pre.className = 'qwen-markdown-code';
        const headerWrapper = document.createElement('div');
        headerWrapper.className = 'qwen-markdown-code-header-wrapper';
        const header = document.createElement('div');
        header.className = 'qwen-markdown-code-header';
        const language = document.createElement('div');
        language.textContent = 'markdown';
        const actions = document.createElement('div');
        actions.className = 'qwen-markdown-code-header-actions';
        const copy = document.createElement('button');
        copy.textContent = 'Копировать';
        actions.appendChild(copy);
        header.append(language, actions);
        headerWrapper.appendChild(header);
        pre.appendChild(headerWrapper);

        const body = document.createElement('div');
        body.className = 'qwen-markdown-code-body markdown';
        const viewLines = document.createElement('div');
        viewLines.className = 'view-lines monaco-mouse-cursor-text';
        const lines = text.split('\n');
        for (const rawLine of lines) {
          const viewLine = document.createElement('div');
          viewLine.className = 'view-line';
          const outer = document.createElement('span');
          const inner = document.createElement('span');
          inner.textContent = rawLine.replace(/ /g, '\u00a0');
          outer.appendChild(inner);
          viewLine.appendChild(outer);
          viewLines.appendChild(viewLine);
        }
        const margin = document.createElement('div');
        margin.className = 'margin';
        for (let index = 1; index <= lines.length; index += 1) {
          const number = document.createElement('div');
          number.textContent = String(index);
          margin.appendChild(number);
        }
        body.append(viewLines, margin);
        pre.appendChild(body);
        return pre;
      }

      function makeParagraph(label) {
        const paragraph = document.createElement('div');
        paragraph.className = 'qwen-markdown-paragraph';
        const strong = document.createElement('strong');
        strong.className = 'qwen-markdown-strong';
        const code = document.createElement('code');
        code.className = 'qwen-markdown-codespan';
        code.textContent = label;
        strong.appendChild(code);
        paragraph.appendChild(strong);
        return paragraph;
      }

      const wrapper = document.createElement('div');
      wrapper.className = 'qwen-chat-message qwen-chat-message-assistant';
      const card = document.createElement('div');
      card.className = 'chat-response-message';
      card.id = 'chat-response-message-monaco-state';
      const content = document.createElement('div');
      content.className = 'response-message-content t2t phase-answer';
      const markdown = document.createElement('div');
      markdown.className = 'custom-qwen-markdown';
      const markdownInner = document.createElement('div');
      markdownInner.className = 'qwen-markdown';
      const heading = document.createElement('h3');
      heading.className = 'qwen-markdown-heading';
      heading.textContent = '4. Компактное содержимое для файлов (Черновик)';
      markdownInner.appendChild(heading);
      markdownInner.appendChild(makeParagraph('PROJECT_DEFINITION.md'));
      markdownInner.appendChild(makePre(projectContent));
      markdownInner.appendChild(makeParagraph('STAGE_PLAN.md'));
      markdownInner.appendChild(makePre(stageContent));
      markdown.appendChild(markdownInner);
      content.appendChild(markdown);
      card.appendChild(content);

      const hoc = document.createElement('div');
      hoc.className = 'message-hoc-container';
      const footer = document.createElement('div');
      footer.className = 'response-message-footer';
      const holder = document.createElement('div');
      holder.setAttribute('data-chat-id', chatId);
      footer.appendChild(holder);
      hoc.appendChild(footer);
      card.appendChild(hoc);
      wrapper.appendChild(card);
      messageList.appendChild(wrapper);
    }, { projectContent, stageContent, chatId: monacoChatId });

    let projectData;
    try {
      projectData = await waitFor(async () => {
        const raw = await monacoPage.evaluate((key) => localStorage.getItem(key), projectStorageKey);
        if (!raw) return null;
        const value = JSON.parse(raw);
        return value && value.pendingStates
          && value.pendingStates['PROJECT_DEFINITION.md']
          && value.pendingStates['STAGE_PLAN.md'] ? value : null;
      }, 'Monaco memory files detected', 15000);
    } catch (error) {
      const debug = await monacoPage.evaluate(() => {
        const storage = {};
        for (const key of Object.keys(localStorage)) {
          if (key.startsWith('ccq:v1:')) storage[key] = localStorage.getItem(key);
        }
        const chatEntry = Object.entries(storage).find(([key]) => key.startsWith('ccq:v1:chat:'));
        const projectEntry = Object.entries(storage).find(([key]) => key.startsWith('ccq:v1:project:'));
        const message = document.querySelector('.qwen-chat-message-assistant');
        return {
          chat: chatEntry ? JSON.parse(chatEntry[1]) : null,
          project: projectEntry ? JSON.parse(projectEntry[1]) : null,
          assistantCount: document.querySelectorAll('.qwen-chat-message-assistant').length,
          messageText: message ? (message.querySelector('.response-message-content')?.textContent || '').slice(0, 1200) : '',
        };
      });
      console.error('MONACO DEBUG', JSON.stringify(debug, null, 2));
      throw error;
    }

    assert(projectData.pendingStates['PROJECT_DEFINITION.md'].content === projectContent,
      'Monaco PROJECT_DEFINITION.md extracted line-by-line');
    assert(projectData.pendingStates['STAGE_PLAN.md'].content === stageContent,
      'Monaco STAGE_PLAN.md extracted line-by-line');
    for (const owner of ['PROJECT_DEFINITION.md', 'STAGE_PLAN.md']) {
      const content = projectData.pendingStates[owner].content;
      assert(!content.includes('\u00a0'), `${owner}: NBSP normalised to spaces`);
      assert(!content.includes('Копировать'), `${owner}: Monaco header actions excluded`);
      assert(!content.startsWith('markdown'), `${owner}: Monaco language header excluded`);
      assert(!/^(?:1\n)?2\n3/m.test(content), `${owner}: Monaco line numbers excluded`);
    }

    const toastText = await monacoPage.evaluate(() => {
      const root = document.getElementById('ccq-host')?.shadowRoot;
      const toast = root?.querySelector('.ccq-toast');
      return toast && !toast.hidden ? toast.textContent : '';
    });
    assert(toastText.includes('Открыть память'), 'Monaco state files raise a memory toast action');
    assert(errors.length === 0, `monaco state scenario: no page errors: ${errors.join('\n')}`);
    console.log('monaco-state smoke passed');
  } finally {
    await monacoContext.close();
  }
}

try {
  await page.goto(url, { waitUntil: 'domcontentloaded' });
  await page.addScriptTag({ path: userscript });

  await waitFor(() => shadowEval((root) => Boolean(root.querySelector('.ccq-panel'))), 'panel mounted');
  const panelVisible = await shadowEval((root) => {
    const panel = root.querySelector('.ccq-panel');
    return Boolean(panel) && getComputedStyle(panel).display !== 'none';
  });
  assert(panelVisible, 'panel auto-opens');
  assert(pageErrors.length === 0, `no init errors: ${pageErrors.join('\n')}`);

  const headerText = await shadowEval((root) => root.querySelector('.ccq-head').textContent);
  assert(headerText.includes(CHAT_ID.slice(0, 8)), 'header shows current chat');

  await waitFor(async () => {
    const log = await readStorage(chatStorage);
    return log && log.messages.length >= 2;
  }, 'initial messages captured');
  let chatLog = await readStorage(chatStorage);
  assert(chatLog.messages.filter((message) => message.role === 'user').length === 1, 'initial user message captured');
  assert(chatLog.messages.filter((message) => message.role === 'assistant').length === 1, 'initial assistant message captured');
  const initialAssistant = chatLog.messages.find((message) => message.role === 'assistant');
  assert(initialAssistant.text.includes('Начальный ответ'), 'initial assistant text extracted');

  const initialBadge = await waitFor(() => page.evaluate(() => {
    const target = Array.from(document.querySelectorAll('.qwen-chat-message-assistant'))
      .find((message) => message.textContent.includes('Начальный ответ'));
    const badge = target && target.querySelector('.message-hoc-container [data-ccq-stage-badge]');
    return badge ? badge.textContent : '';
  }), 'initial assistant stage badge');
  assert(initialBadge.includes('Свободный диалог'), 'initial answer gets the fallback stage');
  await page.screenshot({ path: resolve(screenshotDir, 'pult-tab.png'), fullPage: false });

  // 1. Auto-send the TS-A action and capture the assistant's cc blocks.
  await clickAction('OPS Task · TS-A');
  await waitFor(async () => (await page.evaluate(() => window.__mock.sent.length)) === 1, 'TS-A prompt sent', 10000);
  const firstSent = await page.evaluate(() => window.__mock.sent[0]);
  assert(firstSent.startsWith('[Command Center · OPS Task · TS-A]'), 'action prompt starts with action header');
  assert(firstSent.includes('<!-- cc-task: docs/codex/tasks/<slug>.md -->'), 'action prompt explains marker format');
  let project = await waitFor(async () => {
    const value = await readStorage(projectStorage);
    return value && value.artifacts && value.artifacts.task && value.artifacts.task.path === 'docs/codex/tasks/smoke-task.md'
      ? value : null;
  }, 'TS-A artifact captured', 15000);
  assert(project.artifacts.task.content.includes('# OPS Task: Smoke Task'), 'task content captured');
  assert(!project.artifacts.task.content.includes('<!-- cc-task:'), 'marker stripped from stored task');
  assert(project.artifacts.brief === null, 'standalone task does not keep a brief');
  assert(project.artifacts.launch && project.artifacts.launch.content.includes('Follow the repository sequential bootstrap flow.'), 'launch prompt captured');

  chatLog = await waitFor(async () => {
    const log = await readStorage(chatStorage);
    return log && log.messages.filter((message) => message.role === 'assistant').length >= 2 ? log : null;
  }, 'TS-A assistant response captured');
  assert(chatLog.messages.filter((message) => message.role === 'user').length === 2, 'panel prompt merged with DOM user message (no duplicate)');
  const assistantSmoke = chatLog.messages.filter((message) => message.role === 'assistant')[1];
  assert(assistantSmoke.text.includes('cc-task: docs/codex/tasks/smoke-task.md'), 'assistant raw text retained the marker');
  const tsABadge = await waitFor(() => page.evaluate(() => {
    const target = Array.from(document.querySelectorAll('.qwen-chat-message-assistant'))
      .find((message) => message.textContent.includes('Собрал standalone OPS Task.'));
    const badge = target && target.querySelector('.message-hoc-container [data-ccq-stage-badge]');
    return badge ? badge.textContent : '';
  }), 'TS-A stage badge');
  assert(tsABadge.includes('OPS Task · TS-A'), 'TS-A answer gets its page stage');
  const headerStageAfterTsA = await shadowEval((root) => root.querySelector('.ccq-stage-line')?.textContent || '');
  assert(headerStageAfterTsA.includes('OPS Task · TS-A'), 'panel header shows current stage');

  // 2. Next after a prepared task opens the task tab until the executor result exists.
  const nextAfterTask = await waitFor(() => page.evaluate(() => {
    const messages = Array.from(document.querySelectorAll('.qwen-chat-message-assistant'));
    const latest = messages[messages.length - 1];
    const button = latest && latest.querySelector('.message-hoc-container [data-ccq-next-button]');
    if (!button) return null;
    return {
      text: button.textContent,
      action: button.getAttribute('data-ccq-next-action'),
      stage: button.getAttribute('data-ccq-next-stage'),
      title: button.title,
      olderButtons: messages.slice(0, -1)
        .filter((message) => message.querySelector('.message-hoc-container [data-ccq-next-button]')).length,
    };
  }), 'Next button after TS-A');
  assert(nextAfterTask.text === 'Далее', 'Next button label is Далее');
  assert(nextAfterTask.action === 'review', 'Next after TS-A targets Review');
  assert(nextAfterTask.title.includes('Review результата'), 'Next button title names the next stage');
  assert(nextAfterTask.olderButtons === 0, 'Next button is only on the latest assistant answer');
  await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
  await page.screenshot({ path: resolve(screenshotDir, 'next-button.png'), fullPage: false });
  await page.evaluate(() => {
    const messages = Array.from(document.querySelectorAll('.qwen-chat-message-assistant'));
    const button = messages[messages.length - 1]?.querySelector('.message-hoc-container [data-ccq-next-button]');
    if (!button) throw new Error('Next button missing');
    button.click();
  });
  await waitFor(async () => {
    const state = await shadowEval((root) => ({
      panelOpen: getComputedStyle(root.querySelector('.ccq-panel')).display !== 'none',
      activeTab: root.querySelector('.ccq-tab.is-active')?.textContent || '',
    }));
    return state.panelOpen && state.activeTab.includes('Задача') ? state : null;
  }, 'Next after task opens the Task tab');
  assert((await page.evaluate(() => window.__mock.sent.length)) === 1, 'Next after task does not send a prompt without executor result');
  const taskView = await shadowEval((root) => {
    const taskCard = root.querySelector('.ccq-artifact-task');
    const launchCard = root.querySelector('.ccq-artifact-launch');
    return {
      hasTaskCard: Boolean(taskCard),
      taskPath: taskCard ? taskCard.querySelector('.ccq-path-input').value : '',
      taskContent: taskCard ? taskCard.querySelector('.ccq-artifact-content').value : '',
      launchText: launchCard ? launchCard.querySelector('textarea').value : '',
      hasClear: Boolean(Array.from(root.querySelectorAll('button')).find((b) => b.textContent.includes('Очистить артефакты'))),
    };
  });
  assert(taskView.hasTaskCard, 'task card rendered');
  assert(taskView.taskPath === 'docs/codex/tasks/smoke-task.md', 'task card shows path');
  assert(taskView.taskContent.includes('Smoke Task'), 'task card shows content');
  assert(taskView.launchText.includes('Execute:\ndocs/codex/tasks/smoke-task.md'), 'fixed launch prompt derived from task path');
  assert(!taskView.launchText.includes('Task shape:'), 'launch prompt does not contain task spec');
  assert(taskView.hasClear, 'artifact clear control is available');
  await page.screenshot({ path: resolve(screenshotDir, 'task-tab.png'), fullPage: false });

  // 3. Save-state action -> pending Working State updates -> toast action opens Memory.
  await clickTab('Пульт');
  await clickAction('Сохранить Working State');
  await waitFor(async () => (await page.evaluate(() => window.__mock.sent.length)) === 2, 'save-state prompt sent', 10000);
  await shadowEval((root) => {
    const close = root.querySelector('.ccq-icon-btn');
    if (!close) throw new Error('Panel close button not found');
    close.click();
    return true;
  });
  const panelClosed = await shadowEval((root) => getComputedStyle(root.querySelector('.ccq-panel')).display === 'none');
  assert(panelClosed, 'panel is collapsed while save-state response is pending');
  project = await waitFor(async () => {
    const value = await readStorage(projectStorage);
    return value && value.pendingStates && Object.keys(value.pendingStates).length === 2 ? value : null;
  }, 'pending Working State captured');
  assert(project.pendingStates['OPERATION_MEMORY.md'].content.includes('Stage: Smoke'), 'pending state content captured');
  const saveStateBadge = await waitFor(() => page.evaluate(() => {
    const target = Array.from(document.querySelectorAll('.qwen-chat-message-assistant'))
      .find((message) => message.textContent.includes('Обновляю рабочее состояние.'));
    const badge = target && target.querySelector('.message-hoc-container [data-ccq-stage-badge]');
    return badge ? badge.textContent : '';
  }), 'save-state stage badge');
  assert(saveStateBadge.includes('Сохранение Working State'), 'save-state answer gets its page stage');
  const memoryToast = await waitFor(() => shadowEval((root) => {
    const toast = root.querySelector('.ccq-toast');
    if (!toast || toast.hidden) return null;
    const button = Array.from(toast.querySelectorAll('button')).find((node) => node.textContent === 'Открыть память');
    if (!button) return null;
    return {
      text: toast.textContent,
      buttons: Array.from(toast.querySelectorAll('button')).map((node) => node.textContent),
    };
  }), 'memory toast action');
  assert(memoryToast.buttons.includes('Открыть память'), 'state update toast offers "Открыть память" even when task artifacts exist');
  assert(memoryToast.text.includes('Working State'), 'state update toast describes the captured Working State');
  const stillClosed = await shadowEval((root) => getComputedStyle(root.querySelector('.ccq-panel')).display === 'none');
  assert(stillClosed, 'panel remains collapsed before the toast action is clicked');
  await shadowEval((root) => {
    const button = Array.from(root.querySelectorAll('.ccq-toast button')).find((node) => node.textContent === 'Открыть память');
    if (!button) throw new Error('Memory toast action not found');
    button.click();
    return true;
  });
  const afterToastOpen = await shadowEval((root) => ({
    display: getComputedStyle(root.querySelector('.ccq-panel')).display,
    activeTab: root.querySelector('.ccq-tab.is-active')?.textContent || '',
  }));
  assert(afterToastOpen.display !== 'none', 'toast action opens a collapsed panel');
  assert(afterToastOpen.activeTab.includes('Память'), 'toast action switches to the memory tab');
  const memoryPending = await shadowEval((root) => {
    const pending = root.querySelectorAll('.ccq-pending');
    return {
      count: pending.length,
      text: Array.from(root.querySelectorAll('.ccq-pending')).map((node) => node.textContent).join(' '),
    };
  });
  assert(memoryPending.count === 2, 'memory tab lists two pending updates');
  assert(memoryPending.text.includes('OPERATION_MEMORY.md'), 'pending card names owner');
  const applyAllClicked = await shadowEval((root) => {
    const button = Array.from(root.querySelectorAll('button')).find((node) => node.textContent === 'Применить все');
    if (!button) return false;
    button.click();
    return true;
  });
  assert(applyAllClicked, 'apply all pending control clicked');
  project = await waitFor(async () => {
    const value = await readStorage(projectStorage);
    return value && value.owners['OPERATION_MEMORY.md'].generation === 1 && value.owners['PROJECT_DEFINITION.md'].generation === 1
      ? value : null;
  }, 'pending state applied');
  assert(Object.keys(project.pendingStates).length === 0, 'pending queue cleared after apply');
  assert(project.owners['OPERATION_MEMORY.md'].content.includes('Stage: Smoke'), 'applied owner content persisted');
  const memoryView = await shadowEval((root) => {
    const editor = root.querySelector('.ccq-state-editor');
    const selectedText = Array.from(root.querySelectorAll('.ccq-owner-tab.is-active')).map((n) => n.textContent).join(' ');
    return { editorValue: editor ? editor.value : '', selectedText };
  });
  assert(memoryView.selectedText.includes('OPERATION_MEMORY.md'), 'memory owner tab selected');
  assert(memoryView.editorValue.includes('Stage: Smoke'), 'memory editor shows applied content');
  await page.screenshot({ path: resolve(screenshotDir, 'memory-tab.png'), fullPage: false });

  // 4. Manual prompt capture (trusted Enter) and log view.
  await page.locator('textarea.message-input-textarea').fill('Ручной вопрос');
  await page.keyboard.press('Enter');
  await waitFor(async () => (await page.evaluate(() => window.__mock.sent.length)) === 3, 'manual prompt sent', 10000);
  await waitFor(async () => {
    const log = await readStorage(chatStorage);
    return log && log.messages.some((message) => message.role === 'user' && message.text.includes('Ручной вопрос')) ? log : null;
  }, 'manual prompt captured from DOM');
  chatLog = await readStorage(chatStorage);
  assert(chatLog.messages.filter((message) => message.role === 'user').length === 4, 'manual prompt captured once');
  await waitFor(async () => {
    const log = await readStorage(chatStorage);
    return log && log.messages.filter((message) => message.role === 'assistant').length >= 4 ? log : null;
  }, 'manual assistant response captured');
  await clickTab('Лента');
  const feedView = await shadowEval((root) => ({
    count: root.querySelectorAll('.ccq-feed-item').length,
    text: Array.from(root.querySelectorAll('.ccq-feed-item')).map((node) => node.textContent).join(' '),
  }));
  assert(feedView.count >= 8, 'feed lists captured messages');
  assert(feedView.text.includes('Ручной вопрос'), 'feed shows manually typed prompt');
  assert(feedView.text.includes('Smoke Task'), 'feed shows captured task response');
  await page.screenshot({ path: resolve(screenshotDir, 'feed-tab.png'), fullPage: false });

  // 5. The role bootstrap action should send; no duplicate DOM user messages.
  await clickTab('Пульт');
  await clickAction('Активировать оркестратор');
  await waitFor(async () => (await page.evaluate(() => window.__mock.sent.length)) === 4, 'bootstrap prompt sent', 10000);
  await waitFor(async () => {
    const log = await readStorage(chatStorage);
    return log && log.messages.filter((message) => message.role === 'user').length === 5 ? log : null;
  }, 'bootstrap prompt merged into log');
  chatLog = await readStorage(chatStorage);
  assert(chatLog.messages.filter((message) => message.role === 'user').length === 5, 'bootstrap prompt captured once');

  // 6. Settings and hotkey/menu smoke checks.
  await clickTab('Настройки');
  const settingsView = await shadowEval((root) => ({
    checkboxes: root.querySelectorAll('input[type="checkbox"]').length,
    text: root.querySelector('.ccq-tab-content').textContent,
  }));
  assert(settingsView.checkboxes >= 4, 'settings toggles rendered');
  assert(settingsView.text.includes('projectKey'), 'settings show scope keys');

  // Switch back to memory and verify copy state path.
  await clickTab('Память');
  const copyState = await shadowEval((root) => {
    const button = Array.from(root.querySelectorAll('button')).find((node) => node.textContent === 'Копировать состояние');
    if (!button) return 'missing';
    button.click();
    return 'clicked';
  });
  assert(copyState === 'clicked', 'copy state control exists');
  const clipboard = await page.evaluate(() => window.__ccqClipboard || '');
  assert(clipboard.includes('cc-state OPERATION_MEMORY.md'), 'copy state writes cc-state blocks to clipboard');

  await page.screenshot({ path: resolve(screenshotDir, 'memory-copy-toast.png'), fullPage: false });

  // 7. Enter fallback: make the mock send button unrecognizable to the userscript.
  await waitFor(async () => {
    const log = await readStorage(chatStorage);
    return log && log.messages.filter((message) => message.role === 'assistant').length >= 5 ? log : null;
  }, 'bootstrap assistant response captured');
  await page.evaluate(() => {
    const wrapper = document.querySelector('.message-input-right-button-send');
    if (wrapper) wrapper.classList.remove('message-input-right-button-send');
    const button = document.querySelector('button.send-button');
    if (button) {
      button.classList.remove('send-button');
      button.setAttribute('aria-label', 'нет');
      button.setAttribute('title', 'нет');
    }
  });
  await clickTab('Пульт');
  await clickAction('Проверить намерение');
  await waitFor(async () => (await page.evaluate(() => window.__mock.sent.length)) === 5, 'Enter fallback prompt sent', 12000);
  const fallbackSent = await page.evaluate(() => window.__mock.sent[4]);
  assert(fallbackSent.startsWith('[Command Center · Проверка намерения]'), 'Enter fallback sent the action prompt');
  await waitFor(async () => {
    const log = await readStorage(chatStorage);
    return log && log.messages.filter((message) => message.role === 'user').length === 6 ? log : null;
  }, 'Enter fallback prompt captured');
  await waitFor(async () => {
    const log = await readStorage(chatStorage);
    return log && log.messages.filter((message) => message.role === 'assistant').length >= 6 ? log : null;
  }, 'Enter fallback answer captured');
  const intentBadge = await waitFor(() => page.evaluate(() => {
    const messages = Array.from(document.querySelectorAll('.qwen-chat-message-assistant'))
      .filter((message) => message.textContent.includes('Принято.'));
    const badge = messages
      .map((message) => message.querySelector('.message-hoc-container [data-ccq-stage-badge]')?.textContent || '')
      .find((text) => text.includes('Проверка намерения'));
    return badge || '';
  }), 'intent stage badge');
  assert(intentBadge.includes('Проверка намерения'), 'fallback action answer gets the intent stage');
  const inheritedBadge = await page.evaluate(() => {
    const messages = Array.from(document.querySelectorAll('.qwen-chat-message-assistant'))
      .filter((message) => message.textContent.includes('Принято.'));
    return messages
      .map((message) => message.querySelector('.message-hoc-container [data-ccq-stage-badge]')?.textContent || '')
      .some((text) => text.includes('Сохранение Working State'));
  });
  assert(inheritedBadge, 'manual follow-up answer inherits the current stage');
  await waitFor(async () => {
    const log = await readStorage(chatStorage);
    const assistants = log ? log.messages.filter((message) => message.role === 'assistant') : [];
    return assistants.length >= 6 && assistants[assistants.length - 1].done ? log : null;
  }, 'intent answer finalized', 15000);
  chatLog = await readStorage(chatStorage);

  // 8. Repeating the same cc-state files must not queue updates or raise a capture toast.
  await clickAction('Сохранить Working State');
  await waitFor(async () => (await page.evaluate(() => window.__mock.sent.length)) === 6, 'repeated save-state prompt sent', 12000);
  await waitFor(async () => {
    const log = await readStorage(chatStorage);
    if (!log) return null;
    const saveAnswers = log.messages.filter((message) => message.role === 'assistant'
      && message.text.includes('Обновляю рабочее состояние.'));
    return saveAnswers.length >= 2 && saveAnswers[saveAnswers.length - 1].done ? log : null;
  }, 'repeated save-state answer finalized', 15000);
  project = await readStorage(projectStorage);
  assert(Object.keys(project.pendingStates).length === 0, 'identical state files are not queued as pending updates');
  assert(project.owners['OPERATION_MEMORY.md'].generation === 1, 'identical state files do not create a new generation');
  const toastAfterDuplicate = await shadowEval((root) => {
    const toast = root.querySelector('.ccq-toast');
    return toast && !toast.hidden ? toast.textContent : '';
  });
  assert(!toastAfterDuplicate.includes('Перехвачено'), 'identical state files do not raise a capture toast');

  // 9. The chat Next button advances to the next action and moves to the new answer.
  const nextAfterState = await waitFor(() => page.evaluate(() => {
    const messages = Array.from(document.querySelectorAll('.qwen-chat-message-assistant'));
    const latest = messages[messages.length - 1];
    const button = latest && latest.querySelector('.message-hoc-container [data-ccq-next-button]');
    if (!button) return null;
    return {
      action: button.getAttribute('data-ccq-next-action'),
      stage: button.getAttribute('data-ccq-next-stage'),
      title: button.title,
      olderButtons: messages.slice(0, -1)
        .filter((message) => message.querySelector('.message-hoc-container [data-ccq-next-button]')).length,
    };
  }), 'Next button after save-state');
  assert(nextAfterState.action === 'step', 'Next after Working State targets Step-loop');
  assert(nextAfterState.olderButtons === 0, 'Next button moved from older answers');
  await page.evaluate(() => {
    const messages = Array.from(document.querySelectorAll('.qwen-chat-message-assistant'));
    const button = messages[messages.length - 1]?.querySelector('.message-hoc-container [data-ccq-next-button]');
    if (!button) throw new Error('Next button missing');
    button.click();
  });
  await waitFor(async () => (await page.evaluate(() => window.__mock.sent.length)) === 7, 'Next button prompt sent', 12000);
  const nextSent = await page.evaluate(() => window.__mock.sent[6]);
  assert(nextSent.startsWith('[Command Center · Step-loop]'), 'Next after Working State sends Step-loop');
  await waitFor(async () => {
    const log = await readStorage(chatStorage);
    if (!log) return null;
    const users = log.messages.filter((message) => message.role === 'user');
    const assistants = log.messages.filter((message) => message.role === 'assistant');
    return users.length >= 8 && assistants.length >= 8 && assistants[assistants.length - 1].done ? log : null;
  }, 'Next-triggered answer finalized', 15000);
  const nextAfterStep = await waitFor(() => page.evaluate(() => {
    const messages = Array.from(document.querySelectorAll('.qwen-chat-message-assistant'));
    const latest = messages[messages.length - 1];
    const button = latest && latest.querySelector('.message-hoc-container [data-ccq-next-button]');
    if (!button) return null;
    return {
      action: button.getAttribute('data-ccq-next-action'),
      title: button.title,
      olderButtons: messages.slice(0, -1)
        .filter((message) => message.querySelector('.message-hoc-container [data-ccq-next-button]')).length,
    };
  }), 'Next button after Step-loop answer');
  assert(nextAfterStep.action === 'gate', 'Next after Step-loop targets Gate');
  assert(nextAfterStep.title.includes('Gate: закрытие Step'), 'Next button title names Gate stage');
  assert(nextAfterStep.olderButtons === 0, 'Next button remains only on the latest answer');
  chatLog = await readStorage(chatStorage);

  // 10. Activation scope flows: /p/<project> -> /c/<chat> and home -> /c/<chat>.
  await runScopeScenario({
    label: 'project → new chat',
    startPath: '/p/6f4319d1-e72c-4c59-918d-4e3b59bc2418',
    chatId: '4fa07186-e436-4bcc-817f-1bcbb2922797',
    expectedProjectKey: 'project:6f4319d1-e72c-4c59-918d-4e3b59bc2418',
  });
  await runScopeScenario({
    label: 'home → new chat',
    startPath: '/',
    chatId: 'a1111111-1111-4111-8111-111111111111',
    expectedProjectKey: 'chat:a1111111-1111-4111-8111-111111111111',
  });
  await runMonacoStateScenario();

  if (pageErrors.length) {
    throw new Error(`Page errors during smoke test:\n${pageErrors.join('\n')}`);
  }

  console.log('smoke test passed');
  console.log(`artifacts: 4, pending applied: 2, chat messages captured: ${chatLog.messages.length}`);
  console.log(`screenshots: ${screenshotDir}`);
} catch (error) {
  console.error('SMOKE TEST FAILED');
  console.error(error && error.stack || error);
  console.error('page errors:', pageErrors);
  try {
    const debugMessages = await page.evaluate(() => Array.from(document.querySelectorAll('.qwen-chat-message-assistant')).map((message) => ({
      text: (message.querySelector('.response-message-content')?.textContent || '').slice(0, 80),
      badge: message.querySelector('.message-hoc-container [data-ccq-stage-badge]')?.textContent || '',
      footer: Boolean(message.querySelector('.response-message-footer')),
      container: Boolean(message.querySelector('.message-hoc-container')),
    })));
    console.error('assistant messages:', JSON.stringify(debugMessages, null, 2));
  } catch (_) {}
  try {
    await page.screenshot({ path: resolve(screenshotDir, 'failure.png'), fullPage: false });
  } catch (_) {}
  process.exitCode = 1;
} finally {
  await browser.close();
  await new Promise((resolveClose) => server.close(resolveClose));
}
