import {
  isExtensionContextInvalidatedError,
  isExtensionContextValid,
  notifyExtensionContextInvalidated,
} from '../shared/extension-context';
import { formatTimestamp } from '../shared/segmenter';
import type { BgRequest, BgResponse, VocabItem } from '../shared/types';
import {
  buildVideoJumpUrl,
  exportVocabToAnkiTsv,
  exportVocabToCsv,
  filterVocabItems,
} from '../shared/vocab';

async function sendBg<T>(msg: BgRequest): Promise<T> {
  if (!isExtensionContextValid()) {
    notifyExtensionContextInvalidated();
    return undefined as T;
  }
  try {
    const resp = (await chrome.runtime.sendMessage(msg)) as BgResponse;
    if (!resp || !resp.ok) {
      throw new Error(resp?.error || '后台请求失败');
    }
    return resp.data as T;
  } catch (err) {
    if (isExtensionContextInvalidatedError(err)) {
      notifyExtensionContextInvalidated();
      return undefined as T;
    }
    throw err;
  }
}

function downloadTextFile(filename: string, content: string, mimeType: string): void {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function speakText(text: string): void {
  if (!('speechSynthesis' in window) || !text.trim()) return;
  try {
    window.speechSynthesis.cancel();
    const utter = new SpeechSynthesisUtterance(text);
    utter.lang = 'en-US';
    utter.rate = 0.95;
    window.speechSynthesis.speak(utter);
  } catch {
    // ignore
  }
}

function formatDate(ts: number): string {
  try {
    return new Date(ts).toLocaleString();
  } catch {
    return '';
  }
}

async function init(): Promise<void> {
  const totalBadge = document.getElementById('totalBadge')!;
  const searchInput = document.getElementById('searchInput') as HTMLInputElement;
  const selectAllCheckbox = document.getElementById('selectAllCheckbox') as HTMLInputElement;
  const bulkDeleteBtn = document.getElementById('bulkDeleteBtn') as HTMLButtonElement;
  const exportCsvBtn = document.getElementById('exportCsvBtn') as HTMLButtonElement;
  const exportTsvBtn = document.getElementById('exportTsvBtn') as HTMLButtonElement;
  const openOptionsBtn = document.getElementById('openOptionsBtn') as HTMLButtonElement;
  const statusMsg = document.getElementById('statusMsg')!;
  const listEl = document.getElementById('vocabList')!;

  let allItems: VocabItem[] = [];
  let visibleItems: VocabItem[] = [];
  const selectedKeys = new Set<string>();

  function updateSelectionUi(): void {
    bulkDeleteBtn.disabled = selectedKeys.size === 0;
    bulkDeleteBtn.textContent =
      selectedKeys.size > 0 ? `批量删除 (${selectedKeys.size})` : '批量删除';
    selectAllCheckbox.checked =
      visibleItems.length > 0 && visibleItems.every((it) => selectedKeys.has(it.key));
  }

  function render(): void {
    visibleItems = filterVocabItems(allItems, searchInput.value);
    totalBadge.textContent = String(allItems.length);
    listEl.innerHTML = '';

    if (visibleItems.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'empty-state';
      empty.textContent =
        allItems.length === 0
          ? '生词本还是空的。在 YouTube 字幕侧栏或画面字幕中查词后点击“☆ 收藏”即可加入。'
          : '没有匹配的生词条目。';
      listEl.appendChild(empty);
      updateSelectionUi();
      return;
    }

    const frag = document.createDocumentFragment();
    for (const item of visibleItems) {
      const card = document.createElement('article');
      card.className = 'vocab-card';

      const cb = document.createElement('input');
      cb.type = 'checkbox';
      cb.className = 'card-check';
      cb.checked = selectedKeys.has(item.key);
      cb.addEventListener('change', () => {
        if (cb.checked) selectedKeys.add(item.key);
        else selectedKeys.delete(item.key);
        updateSelectionUi();
      });

      const body = document.createElement('div');
      body.className = 'card-body';

      const head = document.createElement('div');
      head.className = 'card-head';

      const wordLine = document.createElement('div');
      wordLine.className = 'word-line';

      const wordTitle = document.createElement('span');
      wordTitle.className = 'word-title';
      wordTitle.textContent = item.word;
      wordLine.appendChild(wordTitle);

      if (item.lemma && item.lemma.toLowerCase() !== item.wordLower) {
        const lemmaEl = document.createElement('span');
        lemmaEl.className = 'lemma-pill';
        lemmaEl.textContent = `原形: ${item.lemma}`;
        wordLine.appendChild(lemmaEl);
      }

      if (item.phonetic) {
        const ph = document.createElement('span');
        ph.className = 'phonetic';
        ph.textContent = item.phonetic;
        wordLine.appendChild(ph);
      }

      if (item.pos) {
        const pos = document.createElement('span');
        pos.className = 'pos-pill';
        pos.textContent = item.pos;
        wordLine.appendChild(pos);
      }

      const src = document.createElement('span');
      src.className = 'source-pill';
      src.textContent =
        item.source === 'llm' ? '大模型' : item.source === 'chrome' ? 'Chrome 翻译' : '离线词典';
      wordLine.appendChild(src);

      const actions = document.createElement('div');
      actions.className = 'card-actions';

      const speakWordBtn = document.createElement('button');
      speakWordBtn.type = 'button';
      speakWordBtn.className = 'btn-secondary btn-sm';
      speakWordBtn.title = '朗读单词';
      speakWordBtn.textContent = '🔊';
      speakWordBtn.addEventListener('click', () => speakText(item.word));

      const delBtn = document.createElement('button');
      delBtn.type = 'button';
      delBtn.className = 'btn-ghost btn-sm';
      delBtn.textContent = '删除';
      delBtn.addEventListener('click', async () => {
        await sendBg({ type: 'VOCAB_DELETE', keys: [item.key] });
        selectedKeys.delete(item.key);
        allItems = allItems.filter((x) => x.key !== item.key);
        statusMsg.textContent = `已删除 “${item.word}”`;
        render();
      });

      actions.append(speakWordBtn, delBtn);
      head.append(wordLine, actions);
      body.appendChild(head);

      if (item.contextMeaning) {
        const ctx = document.createElement('div');
        ctx.className = 'context-meaning';
        ctx.textContent = `语境释义：${item.contextMeaning}`;
        body.appendChild(ctx);
      }

      if (item.meaning) {
        const meaning = document.createElement('div');
        meaning.className = 'meaning-block';
        meaning.textContent = item.meaning;
        body.appendChild(meaning);
      }

      // Example sentence + pronunciation button
      const sentBox = document.createElement('div');
      sentBox.className = 'sentence-box';
      const sentRow = document.createElement('div');
      sentRow.className = 'sentence-row';

      const sentOrig = document.createElement('div');
      sentOrig.className = 'sentence-orig';
      sentOrig.textContent = item.sentence;

      const speakSentBtn = document.createElement('button');
      speakSentBtn.type = 'button';
      speakSentBtn.className = 'btn-secondary btn-sm';
      speakSentBtn.title = '朗读例句';
      speakSentBtn.textContent = '🔊 例句';
      speakSentBtn.addEventListener('click', () => speakText(item.sentence));

      sentRow.append(sentOrig, speakSentBtn);
      sentBox.appendChild(sentRow);

      if (item.translation) {
        const sentTrans = document.createElement('div');
        sentTrans.className = 'sentence-trans';
        sentTrans.textContent = item.translation;
        sentBox.appendChild(sentTrans);
      }
      body.appendChild(sentBox);

      // Footer: video title + jump link + created time
      const footer = document.createElement('div');
      footer.className = 'card-footer';

      const metaLeft = document.createElement('span');
      const titleText = item.videoTitle || item.videoId;
      metaLeft.textContent = `${titleText} · ${formatTimestamp(item.startTime)} · 收藏于 ${formatDate(item.createdAt)}`;

      const jumpLink = document.createElement('a');
      jumpLink.className = 'jump-link';
      jumpLink.href = buildVideoJumpUrl(item.videoId, item.startTime);
      jumpLink.target = '_blank';
      jumpLink.rel = 'noopener noreferrer';
      jumpLink.textContent = '回到视频 ↗';

      footer.append(metaLeft, jumpLink);
      body.appendChild(footer);

      card.append(cb, body);
      frag.appendChild(card);
    }

    listEl.appendChild(frag);
    updateSelectionUi();
  }

  async function loadAll(): Promise<void> {
    allItems = await sendBg<VocabItem[]>({ type: 'VOCAB_LIST' });
    render();
  }

  searchInput.addEventListener('input', () => render());

  selectAllCheckbox.addEventListener('change', () => {
    if (selectAllCheckbox.checked) {
      for (const it of visibleItems) selectedKeys.add(it.key);
    } else {
      for (const it of visibleItems) selectedKeys.delete(it.key);
    }
    render();
  });

  bulkDeleteBtn.addEventListener('click', async () => {
    const keys = Array.from(selectedKeys);
    if (keys.length === 0) return;
    await sendBg({ type: 'VOCAB_DELETE', keys });
    const deletedSet = new Set(keys);
    allItems = allItems.filter((it) => !deletedSet.has(it.key));
    selectedKeys.clear();
    statusMsg.textContent = `已批量删除 ${keys.length} 条生词`;
    render();
  });

  const dateTag = () => new Date().toISOString().slice(0, 10).replace(/-/g, '');

  exportCsvBtn.addEventListener('click', () => {
    const target = visibleItems.length > 0 ? visibleItems : allItems;
    if (target.length === 0) {
      statusMsg.textContent = '当前没有可导出的生词';
      return;
    }
    const csv = exportVocabToCsv(target);
    downloadTextFile(`youtube-vocab-${dateTag()}.csv`, csv, 'text/csv;charset=utf-8');
    statusMsg.textContent = `已导出 ${target.length} 条生词为 CSV（UTF-8 带 BOM）`;
  });

  exportTsvBtn.addEventListener('click', () => {
    const target = visibleItems.length > 0 ? visibleItems : allItems;
    if (target.length === 0) {
      statusMsg.textContent = '当前没有可导出的生词';
      return;
    }
    const tsv = exportVocabToAnkiTsv(target);
    downloadTextFile(`youtube-vocab-anki-${dateTag()}.tsv`, tsv, 'text/tab-separated-values;charset=utf-8');
    statusMsg.textContent = `已导出 ${target.length} 条生词为 Anki TSV`;
  });

  openOptionsBtn.addEventListener('click', () => {
    if (!isExtensionContextValid()) {
      notifyExtensionContextInvalidated();
      return;
    }
    void chrome.runtime.openOptionsPage();
  });

  await loadAll();
}

void init();
