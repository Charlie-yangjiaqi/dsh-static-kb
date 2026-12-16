import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { KnowledgeStore } from '../lib/store.js';

async function withStore(fn) {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-kb-source-'));
  const store = new KnowledgeStore({ dataDir: dir });
  try {
    await store.ensureLoaded();
    await fn(store, dir);
  } finally {
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
}

test('pasted text keeps both its raw original and its normalized text', async () => {
  await withStore(async (store, dir) => {
    const kb = await store.createKb({ title: '原文库' });
    const original = 'AAAA第一行原文。\r\n\r\n\r\n\r\n第四段，行尾两个空格  ';
    const { doc } = await store.addText({ kbId: kb.id, title: '粘贴原文', text: original });
    assert.equal(doc.hasRaw, true);
    assert.equal(doc.hasText, true);
    assert.equal(doc.bytes, Buffer.byteLength(original, 'utf8'));

    const { doc: stored } = await store.getDoc(kb.id, doc.id);
    assert.equal(stored.rawPath, `raw/${doc.id}.txt`);
    assert.equal(stored.textPath, `text/${doc.id}.txt`);
    assert.equal(await readFile(join(dir, kb.id, stored.rawPath), 'utf8'), original);
    assert.equal(
      await readFile(join(dir, kb.id, stored.textPath), 'utf8'),
      'AAAA第一行原文。\n\n\n第四段，行尾两个空格',
    );
    assert.match((await store.readRawText(kb.id, doc.id)).text, /AAAA第一行原文/);
  });
});

test('preview after conversion shows the original text, not the converted Markdown', async () => {
  await withStore(async (store) => {
    const kb = await store.createKb({ title: '预览库' });
    const { doc } = await store.addText({
      kbId: kb.id,
      title: '原文标题',
      text: '原文内容：这是用户粘贴的文字。\n\n第二段原文。',
    });
    const saved = await store.saveConverted({
      kbId: kb.id,
      docId: doc.id,
      title: '转化标题',
      markdown: '# 转化标题\n\n这是模型改写后的内容。',
      summary: '摘要',
      tags: ['标签'],
    });
    assert.equal(saved.status, 'ready');

    const preview = await store.readPreview(kb.id, doc.id, { limit: 2000 });
    assert.match(preview.text, /这是用户粘贴的文字/);
    assert.doesNotMatch(preview.text, /模型改写后的内容/);
    assert.equal(preview.doc.hasMarkdown, true);
    const markdown = await store.readMarkdown(kb.id, doc.id);
    assert.match(markdown.text, /模型改写后的内容/);
  });
});

test('an uploaded TXT keeps its raw file and previews the source text after conversion', async () => {
  await withStore(async (store, dir) => {
    const kb = await store.createKb({ title: 'TXT 库' });
    const original = 'TXT 原文第一行。\r\nTXT 原文第二行。\r\n';
    const { doc } = await store.addFile({ kbId: kb.id, name: '笔记.txt', buffer: Buffer.from(original, 'utf8') });
    const { doc: stored } = await store.getDoc(kb.id, doc.id);
    assert.equal(typeof stored.rawPath, 'string');
    assert.equal(await readFile(join(dir, kb.id, stored.rawPath), 'utf8'), original);

    await store.saveConverted({
      kbId: kb.id,
      docId: doc.id,
      title: '整理版标题',
      markdown: '# 整理版标题\n\n模型整理后的内容。',
    });
    const preview = await store.readPreview(kb.id, doc.id, { limit: 2000 });
    assert.match(preview.text, /TXT 原文第一行/);
    assert.doesNotMatch(preview.text, /模型整理后的内容/);
  });
});

test('legacy documents without rawPath get a raw copy when metadata is checked', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-kb-legacy-'));
  try {
    const store = new KnowledgeStore({ dataDir: dir });
    await store.ensureLoaded();
    const kb = await store.createKb({ title: '旧粘贴库' });
    const { doc } = await store.addText({ kbId: kb.id, title: '旧的粘贴', text: '旧版粘贴的原文。' });
    // 模拟旧版本：raw 文件不存在，rawPath 被清空。
    await rm(join(dir, kb.id, 'raw', `${doc.id}.txt`), { force: true });
    const { doc: stored } = await store.getDoc(kb.id, doc.id);
    stored.rawPath = null;
    await store.flush();

    const reopened = new KnowledgeStore({ dataDir: dir });
    await reopened.ensureLoaded();
    const listed = await reopened.listDocs(kb.id);
    assert.equal(listed[0].hasRaw, true);
    const { doc: migrated } = await reopened.getDoc(kb.id, doc.id);
    assert.equal(migrated.rawPath, `raw/${doc.id}.txt`);
    assert.equal(await readFile(join(dir, kb.id, migrated.rawPath), 'utf8'), '旧版粘贴的原文。');
  } finally {
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});
