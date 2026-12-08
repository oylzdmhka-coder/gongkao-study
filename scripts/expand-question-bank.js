import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { yanyuPack } from './packs/yanyu-pack.js';
import { panduanPack } from './packs/panduan-pack.js';
import { shuliangPack } from './packs/shuliang-pack.js';
import { ziliaoPack } from './packs/ziliao-pack.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');

const VALID_MODULES = new Set([
  '常识判断',
  '言语理解',
  '数量关系',
  '判断推理',
  '资料分析',
]);

const GENERATED_ID_RE = /^(course-|yn-yy-|yn-pd-|yn-sl-|yn-zl-)/;

function normalizeStem(stem) {
  return String(stem || '')
    .replace(/\s+/g, ' ')
    .trim();
}

function validateQuestion(q, seenIds, seenStems) {
  assert.ok(q.id && typeof q.id === 'string', `Missing id`);
  assert.ok(!seenIds.has(q.id), `Duplicate id: ${q.id}`);
  seenIds.add(q.id);

  assert.ok(VALID_MODULES.has(q.module), `Invalid module on ${q.id}: ${q.module}`);
  assert.ok(typeof q.stem === 'string' && q.stem.trim().length > 0, `Empty stem on ${q.id}`);

  const normStem = normalizeStem(q.stem);
  if (GENERATED_ID_RE.test(q.id)) {
    assert.ok(!seenStems.has(normStem), `Duplicate stem on ${q.id}: ${normStem.slice(0, 40)}`);
  }
  seenStems.add(normStem);

  assert.ok(Array.isArray(q.options) && q.options.length === 4, `Options must be 4 on ${q.id}`);
  const optSet = new Set();
  for (const opt of q.options) {
    assert.ok(typeof opt === 'string' && opt.trim().length > 0, `Empty option on ${q.id}`);
    if (GENERATED_ID_RE.test(q.id)) {
      assert.ok(!optSet.has(opt.trim()), `Duplicate option on ${q.id}: ${opt}`);
    }
    optSet.add(opt.trim());
  }

  assert.ok(
    Number.isInteger(q.answer) && q.answer >= 0 && q.answer <= 3,
    `Invalid answer on ${q.id}: ${q.answer}`
  );
  assert.ok(
    typeof q.analysis === 'string' && q.analysis.trim().length > 0,
    `Empty analysis on ${q.id}`
  );
}

async function main() {
  const questionsPath = path.join(ROOT_DIR, 'data/questions.json');
  const coursesPath = path.join(ROOT_DIR, 'data/courses.json');

  const existingQuestions = JSON.parse(await fs.readFile(questionsPath, 'utf-8'));
  const courses = JSON.parse(await fs.readFile(coursesPath, 'utf-8'));

  const baseQuestions = existingQuestions.filter((q) => !GENERATED_ID_RE.test(q.id));

  const courseQuestions = [];
  for (const course of courses) {
    if (course.module === '申论') continue;
    const practice = Array.isArray(course.practice) ? course.practice : [];
    for (const p of practice) {
      courseQuestions.push({
        id: `course-${p.id}`,
        module: course.module,
        subType: p.tag || '微课随堂',
        difficulty: Number(course.lessonIndex) <= 1 ? '基础' : '进阶',
        stem: p.stem,
        options: p.options,
        answer: p.answer,
        analysis: p.analysis,
        keyPoint: `微课母题 · ${course.title}`,
      });
    }
  }

  const allPacks = [...yanyuPack, ...panduanPack, ...shuliangPack, ...ziliaoPack];
  const packQuestions = [];
  for (const item of allPacks) {
    if (item.module === '数量关系' || item.module === '资料分析') {
      assert.equal(typeof item.verify, 'function', `Missing verify() on ${item.id}`);
    }
    if (typeof item.verify === 'function') {
      item.verify();
    }
    const { verify, ...clean } = item;
    packQuestions.push(clean);
  }

  const combined = [...baseQuestions, ...courseQuestions, ...packQuestions];

  const seenIds = new Set();
  const seenStems = new Set();
  const counts = {};
  for (const q of combined) {
    validateQuestion(q, seenIds, seenStems);
    counts[q.module] = (counts[q.module] || 0) + 1;
  }

  await fs.writeFile(questionsPath, `${JSON.stringify(combined, null, 2)}\n`, 'utf-8');

  console.log(`Base questions: ${baseQuestions.length}`);
  console.log(`Course practice synced: ${courseQuestions.length}`);
  console.log(`New packs added: ${packQuestions.length}`);
  console.log(`Total questions written: ${combined.length}`);
  console.log('Module breakdown:', counts);
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
