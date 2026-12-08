import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import os from 'node:os';
import { Readable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { createAppServer, createRequestHandler } from '../server.js';
import {
  SYNC_FILENAME,
  buildSyncPayload,
  mergeSyncState,
  findSyncGistInList,
  findOrCreateSyncGist,
  pullFromGist,
  pushToGist,
} from '../public/sync.js';
import { buildPages } from '../scripts/build-pages.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');

function request(handler, { method = 'GET', url, body } = {}) {
  return new Promise((resolve, reject) => {
    const payload =
      body !== undefined ? [Buffer.from(JSON.stringify(body), 'utf-8')] : [];
    const req = Readable.from(payload);
    req.method = method;
    req.url = url;
    req.headers = { 'content-type': 'application/json' };
    req.destroy = () => {};

    let status = 200;
    let headers = {};
    const chunks = [];

    const res = {
      writeHead(code, hdrs = {}) {
        status = code;
        headers = hdrs;
      },
      end(chunk) {
        if (chunk !== undefined && chunk !== null) {
          chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
        }
        const rawBuffer = Buffer.concat(chunks);
        resolve({
          status,
          headers,
          text() {
            return rawBuffer.toString('utf-8');
          },
          json() {
            return JSON.parse(rawBuffer.toString('utf-8'));
          },
        });
      },
    };

    Promise.resolve(handler(req, res)).catch(reject);
  });
}

test('data files integrity check', async () => {
  const questions = JSON.parse(
    await fs.readFile(path.join(ROOT_DIR, 'data/questions.json'), 'utf-8')
  );
  assert.ok(Array.isArray(questions));
  assert.ok(questions.length >= 250, 'Expected at least 250 questions');

  const expectedModules = new Set([
    '常识判断',
    '言语理解',
    '数量关系',
    '判断推理',
    '资料分析',
  ]);
  const seenModules = new Set();

  for (const q of questions) {
    assert.ok(q.id);
    assert.ok(expectedModules.has(q.module), `Unexpected module: ${q.module}`);
    seenModules.add(q.module);
    assert.ok(typeof q.stem === 'string' && q.stem.trim().length > 0);
    assert.ok(Array.isArray(q.options) && q.options.length === 4);
    assert.ok(Number.isInteger(q.answer) && q.answer >= 0 && q.answer <= 3);
    assert.ok(typeof q.analysis === 'string' && q.analysis.trim().length > 0);
  }
  assert.equal(seenModules.size, 5);

  const speedMath = JSON.parse(
    await fs.readFile(path.join(ROOT_DIR, 'data/speed_math.json'), 'utf-8')
  );
  assert.ok(Array.isArray(speedMath.fractions) && speedMath.fractions.length > 0);
  assert.ok(Array.isArray(speedMath.formulas) && speedMath.formulas.length > 0);

  const essays = JSON.parse(
    await fs.readFile(path.join(ROOT_DIR, 'data/essays.json'), 'utf-8')
  );
  assert.ok(Array.isArray(essays.normativeTerms));
  assert.ok(Array.isArray(essays.templates) && essays.templates.length >= 8);
  assert.ok(Array.isArray(essays.materials) && essays.materials.length >= 20);
  assert.ok(Array.isArray(essays.drafts));
  assert.ok(Array.isArray(essays.pastPapers) && essays.pastPapers.length >= 4);
  for (const paper of essays.pastPapers) {
    assert.ok(paper.id && paper.title);
    assert.ok(Array.isArray(paper.questions) && paper.questions.length >= 2);
    for (const pq of paper.questions) {
      assert.ok(pq.prompt && pq.referenceAnswer);
    }
  }

  const progress = JSON.parse(
    await fs.readFile(path.join(ROOT_DIR, 'data/progress.json'), 'utf-8')
  );
  assert.ok(typeof progress.examName === 'string');
  assert.ok(Array.isArray(progress.tasks));

  const courses = JSON.parse(
    await fs.readFile(path.join(ROOT_DIR, 'data/courses.json'), 'utf-8')
  );
  assert.ok(Array.isArray(courses) && courses.length >= 20);
  const courseMods = new Set();
  for (const lesson of courses) {
    assert.ok(lesson.id && lesson.title);
    courseMods.add(lesson.module);
    assert.ok(Array.isArray(lesson.sections) && lesson.sections.length > 0);
    assert.ok(Array.isArray(lesson.practice) && lesson.practice.length > 0);
    for (const q of lesson.practice) {
      assert.ok(Array.isArray(q.options) && q.options.length === 4);
      assert.ok(Number.isInteger(q.answer) && q.answer >= 0 && q.answer <= 3);
      assert.ok(typeof q.analysis === 'string' && q.analysis.trim().length > 0);
    }
  }
  assert.equal(courseMods.size, 5);

  const srv = createAppServer();
  assert.ok(srv instanceof http.Server);
});

