import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, rm, mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRuntime } from '../lib/runtime.js';
import { writeConversionKey } from '../lib/settings.js';
import { fencedShare, looksDegenerate, PROSE_FLOOR, proseYield } from '../lib/util.js';

// 实测样本：382 页香港升学手册的文字层，119,266 字符里只有 13 个汉字。
// 这里取其代表性切片（页码残渣、孤立符号、裸网址、数字串）。
const BROKEN_TEXT = [
  'P.1',
  'P.2',
  '1 ',
  '}',
  'P.4',
  '}',
  'P.16',
  '}',
  'P.18',
  '}',
  ' - ',
  'P.19',
  '}',
  '2026/27',
  'P.23',
  '}',
  '1.',
  'P.48',
  '2.',
  'P.50',
  '332A----',
  '221A----',
  'https://www.hkicpa.org.hk/zh-HK/Become-a-Hong-Kong-CPA/Qualification-Programme/Pre-entry-education',
  'www.hkceec.hk',
  'www.chsi.com.cn',
  '2511 6323',
  '2895 4446',
  '2,000',
  ' 4,000',
  '28,00034,000',
].join('\n');

const CJK_PROSE = [
  '考生于 2026 年 12 月 1 日至 31 日期间登录招收香港中学文凭考试学生网上报名系统进行报名。',
  '报名时考生须按照要求输入报考基本信息，上传电子照片与相关身份证件，填写获奖经历及学习证明材料。',
  '所有通过审核的考生须于 1 月 31 日前缴付报名费用港币 460 元，并上传缴费凭证至报名系统。',
].join('\n');

const EN_PROSE = [
  'The welding power source must be installed on a stable surface and connected to a properly grounded receptacle.',
  'Before servicing the unit, disconnect input power and allow the capacitors to discharge for at least five minutes.',
].join('\n');

// 实测失败产物：106,062 字符，散文密度 0.115、围栏占比 0.494。
const DEGENERATE_MD = [
  '# 香港学生内地升学与专业资格资料汇编',
  '',
  '> 说明：原文存在大量页码、断行、勾选符号和表格残片。',
  '',
  '## 一、原文目录与页码索引',
  '',
  '- 原文开头为页码、目录残片：P.1、P.2、1、P.4、P.6 等；其中 P.23 附近出现“2026/27”。',
  '- 原文列有第1—165项目录编号，对应页码 P.48—P.374；条目名称在原文中缺失。',
  '',
  '## 二、残片',
  '',
  '```text',
  ...Array.from({ length: 40 }, (_, i) => `${210 + i}${210 + i}\n${210 + i}\n28,000\n34,000\n2026/27\n}`),
  '```',
  '',
  '## 三、专业资格',
  '',
  '- 出现“HKICPA”“QP”“GAA11”“QP1043”“2025”“95QP”“88”等。',
  '- 原文含条款式编号：14A、14C、14F、8D、9D、9E 等；具体条文内容缺失。',
].join('\n');

const NORMAL_MD = [
  '# 弧焊设备 第1部分：焊接电源',
  '',
  '## 5 试验条件',
  '',
  '5.1 除非另有规定，试验应在环境温度 10 ℃ 至 40 ℃ 之间进行。',
  '5.2 试验用的测量仪器准确度应不低于 ±1.5%，并且应在校准有效期内使用。',
  '5.3 焊接电源应按照制造商说明书的要求连接，冷却系统应保持正常工作状态。',
  '',
  '## 6 保护电路',
  '',
  '6.1 焊接电源应装设保护电路，当输出端发生短路时应在 0.1 s 内切断输出。',
  '6.2 保护装置动作后，应能手动复位；复位前不得自动重新接通输出。',
].join('\n');

test('proseYield marks a CID-broken text layer as unusable', () => {
  const ratio = proseYield(BROKEN_TEXT);
  assert.ok(ratio < PROSE_FLOOR, `broken layer kept ${ratio.toFixed(3)} of solid text`);
  assert.ok(ratio < 0.1, `expected near zero, got ${ratio.toFixed(3)}`);
});

