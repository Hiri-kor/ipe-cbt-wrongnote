// 테스트 페이지를 headless Chrome으로 열고, 결과가 나올 때까지 기다려 출력한다.
// 사용법: node tests/run-headless.mjs   (FAIL 0이면 exit 0)
// 의존성 없음: Node 18+의 fetch와 Node 22+의 전역 WebSocket을 쓴다.
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const CHROME_CANDIDATES = [
  process.env.CHROME_PATH,
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
].filter(Boolean);

const chromePath = CHROME_CANDIDATES.find((path) => existsSync(path));
if (!chromePath) {
  console.error('Chrome을 찾지 못했습니다. CHROME_PATH 환경 변수로 지정해 주세요.');
  process.exit(2);
}

const here = dirname(fileURLToPath(import.meta.url));
const pageUrl = pathToFileURL(join(here, 'index.html')).href;
const profile = mkdtempSync(join(tmpdir(), 'cbt-test-'));
const port = 9300 + Math.floor(Math.random() * 500);
const TIMEOUT_MS = 120000;

const chrome = spawn(chromePath, [
  '--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check',
  '--allow-file-access-from-files', `--remote-debugging-port=${port}`,
  `--user-data-dir=${profile}`, 'about:blank',
], { stdio: 'ignore' });

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function pageWebSocketUrl() {
  for (let i = 0; i < 100; i += 1) {
    try {
      const targets = await (await fetch(`http://127.0.0.1:${port}/json`)).json();
      const page = targets.find((target) => target.type === 'page');
      if (page) return page.webSocketDebuggerUrl;
    } catch {
      // 아직 뜨는 중
    }
    await sleep(100);
  }
  throw new Error('Chrome 디버깅 포트에 연결하지 못했습니다.');
}

function connect(url) {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(url);
    let nextId = 0;
    const pending = new Map();
    socket.onmessage = (event) => {
      const message = JSON.parse(event.data);
      if (message.id && pending.has(message.id)) {
        pending.get(message.id)(message);
        pending.delete(message.id);
      }
    };
    socket.onerror = () => reject(new Error('WebSocket 오류'));
    socket.onopen = () => resolve({
      send(method, params = {}) {
        nextId += 1;
        const id = nextId;
        socket.send(JSON.stringify({ id, method, params }));
        return new Promise((done) => pending.set(id, done));
      },
      close: () => socket.close(),
    });
  });
}

async function evaluate(cdp, expression) {
  const reply = await cdp.send('Runtime.evaluate', { expression, returnByValue: true });
  return reply.result && reply.result.result ? reply.result.result.value : undefined;
}

let exitCode = 1;
try {
  const cdp = await connect(await pageWebSocketUrl());
  await cdp.send('Page.navigate', { url: pageUrl });
  const started = Date.now();
  let summary = '';
  while (Date.now() - started < TIMEOUT_MS) {
    await sleep(200);
    summary = (await evaluate(cdp, "document.getElementById('summary')?.textContent || ''")) || '';
    if (/^PASS \d+ FAIL \d+$/.test(summary)) break;
  }
  const failures = await evaluate(cdp,
    "[...document.querySelectorAll('#results li.fail')].map((li) => li.textContent)") || [];
  for (const line of failures) console.log(`FAIL: ${line}`);
  console.log(`summary: ${summary || '<timeout>'}`);
  exitCode = /^PASS \d+ FAIL 0$/.test(summary) ? 0 : 1;
  cdp.close();
} catch (error) {
  console.error(error.message);
} finally {
  chrome.kill();
  await sleep(300);
  try {
    rmSync(profile, { recursive: true, force: true });
  } catch {
    // Chrome이 늦게 닫히면 임시 폴더가 남을 수 있다.
  }
}
process.exit(exitCode);