test('API integration tests in isolated temp workspace', async (t) => {
  const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'gongkao-test-'));
  const tmpData = path.join(tmpRoot, 'data');
  const tmpNotes = path.join(tmpRoot, 'notes');
  await fs.cp(path.join(ROOT_DIR, 'data'), tmpData, { recursive: true });
  await fs.cp(path.join(ROOT_DIR, 'notes'), tmpNotes, { recursive: true });

  const handler = createRequestHandler({
    dataDir: tmpData,
    notesDir: tmpNotes,
    publicDir: path.join(ROOT_DIR, 'public'),
  });

  t.after(async () => {
    await fs.rm(tmpRoot, { recursive: true, force: true });
  });

  // 1. GET / and GET /api/bootstrap
  const htmlRes = await request(handler, { url: '/' });
  assert.equal(htmlRes.status, 200);
  const htmlText = htmlRes.text();
  assert.ok(htmlText.includes('公考备考工作台'));

  const bootRes = await request(handler, { url: '/api/bootstrap' });
  assert.equal(bootRes.status, 200);
  const boot = bootRes.json();
  assert.ok(boot.questions.length >= 25);
  assert.ok(Array.isArray(boot.courses) && boot.courses.length >= 3);
  assert.ok(boot.notesList.length >= 6);

  // 2. POST /api/practice/submit records session and populates mistakes
  const submitRes = await request(handler, {
    method: 'POST',
    url: '/api/practice/submit',
    body: {
      module: '数量关系',
      mode: '逐题练习',
      durationSec: 120,
      answers: [
        { questionId: 'q-sl-1', selected: 1, correct: true },
        { questionId: 'q-sl-2', selected: 0, correct: false },
      ],
    },
  });
  assert.equal(submitRes.status, 200);
  const submitted = submitRes.json();
  assert.equal(submitted.summary.correct, 1);
  assert.equal(submitted.summary.total, 2);
  assert.ok(submitted.mistakes.some((m) => m.questionId === 'q-sl-2'));

  // 3. PATCH & DELETE /api/mistakes/:id
  const patchRes = await request(handler, {
    method: 'PATCH',
    url: '/api/mistakes/q-sl-2',
    body: { reason: '计算粗心', note: '注意单位换算', mastered: true },
  });
  assert.equal(patchRes.status, 200);
  const patched = patchRes.json();
  assert.equal(patched.mistake.mastered, true);
  assert.equal(patched.mistake.reason, '计算粗心');

  const delMistakeRes = await request(handler, {
    method: 'DELETE',
    url: '/api/mistakes/q-sl-2',
  });
  assert.equal(delMistakeRes.status, 200);
  const afterDel = delMistakeRes.json();
  assert.equal(afterDel.mistakes.length, 0);

  // 4. POST /api/questions
  const addQRes = await request(handler, {
    method: 'POST',
    url: '/api/questions',
    body: {
      module: '常识判断',
      subType: '时政',
      difficulty: '基础',
      stem: '测试新增题目题干',
      options: ['选项A', '选项B', '选项C', '选项D'],
      answer: 2,
      analysis: '测试解析',
      keyPoint: '测试考点',
    },
  });
  assert.equal(addQRes.status, 201);
  const addedQ = addQRes.json();
  assert.equal(addedQ.added.length, 1);
  assert.equal(addedQ.total, boot.questions.length + 1);

  // 5. Drafts CRUD
  const createDraftRes = await request(handler, {
    method: 'POST',
    url: '/api/essays/drafts',
    body: {
      title: '测试草稿',
      questionType: '综合分析',
      targetWords: 350,
      content: '初步内容',
    },
  });
  assert.equal(createDraftRes.status, 201);
  const { draft } = createDraftRes.json();

  const updateDraftRes = await request(handler, {
    method: 'PUT',
    url: `/api/essays/drafts/${draft.id}`,
    body: { content: '更新后的申论内容' },
  });
  assert.equal(updateDraftRes.status, 200);
  const updatedDraft = updateDraftRes.json();
  assert.equal(updatedDraft.draft.content, '更新后的申论内容');

  const delDraftRes = await request(handler, {
    method: 'DELETE',
    url: `/api/essays/drafts/${draft.id}`,
  });
  assert.equal(delDraftRes.status, 200);

  // 5.5 POST /api/casual/answer (wrong auto-adds to mistakes; forceMistake adds right answer)
  const casualWrongRes = await request(handler, {
    method: 'POST',
    url: '/api/casual/answer',
    body: { questionId: 'q-cs-1', selected: 0, correct: false },
  });
  assert.equal(casualWrongRes.status, 200);
  const casualWrong = casualWrongRes.json();
  assert.ok(casualWrong.progress.seenQuestionIds.includes('q-cs-1'));
  assert.equal(casualWrong.progress.casualStats.total, 1);
  assert.ok(casualWrong.mistakes.some((m) => m.questionId === 'q-cs-1'));

  const casualForceRes = await request(handler, {
    method: 'POST',
    url: '/api/casual/answer',
    body: { questionId: 'q-cs-2', selected: 1, correct: true, forceMistake: true },
  });
  assert.equal(casualForceRes.status, 200);
  const casualForce = casualForceRes.json();
  assert.ok(casualForce.mistakes.some((m) => m.questionId === 'q-cs-2'));

  // 6. Notes GET/PUT and path traversal protection
  const putNoteRes = await request(handler, {
    method: 'PUT',
    url: '/api/notes/99-test.md',
    body: { content: '# 测试笔记\n\n正文内容' },
  });
  assert.equal(putNoteRes.status, 200);

  const getNoteRes = await request(handler, {
    url: '/api/notes/99-test.md',
  });
  assert.equal(getNoteRes.status, 200);
  const noteData = getNoteRes.json();
  assert.ok(noteData.content.includes('# 测试笔记'));

  const traversalRes = await request(handler, {
    url: '/api/notes/..%2Fpackage.json',
  });
  assert.ok(traversalRes.status === 400 || traversalRes.status === 403);
});

