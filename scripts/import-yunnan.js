import { execFileSync } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');
const EXAM_DIR = path.join(
  ROOT_DIR,
  'materials/云南公务员考试真题——行测03-25PDF版'
);

const LETTER_TO_IDX = { A: 0, B: 1, C: 2, D: 3 };
const VISUAL_SKIP_RE =
  /(下图|如图所示|左图|右图|折线图|柱状图|饼图|统计图|统计表|表格|图形|空白处|正方体|立方体|展开图|截面图|三视图|俯视图|立体图|黑块|阴影部分)/;

function extractPdfText(pdfPath) {
  const swiftCode = `
import Foundation
import PDFKit
let url = URL(fileURLWithPath: CommandLine.arguments[1])
if let doc = PDFDocument(url: url) {
  for i in 0..<doc.pageCount {
    if let s = doc.page(at: i)?.string {
      print(s)
    }
  }
}
`;
  return execFileSync('swift', ['-e', swiftCode, pdfPath], {
    maxBuffer: 50 * 1024 * 1024,
    encoding: 'utf-8',
  });
}

function extractDocxText(docxPath) {
  return execFileSync('textutil', ['-convert', 'txt', '-stdout', docxPath], {
    maxBuffer: 50 * 1024 * 1024,
    encoding: 'utf-8',
  });
}

function cleanText(raw) {
  return raw
    .replace(/\r/g, '\n')
    .replace(/（认准\s*TB：[^）]+）/g, '')
    .replace(/第\s*\d+\s*页\s*，\s*共\s*\d+\s*页/g, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function joinWrappedLines(text) {
  const lines = text
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);
  let out = '';
  for (const line of lines) {
    if (!out) {
      out = line;
    } else if (/^[①②③④⑤⑥⑦⑧⑨⑩]/.test(line)) {
      out += '\n' + line;
    } else if (/[。？！：；”]$/.test(out)) {
      out += '\n' + line;
    } else {
      out += line;
    }
  }
  return out;
}

function detectSectionModule(line) {
  if (/常识判断/.test(line)) return '常识判断';
  if (/言语理解/.test(line)) return '言语理解';
  if (/数量关系/.test(line)) return '数量关系';
  if (/判断推理/.test(line)) return '判断推理';
  if (/资料分析/.test(line)) return '资料分析';
  return null;
}

function parseOptionsBlock(block) {
  // Find A., B., C., D. markers
  const re = /(?:^|[\s\n])([ABCD])[\.．、]\s*/g;
  const matches = [...block.matchAll(re)];
  if (matches.length < 4) return null;

  // Take the last 4 A/B/C/D sequence in order A, B, C, D
  let startIdx = -1;
  for (let i = 0; i <= matches.length - 4; i += 1) {
    if (
      matches[i][1] === 'A' &&
      matches[i + 1][1] === 'B' &&
      matches[i + 2][1] === 'C' &&
      matches[i + 3][1] === 'D'
    ) {
      startIdx = i;
    }
  }
  if (startIdx === -1) return null;

  const mA = matches[startIdx];
  const mB = matches[startIdx + 1];
  const mC = matches[startIdx + 2];
  const mD = matches[startIdx + 3];

  const stemRaw = block.slice(0, mA.index).trim();
  const optA = block.slice(mA.index + mA[0].length, mB.index).trim();
  const optB = block.slice(mB.index + mB[0].length, mC.index).trim();
  const optC = block.slice(mC.index + mC[0].length, mD.index).trim();
  const optD = block.slice(mD.index + mD[0].length).trim();

  const stem = joinWrappedLines(stemRaw);
  const options = [optA, optB, optC, optD].map((o) =>
    o.replace(/\n+/g, ' ').replace(/\s{2,}/g, ' ').trim()
  );

  if (!stem || stem.length < 10 || stem.length > 800) return null;
  if (options.some((o) => !o || o.length > 180)) return null;
  return { stem, options };
}

function parseQuestionsFromText(rawText) {
  const text = cleanText(rawText);
  const lines = text.split('\n');
  const map = new Map();

  let currentModule = '常识判断';
  let currentNum = null;
  let buffer = [];
  let skipGraphicSection = false;

  const flush = () => {
    if (currentNum !== null && buffer.length > 0 && !skipGraphicSection) {
      const joined = buffer.join('\n');
      const parsed = parseOptionsBlock(joined);
      if (parsed) {
        map.set(currentNum, {
          num: currentNum,
          module: currentModule,
          ...parsed,
        });
      }
    }
    buffer = [];
  };

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;

    // Detect section headers
    if (
      /^[一二三四五六][\.、\s]/.test(line) ||
      /^(常识判断|言语理解与表达|数量关系|判断推理|资料分析)/.test(line)
    ) {
      const mod = detectSectionModule(line);
      if (mod) {
        flush();
        currentNum = null;
        currentModule = mod;
        skipGraphicSection = false;
        continue;
      }
    }

    if (/图形推理/.test(line) && line.length < 40) {
      flush();
      currentNum = null;
      skipGraphicSection = true;
      continue;
    }
    if (/(定义判断|类比推理|逻辑判断)/.test(line) && line.length < 40) {
      flush();
      currentNum = null;
      skipGraphicSection = false;
      continue;
    }

    const qMatch = line.match(/^(\d{1,3})[\.．]\s*(.*)$/);
    if (qMatch) {
      const n = Number(qMatch[1]);
      if (n >= 1 && n <= 135) {
        flush();
        currentNum = n;
        if (qMatch[2]) buffer.push(qMatch[2]);
        continue;
      }
    }

    if (currentNum !== null) {
      buffer.push(line);
    }
  }
  flush();
  return map;
}