test('proseYield separates real prose from fragments', () => {
  assert.ok(proseYield(CJK_PROSE) > 0.7, `chinese prose ${proseYield(CJK_PROSE).toFixed(3)}`);
  assert.ok(proseYield(EN_PROSE) > 0.8, `english prose ${proseYield(EN_PROSE).toFixed(3)}`);
  // 网址、邮箱、HTML 标签不应把比例抬起来
  assert.ok(proseYield('<p>https://example.com/a/b/c</p> a@b.co') < 0.2);
  assert.equal(proseYield(''), 0);
});

test('fencedShare measures dumped raw fragments', () => {
  assert.ok(fencedShare(DEGENERATE_MD) > 0.3, String(fencedShare(DEGENERATE_MD)));
  assert.equal(fencedShare(NORMAL_MD), 0);
  assert.equal(fencedShare(''), 0);
});

test('looksDegenerate flags the fragment inventory but not real conversions', () => {
  const bad = looksDegenerate(DEGENERATE_MD);
  assert.equal(bad.degenerate, true);
  assert.ok(bad.prose < 0.2, `prose ${bad.prose.toFixed(3)}`);
  const good = looksDegenerate(NORMAL_MD);
  assert.equal(good.degenerate, false);
  // 纯数据表格（没有围栏倾倒）不能误报
  const table = ['# 名单', '', '| 院校 | 省市 |', '|---|---|', ...Array.from({ length: 60 }, () => '| 大学 | 北京 |')].join('\n');
  assert.equal(looksDegenerate(table).degenerate, false);
});

function makeContext() {
  const records = new Map();
  return {
    get(name) {
      if (name === 'credentials') {
        return {
          async readRecord(key) {
            return records.get(key);
          },
          async modifyRecord(key, mutate) {
            const next = await mutate(records.get(key));
            if (next !== undefined) records.set(key, next);
            return next;
          },
          async deleteRecord(key) {
            records.delete(key);
          },
        };
      }
      if (name === 'webStartup') return { trustedHosts: [] };
      if (name === 'agentDefaultModel') return { currentSelection: () => ({ provider: 'p', model: 'm' }) };
      return undefined;
    },
    effect(callback) {
      const disposer = callback();
      return typeof disposer === 'function' ? disposer : () => {};
    },
    on() {
      return () => {};
    },
    logger: { error() {}, warn() {}, debug() {}, info() {} },
    webServer: { register: () => () => {} },
    tools: { register: () => () => {} },
    systemPrompt: { section: () => () => {} },
  };
}

function onePagePdf() {
  let out = '%PDF-1.4\n';
  out += '1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n';
  out += '2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n';
  out += '3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 100] >>\nendobj\n';
  return Buffer.from(`${out}%%EOF`, 'latin1');
}

/** 造一篇「文字层废了」的 PDF：抽出的文本几乎全是数字、符号和裸网址。 */
async function addBrokenPdf(runtime, kbId, dataDir, name = 'broken.pdf') {
  const { doc: created } = await runtime.store.addFile({ kbId, name, mime: 'application/pdf', buffer: onePagePdf() });
  const textRel = `text/${created.id}.txt`;
  await mkdir(join(dataDir, kbId, 'text'), { recursive: true });
  await writeFile(join(dataDir, kbId, textRel), BROKEN_TEXT, 'utf8');
  // addFile 对没有文字层的 PDF 不会落 textPath，这里手工补成「能抽出字符但全是残渣」的状态。
  // 注意 addFile 返回的是公开副本，必须改库里那一份。
  const { doc } = await runtime.store.getDoc(kbId, created.id);
  Object.assign(doc, {
    textPath: textRel,
    chars: BROKEN_TEXT.length,
    sourceChars: BROKEN_TEXT.length,
    textQuality: 0.999,
    status: 'imported',
    error: null,
  });
  await runtime.store.flush();
  return doc;
}