test('sync.js payload, merge, and mocked Gist API tests', async () => {
  const payload = buildSyncPayload({
    progress: { streakDays: 5, examName: '云南省考' },
    mistakes: [{ questionId: 'q-cs-1', wrongCount: 2, mastered: false }],
    customQuestions: [
      {
        id: 'q-custom-1',
        module: '常识判断',
        stem: '云南省情测试题',
        options: ['A', 'B', 'C', 'D'],
        answer: 0,
      },
    ],
    drafts: [{ id: 'd-1', title: '草稿1', content: '内容' }],
    customMaterials: [{ id: 'mat-custom-1', theme: '云南省情', title: '素材', quote: '金句' }],
    customNotes: { '99-custom.md': '# 自定义笔记\n\n内容' },
    updatedAt: '2026-12-07T08:00:00.000Z',
  });
  assert.equal(payload.schemaVersion, 1);
  assert.equal(payload.updatedAt, '2026-12-07T08:00:00.000Z');

  const baseData = {
    progress: { streakDays: 0, examName: '默认' },
    questions: [{ id: 'q-cs-1', module: '常识判断', stem: '内置题' }],
    mistakes: [],
    essays: {
      normativeTerms: [{ category: '对策', colloquial: 'a', formal: 'b' }],
      templates: [{ id: 'tpl-1', type: '倡议书' }],
      pastPapers: [{ id: 'yn-sl-2024-zs', title: '2024州市卷', questions: [] }],
      materials: [{ id: 'mat-1', theme: '基层', title: '内置素材', quote: 'q' }],
      drafts: [],
    },
    notesList: [{ filename: '01-备考总规划.md', title: '备考总规划' }],
  };

  const merged = mergeSyncState(baseData, payload);
  assert.equal(merged.questions.length, 2);
  assert.equal(merged.essays.materials.length, 2);
  assert.equal(merged.essays.pastPapers.length, 1);
  assert.equal(merged.essays.drafts.length, 1);
  assert.equal(merged.progress.streakDays, 5);
  assert.equal(merged.mistakes.length, 1);
  assert.equal(merged.notesList.length, 2);
  assert.ok(merged.notesList.some((n) => n.filename === '99-custom.md'));

  // findSyncGistInList
  const found = findSyncGistInList([
    { id: 'g-other', files: { 'other.txt': {} } },
    { id: 'g-sync', files: { [SYNC_FILENAME]: {} } },
  ]);
  assert.equal(found.id, 'g-sync');

  // Mocked fetchImpl for findOrCreateSyncGist, pullFromGist, pushToGist
  const calls = [];
  const mockFetch = async (url, init = {}) => {
    calls.push({ url, method: init.method || 'GET', body: init.body });
    if (url.includes('/gists?per_page=100')) {
      return {
        ok: true,
        status: 200,
        async json() {
          return [];
        },
      };
    }
    if (url === 'https://api.github.com/gists' && init.method === 'POST') {
      return {
        ok: true,
        status: 201,
        async json() {
          return { id: 'new-gist-123' };
        },
      };
    }
    if (url === 'https://api.github.com/gists/new-gist-123' && init.method === 'GET') {
      return {
        ok: true,
        status: 200,
        async json() {
          return {
            id: 'new-gist-123',
            files: { [SYNC_FILENAME]: { content: JSON.stringify(payload) } },
          };
        },
      };
    }
    if (url === 'https://api.github.com/gists/new-gist-123' && init.method === 'PATCH') {
      return {
        ok: true,
        status: 200,
        async json() {
          return { id: 'new-gist-123' };
        },
      };
    }
    throw new Error(`Unexpected mockFetch call: ${init.method} ${url}`);
  };

  const created = await findOrCreateSyncGist({
    token: 'test-token',
    initialPayload: payload,
    fetchImpl: mockFetch,
  });
  assert.equal(created.gistId, 'new-gist-123');
  assert.equal(created.created, true);

  const pulled = await pullFromGist({
    token: 'test-token',
    gistId: 'new-gist-123',
    fetchImpl: mockFetch,
  });
  assert.equal(pulled.progress.examName, '云南省考');

  await pushToGist({
    token: 'test-token',
    gistId: 'new-gist-123',
    payload,
    fetchImpl: mockFetch,
  });
  assert.ok(calls.some((c) => c.method === 'PATCH'));
});

