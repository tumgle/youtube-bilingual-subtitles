#!/usr/bin/env node
/**
 * Real Chrome + CDP End-to-End Acceptance Verification Suite
 * Loads the built unpacked extension from ./dist into real Google Chrome
 * and verifies real YouTube watch pages end-to-end.
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');
const distDir = path.join(rootDir, 'dist');
const profileDir = '/tmp/yt-ext-e2e-profile2';
const CDP_PORT = 9239;

class CdpClient {
  constructor(wsUrl) {
    this.wsUrl = wsUrl;
    this.nextId = 1;
    this.pending = new Map();
    this.eventListeners = new Map();
  }

  async connect() {
    this.ws = new WebSocket(this.wsUrl);
    await new Promise((resolve, reject) => {
      this.ws.addEventListener('open', resolve, { once: true });
      this.ws.addEventListener('error', reject, { once: true });
    });
    this.ws.addEventListener('message', (ev) => {
      const msg = JSON.parse(String(ev.data));
      if (msg.id) {
        const p = this.pending.get(msg.id);
        if (p) {
          this.pending.delete(msg.id);
          if (msg.error) p.reject(new Error(`${msg.error.code}: ${msg.error.message}`));
          else p.resolve(msg.result);
        }
      } else if (msg.method) {
        const listeners = this.eventListeners.get(msg.method) ?? [];
        for (const fn of listeners) fn(msg.params);
      }
    });
  }

  send(method, params = {}) {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  on(method, fn) {
    const list = this.eventListeners.get(method) ?? [];
    list.push(fn);
    this.eventListeners.set(method, list);
  }

  async eval(expression, { awaitPromise = true, userGesture = false } = {}) {
    const res = await this.send('Runtime.evaluate', {
      expression,
      awaitPromise,
      returnByValue: true,
      userGesture,
    });
    if (res.exceptionDetails) {
      throw new Error(
        `Page eval exception: ${res.exceptionDetails.exception?.description || res.exceptionDetails.text}`,
      );
    }
    return res.result?.value;
  }

  close() {
    try {
      this.ws?.close();
    } catch {}
  }
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

async function waitFor(fn, timeoutMs = 20000, intervalMs = 300) {
  const deadline = Date.now() + timeoutMs;
  let lastVal;
  while (Date.now() < deadline) {
    lastVal = await fn();
    if (lastVal) return lastVal;
    await sleep(intervalMs);
  }
  return lastVal;
}

async function run() {
  fs.rmSync(profileDir, { recursive: true, force: true });

  const chrome = spawn(
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    [
      '--headless=new',
      '--user-agent=Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.0.0 Safari/537.36',
      '--enable-unsafe-extension-debugging',
      `--remote-debugging-port=${CDP_PORT}`,
      `--user-data-dir=${profileDir}`,
      '--no-first-run',
      '--no-default-browser-check',
      '--mute-audio',
      '--autoplay-policy=no-user-gesture-required',
      '--window-size=1440,960',
      'about:blank',
    ],
    { stdio: 'ignore' },
  );

  let browserCdp;
  let pageCdp;

  try {
    const version = await waitFor(async () => {
      try {
        const r = await fetch(`http://127.0.0.1:${CDP_PORT}/json/version`);
        return r.ok ? await r.json() : null;
      } catch {
        return null;
      }
    }, 10000);
    if (!version) throw new Error('Chrome CDP failed to start');

    browserCdp = new CdpClient(version.webSocketDebuggerUrl);
    await browserCdp.connect();

    const loaded = await browserCdp.send('Extensions.loadUnpacked', { path: distDir });
    const extId = loaded.id;
    console.log(`[e2e] Loaded unpacked extension: ${extId}`);

    const targets = await fetch(`http://127.0.0.1:${CDP_PORT}/json/list`).then((r) => r.json());
    const pageTarget = targets.find((t) => t.type === 'page' && t.url === 'about:blank');
    if (!pageTarget) throw new Error('No page target found');

    pageCdp = new CdpClient(pageTarget.webSocketDebuggerUrl);
    await pageCdp.connect();
    await pageCdp.send('Page.enable');
    await pageCdp.send('Runtime.enable');

    const consoleErrors = [];
    pageCdp.on('Runtime.exceptionThrown', (p) => {
      consoleErrors.push(p.exceptionDetails?.text || 'exception');
    });

    async function navigateTo(url) {
      await pageCdp.send('Page.navigate', { url });
      await sleep(2500);
    }

    async function readPanelState() {
      return pageCdp.eval(`(() => {
        const host = document.getElementById('yt-bilingual-subtitle-panel-host');
        if (!host || !host.shadowRoot) return null;
        const sr = host.shadowRoot;
        const rows = Array.from(sr.querySelectorAll('.row'));
        const activeRow = sr.querySelector('.row.is-active');
        const empty = sr.querySelector('.empty-state')?.textContent?.trim() || '';
        const banner = sr.querySelector('.banner.visible .banner-text')?.textContent?.trim() || '';
        const trackSelect = sr.querySelector('.select-track');
        const tracks = trackSelect ? Array.from(trackSelect.options).map(o => ({ value: o.value, text: o.textContent })) : [];
        const panel = sr.querySelector('.panel');
        const list = sr.querySelector('.list');
        const video = document.querySelector('video');
        return {
          url: location.href,
          mounted: host.isConnected,
          parentId: host.parentElement?.id || '',
          panelHeight: Math.round(panel?.getBoundingClientRect().height || 0),
          modeOriginal: panel?.classList.contains('mode-original') || false,
          rowCount: rows.length,
          empty,
          banner,
          tracks,
          selectedTrack: trackSelect?.value || '',
          activeId: activeRow?.dataset.sentenceId || null,
          scrollTop: Math.round(list?.scrollTop || 0),
          videoTime: video ? Number(video.currentTime.toFixed(2)) : null,
          videoPaused: video?.paused ?? null,
          filledTranslationsCount: rows.filter(r => {
            const t = r.querySelector('.trans');
            return t && !t.classList.contains('is-pending') && t.textContent.trim().length > 0;
          }).length,
          sampleRows: rows.slice(0, 3).map(r => ({
            id: r.dataset.sentenceId,
            ts: r.querySelector('.ts')?.textContent,
            orig: r.querySelector('.orig')?.textContent,
            trans: r.querySelector('.trans')?.textContent,
          })),
        };
      })()`);
    }

    // 1. Test Manual English captions + YouTube Auto-Translate + Timestamp seek + Progress bar seek + Display mode + Lookup + Auto-pause/resume + SPA navigation!
    console.log('\n[e2e] === 1 & 7: Manual English captions (jNQXAC9IVRw - Me at the zoo) ===');
    await navigateTo('https://www.youtube.com/watch?v=jNQXAC9IVRw');
    const stZoo = await waitFor(async () => {
      const s = await readPanelState();
      if (!s || s.rowCount === 0) return null;
      if (s.filledTranslationsCount > 0 || s.banner) return s;
      return null;
    }, 20000);
    console.log('Zoo state:', JSON.stringify(stZoo, null, 2));

    // Test 9, 10, 11, 13 on live video with playback active!
    console.log('\n[e2e] === 9, 11, 13: Instant offline word lookup + auto-pause & auto-resume ===');
    const lookupAndPause = await pageCdp.eval(`(async () => {
      const host = document.getElementById('yt-bilingual-subtitle-panel-host');
      const sr = host.shadowRoot;
      const video = document.querySelector('video');
      video.muted = true;
      video.currentTime = 1;
      await video.play();
      await new Promise(r => setTimeout(r, 300));
      const playingBefore = !video.paused;
      const timeBefore = video.currentTime;

      const rows = sr.querySelectorAll('.row');
      const targetRow = rows[rows.length - 1];
      const words = Array.from(targetRow.querySelectorAll('.word'));
      const wordEl = words.find(w => /^[A-Za-z]{4,}$/.test(w.textContent)) || words[0];

      const t0 = performance.now();
      wordEl.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, composed: true, button: 0 }));
      window.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, composed: true, button: 0 }));

      // Poll popover until common-text or not-found appears
      let popData = null;
      for (let i = 0; i < 40; i++) {
        await new Promise(r => setTimeout(r, 50));
        const popSr = document.getElementById('yt-sub-lookup-popover-host')?.shadowRoot;
        const common = popSr?.querySelector('.common-text')?.textContent?.trim() || '';
        const nf = popSr?.querySelector('.not-found-box')?.textContent?.trim() || '';
        if (common || nf) {
          popData = {
            latencyMs: Math.round(performance.now() - t0),
            term: popSr.querySelector('.term')?.textContent || '',
            phonetic: popSr.querySelector('.phonetic')?.textContent || '',
            pos: popSr.querySelector('.pos-badge')?.textContent || '',
            source: popSr.querySelector('.source-badge')?.textContent || '',
            common: common.slice(0, 80),
            nf,
          };
          break;
        }
      }

      const pausedDuring = video.paused;
      const timeDuring = video.currentTime;

      // Close popover with Escape and verify video resumes
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      await new Promise(r => setTimeout(r, 350));
      const playingAfterClose = !video.paused;
      const popStillVisible = document.getElementById('yt-sub-lookup-popover-host')?.shadowRoot?.querySelector('.popover')?.classList.contains('visible') || false;

      return {
        clickedWord: wordEl.textContent,
        playingBefore,
        pausedDuring,
        playingAfterClose,
        didNotSeek: Math.abs(timeDuring - timeBefore) < 2,
        popStillVisible,
        popData,
      };
    })()`, { userGesture: true });
    console.log('Test 9/11/13 result:', JSON.stringify(lookupAndPause, null, 2));

    // Test 10: Both Drag-select AND Shift+Click phrase selection
    console.log('\n[e2e] === 10: Drag-select & Shift+Click phrase selection ===');
    const phraseChecks = await pageCdp.eval(`(async () => {
      const sr = document.getElementById('yt-bilingual-subtitle-panel-host').shadowRoot;
      const row = Array.from(sr.querySelectorAll('.row')).find(r => r.querySelectorAll('.word').length >= 4);
      const ws = row.querySelectorAll('.word');

      // Drag words 0..2
      ws[0].dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, composed: true, button: 0 }));
      ws[1].dispatchEvent(new PointerEvent('pointerenter', { bubbles: false, composed: true }));
      ws[2].dispatchEvent(new PointerEvent('pointerenter', { bubbles: false, composed: true }));
      window.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, composed: true, button: 0 }));
      await new Promise(r => setTimeout(r, 250));
      const dragTerm = document.getElementById('yt-sub-lookup-popover-host')?.shadowRoot?.querySelector('.term')?.textContent || '';

      // Shift+click word 3 (anchor is word 0)
      ws[3].dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, composed: true, button: 0, shiftKey: true }));
      await new Promise(r => setTimeout(r, 250));
      const shiftTerm = document.getElementById('yt-sub-lookup-popover-host')?.shadowRoot?.querySelector('.term')?.textContent || '';

      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      return { dragTerm, shiftTerm };
    })()`);
    console.log('Test 10 phrase checks:', phraseChecks);

    // Test 4: REAL SPA navigation by clicking a recommended video link on #secondary!
    console.log('\n[e2e] === 4: Real SPA navigation (click recommended video link without reload) ===');
    const spaStart = await pageCdp.eval(`(() => {
      window.__spaSentinel = 'alive-without-reload';
      const links = Array.from(document.querySelectorAll('#secondary a[href*="/watch?v="]'));
      const candidate = links.find(a => {
        const href = a.getAttribute('href') || '';
        return href.includes('/watch?v=') && !href.includes('jNQXAC9IVRw') && a.offsetParent !== null;
      });
      if (!candidate) return { clicked: false, href: null };
      const href = candidate.getAttribute('href');
      candidate.click();
      return { clicked: true, href };
    })()`, { userGesture: true });
    console.log('SPA click target:', spaStart);

    const spaAfter = await waitFor(async () => {
      const url = await pageCdp.eval(`location.href`);
      if (url.includes('jNQXAC9IVRw')) return null;
      const s = await readPanelState();
      if (s && (s.rowCount > 0 || s.empty.includes('没有可用字幕'))) return s;
      return null;
    }, 20000);
    const sameDoc = await pageCdp.eval(`window.__spaSentinel === 'alive-without-reload'`);
    console.log('Test 4 SPA result:', {
      sameDoc,
      newUrl: spaAfter?.url,
      newRowCount: spaAfter?.rowCount,
      newEmpty: spaAfter?.empty,
      newFirstSentence: spaAfter?.sampleRows?.[0]?.orig,
    });

    // Check non-watch page (YouTube Home /) hides/unmounts panel
    console.log('\n[e2e] === Non-watch page (/): panel unmounts cleanly ===');
    await pageCdp.eval(`(() => {
      const logo = document.querySelector('a#logo');
      if (logo) logo.click();
    })()`, { userGesture: true });
    await sleep(2500);
    const homeState = await pageCdp.eval(`({
      pathname: location.pathname,
      hasPanelHost: Boolean(document.getElementById('yt-bilingual-subtitle-panel-host')),
    })`);
    console.log('Home page state:', homeState);

    // Test 3: No-subtitles video check + zero console errors
    console.log('\n[e2e] === 3: No-subtitles video (LXb3EKWsInQ) ===');
    consoleErrors.length = 0;
    await navigateTo('https://www.youtube.com/watch?v=LXb3EKWsInQ');
    const stNoCap = await waitFor(async () => {
      const s = await readPanelState();
      return s && s.empty.includes('没有可用字幕') ? s : null;
    }, 15000);
    console.log('No-captions state:', { empty: stNoCap?.empty, rowCount: stNoCap?.rowCount, consoleErrors });

    // Test Options page & Cache Clear button + Offline inflections
    console.log('\n[e2e] === Options page: Cache stats + Clear Cache + Offline inflections ===');
    const optTarget = await browserCdp.send('Target.createTarget', {
      url: `chrome-extension://${extId}/options.html`,
    });
    await sleep(1200);
    const targets2 = await fetch(`http://127.0.0.1:${CDP_PORT}/json/list`).then((r) => r.json());
    const optInfo = targets2.find((t) => t.id === optTarget.targetId);
    const optCdp = new CdpClient(optInfo.webSocketDebuggerUrl);
    await optCdp.connect();
    await optCdp.send('Runtime.enable');

    const optCheck = await optCdp.eval(`(async () => {
      // Trigger lookups for went & studies
      const went = await chrome.runtime.sendMessage({
        type: 'LOOKUP_TERM', requestId: 'o1', term: 'went',
        sentence: 'He went to school.', sourceLang: 'en', targetLang: 'zh-Hans', targetLangName: 'Simplified Chinese',
      });
      const studies = await chrome.runtime.sendMessage({
        type: 'LOOKUP_TERM', requestId: 'o2', term: 'studies',
        sentence: 'She studies hard.', sourceLang: 'en', targetLang: 'zh-Hans', targetLangName: 'Simplified Chinese',
      });
      // Wait briefly for background IndexedDB persistence if still running
      await new Promise(r => setTimeout(r, 1500));
      const beforeClear = await chrome.runtime.sendMessage({ type: 'GET_CACHE_STATS' });
      document.getElementById('clearCacheBtn').click();
      await new Promise(r => setTimeout(r, 400));
      const afterClear = await chrome.runtime.sendMessage({ type: 'GET_CACHE_STATS' });
      return {
        wentLemma: went.data?.lemma,
        studiesLemma: studies.data?.lemma,
        beforeClear: beforeClear.data,
        afterClear: afterClear.data,
      };
    })()`);
    console.log('Options & cache check:', JSON.stringify(optCheck, null, 2));
    optCdp.close();
  } finally {
    pageCdp?.close();
    browserCdp?.close();
    chrome.kill('SIGTERM');
  }
}

run().catch((err) => {
  console.error('[e2e] Fatal error:', err);
  process.exit(1);
});