async function waitJob(runtime, jobId, attempts = 100) {
  let job = runtime.getJob(jobId);
  for (let i = 0; i < attempts && job.status === 'running'; i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 50));
    job = runtime.getJob(jobId);
  }
  return job;
}

async function setup() {
  const dataDir = await mkdtemp(join(tmpdir(), 'dsh-kb-textlayer-'));
  const ctx = makeContext();
  const runtime = createRuntime({ ctx, config: { dataDir } });
  await runtime.ready();
  const kb = await runtime.store.createKb({ title: 'textlayer' });
  return { runtime, kb, ctx, dataDir };
}

test('a broken text layer is refused instead of being converted into a fragment inventory', async () => {
  const { runtime, kb, dataDir } = await setup();
  try {
    // 没有任何转化模型：不能悄悄把这个文字层当正文转成 Markdown。
    const doc = await addBrokenPdf(runtime, kb.id, dataDir);
    const { job } = await runtime.startConversion(kb.id, doc.id);
    const finished = await waitJob(runtime, job.id);
    assert.equal(finished.status, 'error');
    assert.equal(finished.error.code, 'text-layer-unusable');
    assert.match(finished.error.message, /散文密度/);
    const { doc: after } = await runtime.store.getDoc(kb.id, doc.id);
    assert.ok(!after.mdPath, '退化文字层绝不能产出转化文件');
  } finally {
    await rm(dataDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  }
});

test('a broken text layer is refused even when auto vision fallback is off', async () => {
  const { runtime, kb, ctx, dataDir } = await setup();
  try {
    await runtime.settings.update({
      baseURL: 'https://api.example.com/v1',
      model: 'm',
      visionModel: 'vl',
      vision: true,
      verify: false,
      autoVisionFallback: false,
    });
    await writeConversionKey(ctx, 'sk');
    const doc = await addBrokenPdf(runtime, kb.id, dataDir);
    const { job } = await runtime.startConversion(kb.id, doc.id);
    const finished = await waitJob(runtime, job.id);
    assert.equal(finished.status, 'error');
    assert.equal(finished.error.code, 'text-layer-unusable');
    assert.match(finished.error.message, /自动视觉兜底/);
  } finally {
    await rm(dataDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  }
});

test('a healthy PDF text layer still converts through the text path', async () => {
  const { runtime, kb, ctx, dataDir } = await setup();
  try {
    await runtime.settings.update({
      baseURL: 'http://127.0.0.1:9/v1',
      model: 'm',
      visionModel: 'vl',
      vision: true,
      verify: false,
    });
    await writeConversionKey(ctx, 'sk');
    const { doc: created } = await runtime.store.addFile({ kbId: kb.id, name: 'prose.pdf', mime: 'application/pdf', buffer: onePagePdf() });
    const textRel = `text/${created.id}.txt`;
    await mkdir(join(dataDir, kb.id, 'text'), { recursive: true });
    await writeFile(join(dataDir, kb.id, textRel), CJK_PROSE.repeat(20), 'utf8');
    const { doc } = await runtime.store.getDoc(kb.id, created.id);
    Object.assign(doc, { textPath: textRel, chars: CJK_PROSE.length * 20, sourceChars: CJK_PROSE.length * 20, textQuality: 0.999, status: 'imported' });
    await runtime.store.flush();

    const { job } = await runtime.startConversion(kb.id, doc.id);
    const finished = await waitJob(runtime, job.id);
    // 正常文字层不会被误判成退化：这里因为模型连不通而失败，但绝不是 text-layer-unusable。
    assert.notEqual(finished.error?.code, 'text-layer-unusable');
    const { doc: after } = await runtime.store.getDoc(kb.id, doc.id);
    assert.ok(!after.mdPath);
  } finally {
    await rm(dataDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  }
});