function parseAnswers2023(rawText) {
  const text = cleanText(rawText);
  const map = new Map();
  const re = /第【(\d{1,3})】题\s+正确答案:【([ABCD])】\s*解析([\s\S]*?)(?=第【\d{1,3}】题|$)/g;
  for (const m of text.matchAll(re)) {
    const num = Number(m[1]);
    const answer = LETTER_TO_IDX[m[2]];
    const analysis = joinWrappedLines(m[3].trim());
    if (analysis.length >= 10) {
      map.set(num, { answer, analysis });
    }
  }
  return map;
}

function parseAnswers2024(rawText) {
  const text = cleanText(rawText);
  const map = new Map();
  const re = /【解析\s*(\d{1,3})—正确答案\s*([ABCD])】([\s\S]*?)(?=【解析\s*\d{1,3}—正确答案|$)/g;
  for (const m of text.matchAll(re)) {
    const num = Number(m[1]);
    const answer = LETTER_TO_IDX[m[2]];
    const analysis = joinWrappedLines(m[3].trim());
    if (analysis.length >= 10) {
      map.set(num, { answer, analysis });
    }
  }
  return map;
}

function parseAnswers2025(rawText) {
  const text = cleanText(rawText);
  const map = new Map();
  const re = /题目(\d{1,3})解析([\s\S]*?)(?=题目\d{1,3}解析|$)/g;
  for (const m of text.matchAll(re)) {
    const num = Number(m[1]);
    const body = m[2].trim();
    const ansMatch = body.match(/故正确答案为\s*([ABCD])/);
    if (!ansMatch) continue;
    const answer = LETTER_TO_IDX[ansMatch[1]];
    const analysis = joinWrappedLines(body);
    if (analysis.length >= 10) {
      map.set(num, { answer, analysis });
    }
  }
  return map;
}

function buildYearQuestions({ year, qMap, aMap }) {
  const results = [];
  for (const [num, q] of [...qMap.entries()].sort((a, b) => a[0] - b[0])) {
    if (q.module === '资料分析') continue; // 图表类资料分析适合 GoodNotes 原卷做
    const a = aMap.get(num);
    if (!a) continue;
    const combined = `${q.stem} ${q.options.join(' ')}`;
    if (VISUAL_SKIP_RE.test(combined)) continue;
    if (/[ABCD][\.．、]/.test(q.stem)) continue;
    if (/^[0-9\.]+[倍元米吨件人]/.test(q.stem) || /^[，。、；：]/.test(q.stem)) continue;
    if (/^[A-D]$/.test(q.options[0]) && /^[A-D]$/.test(q.options[1])) continue;

    results.push({
      id: `yn${year}-q${num}`,
      module: q.module,
      subType: `${year}云南省考真题`,
      difficulty: '真题',
      stem: q.stem,
      options: q.options,
      answer: a.answer,
      analysis: a.analysis,
      keyPoint: `${year}云南省考 · 第${num}题`,
    });
  }
  return results;
}

async function main() {
  const questionsPath = path.join(ROOT_DIR, 'data/questions.json');
  const existing = JSON.parse(await fs.readFile(questionsPath, 'utf-8'));
  const starter = existing.filter((q) => !String(q.id).startsWith('yn'));

  const q2023 = parseQuestionsFromText(
    extractPdfText(
      path.join(EXAM_DIR, '题目/2023年云南公务员录用考试《行测》题.pdf')
    )
  );
  const a2023 = parseAnswers2023(
    extractPdfText(
      path.join(
        EXAM_DIR,
        '答案及解析/2023年云南公务员录用考试《行测》题及答案解析.pdf'
      )
    )
  );

  const q2024 = parseQuestionsFromText(
    extractPdfText(
      path.join(
        EXAM_DIR,
        '题目/2024年云南公务员录用考试《行测》题（网友回忆版）.pdf'
      )
    )
  );
  const a2024 = parseAnswers2024(
    extractPdfText(
      path.join(
        EXAM_DIR,
        '答案及解析/2024年云南省公务员录用考试《行测》答案及解析.pdf'
      )
    )
  );

  const q2025 = parseQuestionsFromText(
    extractPdfText(
      path.join(EXAM_DIR, '题目/2025年云南省公务员录用考试《行测》题.pdf')
    )
  );
  const a2025 = parseAnswers2025(
    extractDocxText(
      path.join(
        EXAM_DIR,
        '答案及解析/2025年云南省公务员录用考试《行测》答案及解析.docx'
      )
    )
  );

  const imported2023 = buildYearQuestions({ year: 2023, qMap: q2023, aMap: a2023 });
  const imported2024 = buildYearQuestions({ year: 2024, qMap: q2024, aMap: a2024 });
  const imported2025 = buildYearQuestions({ year: 2025, qMap: q2025, aMap: a2025 });

  const all = [...starter, ...imported2023, ...imported2024, ...imported2025];
  await fs.writeFile(questionsPath, JSON.stringify(all, null, 2) + '\n', 'utf-8');

  const byMod = {};
  for (const q of all) {
    byMod[q.module] = (byMod[q.module] || 0) + 1;
  }
  console.log(
    `Imported: 2023=${imported2023.length}, 2024=${imported2024.length}, 2025=${imported2025.length}`
  );
  console.log(`Total questions: ${all.length}`, byMod);
  for (const sample of [
    imported2023[0],
    imported2023[25],
    imported2024[0],
    imported2024[35],
    imported2025[0],
  ].filter(Boolean)) {
    console.log('--- SAMPLE ---', sample.id, sample.module, 'Ans:', sample.answer);
    console.log(sample.stem.slice(0, 100));
    console.log('Opts:', sample.options.join(' | ').slice(0, 100));
  }
}

main();
