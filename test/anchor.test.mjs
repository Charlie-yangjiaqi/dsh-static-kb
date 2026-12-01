import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { KnowledgeStore } from '../lib/store.js';

async function withStore(fn) {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-kb-anchor-'));
  const store = new KnowledgeStore({ dataDir: dir });
  try {
    await fn(store);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

const FILLER = `${'本指南由教育局與中國教育交流（港澳）中心合作編印，內容涵蓋報名辦法、院校巡禮與升學資助。'.repeat(6)}\n\n`;

// 封面目录里有「校園生活與支援」，学费表在 2000 字之后。
// 旧实现把片段锚在「生活」二字最早出现的位置（封面），引用因此指向封面。
const GUIDE = `# 指南

## 封面

封面卷軸所列章節：內地升學概況、校園生活與支援、出路銜接。

${FILLER}${FILLER}

## 學費及生活費水平

| 項目 | 金額 |
| --- | --- |
| 學費 | 人民幣5,000元 / 年 |
| 生活費 | 約人民幣2,000元 / 月 |

${FILLER}
`;

async function readyDoc(store, text, title = '指南') {
  const kb = await store.createKb({ title: '锚点库' });
  const { doc } = await store.addText({ kbId: kb.id, title, text });
  await store.saveConverted({ kbId: kb.id, docId: doc.id, title, markdown: text, summary: '升学指南', tags: ['升学'] });
  return { kb, doc };
}

test('snippet anchors on the tuition table, not the cover chapter list', async () => {
  await withStore(async (store) => {
    const { kb } = await readyDoc(store, GUIDE);
    const result = await store.search({ kbId: kb.id, query: '學費及生活費水平', limit: 3 });
    assert.equal(result.results.length, 1);
    const { snippet } = result.results[0];
    assert.match(snippet, /5,000/, `片段没落在学费表: ${snippet}`);
    assert.doesNotMatch(snippet, /校園生活與支援/, `片段仍锚在封面: ${snippet}`);
  });
});

test('a simplified-Chinese query still anchors on the traditional table', async () => {
  await withStore(async (store) => {
    const { kb } = await readyDoc(store, GUIDE);
    // 整词在繁体文里匹配不到，能命中的只有「生活」「水平」；靠「附近命中词最多」定位到学费表。
    const result = await store.search({ kbId: kb.id, query: '学费及生活费水平', limit: 3 });
    assert.equal(result.results.length, 1);
    const { snippet } = result.results[0];
    assert.match(snippet, /学费|學費|5,000/, `片段没落在学费表: ${snippet}`);
    assert.doesNotMatch(snippet, /校園生活與支援/, `片段仍锚在封面: ${snippet}`);
  });
});

test('single-term queries keep a usable snippet', async () => {
  await withStore(async (store) => {
    const { kb } = await readyDoc(store, GUIDE);
    const result = await store.search({ kbId: kb.id, query: '生活費', limit: 3 });
    assert.equal(result.results.length, 1);
    assert.match(result.results[0].snippet, /生活費/);
  });
});

test('scoring still ranks the document that actually contains the phrase first', async () => {
  await withStore(async (store) => {
    const kb = await store.createKb({ title: '排序库' });
    const a = await store.addText({ kbId: kb.id, title: '甲', text: '学费及生活费水平详见下表。' });
    await store.saveConverted({ kbId: kb.id, docId: a.doc.id, title: '甲', markdown: '学费及生活费水平详见下表。', summary: '', tags: [] });
    const b = await store.addText({ kbId: kb.id, title: '乙', text: '无关文本，只提到学费两个字。' });
    await store.saveConverted({ kbId: kb.id, docId: b.doc.id, title: '乙', markdown: '无关文本，只提到学费两个字。', summary: '', tags: [] });
    const result = await store.search({ kbId: kb.id, query: '学费及生活费水平', limit: 3 });
    assert.ok(result.results.length >= 1);
    assert.equal(result.results[0].title, '甲');
  });
});