test('buildPages generates static GitHub Pages output with relative paths', async (t) => {
  const tmpOut = await fs.mkdtemp(path.join(os.tmpdir(), 'gongkao-pages-'));
  t.after(async () => {
    await fs.rm(tmpOut, { recursive: true, force: true });
  });

  const res = await buildPages({ rootDir: ROOT_DIR, outDir: tmpOut });
  assert.ok(res.notesCount >= 5);

  const expectedFiles = [
    'index.html',
    'styles.css',
    'app.js',
    'sync.js',
    'sw.js',
    'manifest.webmanifest',
    'icon.svg',
    '.nojekyll',
    'data/questions.json',
    'data/progress.json',
    'data/courses.json',
    'notes/index.json',
  ];
  for (const rel of expectedFiles) {
    const stat = await fs.stat(path.join(tmpOut, rel));
    assert.ok(stat.isFile(), `Missing generated file: ${rel}`);
  }

  const indexHtml = await fs.readFile(path.join(tmpOut, 'index.html'), 'utf-8');
  assert.ok(indexHtml.includes('./styles.css'));
  assert.ok(indexHtml.includes('./app.js'));
  assert.ok(indexHtml.includes('./manifest.webmanifest'));
  assert.ok(indexHtml.includes('id="layout-toggle-btn"'));
  assert.ok(indexHtml.includes('id="theme-toggle-btn"'));
  assert.ok(indexHtml.includes('id="bottom-nav"'));
  assert.ok(indexHtml.includes('data-view="casual"'));

  const notesIndex = JSON.parse(
    await fs.readFile(path.join(tmpOut, 'notes/index.json'), 'utf-8')
  );
  assert.ok(Array.isArray(notesIndex) && notesIndex.length >= 6);
  assert.ok(notesIndex.some((n) => n.filename === '06-iPad与GoodNotes保姆级使用手册.md'));
});
