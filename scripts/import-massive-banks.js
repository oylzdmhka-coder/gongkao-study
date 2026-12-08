import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');
const TXT_DIR = '/tmp/gongkao-pdf-txt';

const VALID_MODULES = new Set(['常识判断', '言语理解', '数量关系', '判断推理', '资料分析']);

const VISUAL_BAD_RE =
  /(\uFFFC|\uFFFD|下图|如图|上表|下表|右图|左图|柱状图|折线图|饼状图|饼图|雷达图|散点图|填入问号处|选择最合适的一个填入问号|从所给的四个选项中，选择最合适的一个)/;

const LEAKED_META_RE =
  /(故正确答案为|【解析】|参考答案[:：]|粉笔大数据|本题正确率为|易错项为|打开粉笔\s*APP)/;

function cleanCommonText(text) {
  return String(text || '')
    .replace(/\r/g, '')
    .replace(/<<<PAGE \d+>>>/g, '\n')
    .replace(/决战行测\s*5000\s*题\s*[·•]\s*[^\n]*/g, '')
    .replace(/更多上岸好课关注半月谈\s*App\s*\d*/g, '')
    .replace(/笔试\/面试\/真题考试资料，请加微信：\d+/g, '')
    .replace(/打开粉笔\s*APP[，,]?\s*扫一扫/g, '')
    .replace(/^\s*扫码关注\s*$/gm, '')
    .replace(/^\s*天明考公\s*$/gm, '')
    .replace(/^\s*序号\s+年份\s+题目(\s+解析)?\s*$/gm, '')
    .replace(/^\s*第?\s*\d+\s*页?\s*$/gm, '');
}

function joinWrappedLines(text) {
  const lines = String(text || '')
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l.length > 0);
  let out = '';
  for (let i = 0; i < lines.length; i++) {
    const cur = lines[i];
    if (!out) {
      out = cur;
      continue;
    }
    const keepBreak =
      /^(①|②|③|④|⑤|⑥|（[1-6一二三四五六]）|【资料】|材料[一二三四五六]?|填入|依次填入|这段|下列|根据上述|以下|问[:：]|将以上)/.test(
        cur
      ) || /[。？！：；”]$/.test(out);
    if (keepBreak) {
      out += '\n' + cur;
    } else {
      out += cur;
    }
  }
  return out.replace(/\n{3,}/g, '\n\n').trim();
}

function cleanOption(opt) {
  return String(opt || '')
    .replace(/\s+/g, ' ')
    .replace(/^[A-D][\.．、\s]+/, '')
    .trim();
}

function normalizeDedupKey(stem, optA) {
  const s = String(stem || '')
    .replace(/【资料】[\s\S]*?\n\n/, '')
    .replace(/^\s*（?\d{4}\s*[^）\n]{1,12}）?\s*/, '')
    .replace(/[^\u4e00-\u9fa5a-zA-Z0-9]/g, '')
    .slice(0, 48);
  const a = String(optA || '')
    .replace(/[^\u4e00-\u9fa5a-zA-Z0-9]/g, '')
    .slice(0, 18);
  return `${s}__${a}`;
}

function letterToIdx(ch) {
  const idx = 'ABCD'.indexOf(String(ch || '').trim().toUpperCase());
  return idx >= 0 ? idx : -1;
}

function extractOptionsFromBlock(blockText) {
  const text = String(blockText || '').replace(/\r/g, '');
  // Find positions of A. B. C. D. (supports A. A． A、)
  const re = /(?:^|[\s\n])([A-D])[\.．、]\s*/g;
  const markers = [];
  let m;
  while ((m = re.exec(text)) !== null) {
    const letter = m[1];
    const start = m.index + (m[0].length - m[0].trimStart().length);
    const contentStart = m.index + m[0].length;
    markers.push({ letter, start, contentStart });
  }
  // Find the last valid A -> B -> C -> D sequence
  for (let i = markers.length - 4; i >= 0; i--) {
    if (
      markers[i].letter === 'A' &&
      markers[i + 1].letter === 'B' &&
      markers[i + 2].letter === 'C' &&
      markers[i + 3].letter === 'D'
    ) {
      const a = markers[i];
      const b = markers[i + 1];
      const c = markers[i + 2];
      const d = markers[i + 3];
      const stem = joinWrappedLines(text.slice(0, a.start));
      const opts = [
        cleanOption(text.slice(a.contentStart, b.start)),
        cleanOption(text.slice(b.contentStart, c.start)),
        cleanOption(text.slice(c.contentStart, d.start)),
        cleanOption(text.slice(d.contentStart)),
      ];
      return { stem, options: opts };
    }
  }
  return null;
}

function validateCandidate(q) {
  if (!q || !VALID_MODULES.has(q.module)) return 'invalid_module';
  if (!q.stem || q.stem.length < 6 || q.stem.length > 2200) return 'bad_stem_len';
  if (VISUAL_BAD_RE.test(q.stem)) return 'visual_ref_stem';
  if (LEAKED_META_RE.test(q.stem)) return 'leaked_meta_stem';
  if (!Array.isArray(q.options) || q.options.length !== 4) return 'bad_options_count';
  const optSet = new Set();
  for (const o of q.options) {
    if (!o || o.length === 0 || o.length > 260) return 'bad_option_len';
    if (VISUAL_BAD_RE.test(o)) return 'visual_ref_opt';
    if (LEAKED_META_RE.test(o)) return 'leaked_meta_opt';
    if (/\b202[0-9]\s*年/.test(o) && o.length < 20) return 'year_leak_opt';
    if (optSet.has(o)) return 'dup_option';
    optSet.add(o);
  }
  if (!Number.isInteger(q.answer) || q.answer < 0 || q.answer > 3) return 'bad_answer';
  if (!q.analysis || q.analysis.length < 12) return 'bad_analysis';
  return null;
}

// ==================== 1. 半月谈 300 题 ====================
function parseBanyuetan(raw) {
  const cleaned = cleanCommonText(raw);
  const blocks = cleaned.split(/\n(?=\d{1,3}\.\s*(?:202|《|下列|关于|某|党的|习近平|我国|截至|为|在|“))/);
  const items = [];
  for (const blk of blocks) {
    const numMatch = blk.match(/^(\d{1,3})\.\s*([\s\S]+)$/);
    if (!numMatch) continue;
    const body = numMatch[2];
    const ansMatch = body.match(/\n答案[:：]\s*([A-D])\s*\n解析[:：]\s*([\s\S]+)$/);
    if (!ansMatch) continue;
    const ansIdx = letterToIdx(ansMatch[1]);
    const analysis = joinWrappedLines(ansMatch[2]);
    const qPart = body.slice(0, ansMatch.index);
    const parsed = extractOptionsFromBlock(qPart);
    if (!parsed) continue;
    items.push({
      module: '常识判断',
      subType: '政治理论',
      difficulty: '进阶',
      stem: parsed.stem,
      options: parsed.options,
      answer: ansIdx,
      analysis,
      keyPoint: '2027半月谈政治理论预测',
      source: '2027半月谈政治理论300题',
    });
  }
  return items;
}

// ==================== 2. 行测近六年精选 1300 题 ====================
function map1300SubType(sectionName) {
  if (sectionName.includes('逻辑填空')) return { module: '言语理解', subType: '逻辑填空' };
  if (sectionName.includes('阅读理解')) return { module: '言语理解', subType: '片段阅读' };
  if (sectionName.includes('语句表达')) return { module: '言语理解', subType: '语句表达' };
  if (sectionName.includes('类比推理')) return { module: '判断推理', subType: '类比推理' };
  if (sectionName.includes('定义判断')) return { module: '判断推理', subType: '定义判断' };
  if (sectionName.includes('逻辑判断')) return { module: '判断推理', subType: '逻辑判断' };
  if (sectionName.includes('数量关系')) return { module: '数量关系', subType: '综合数学运算' };
  return null;
}

function classifyShuliangSubType(stem, analysis) {
  const t = stem + ' ' + analysis;
  if (/工程|效率|甲队|乙队|施工|工作量/.test(t)) return '工程与行程';
  if (/速度|千米\/小时|相遇|追及|顺流|逆流|环形跑道|码头/.test(t)) return '工程与行程';
  if (/利润|成本|售价|定价|折|浓度|盐水|溶液/.test(t)) return '经济与浓度';
  if (/概率|排列|组合|多少种|选派|抽取/.test(t)) return '排列组合与概率';
  if (/面积|体积|周长|三角形|圆柱|圆锥|半径|容斥|至少.*都/.test(t)) return '几何与容斥';
  if (/年龄|最多|最少|至多|至少|不定方程|余数/.test(t)) return '方程与最值';
  return '综合数学运算';
}

function parse1300(qRaw, aRaw, sectionNames, defaultDifficultyMap = {}) {
  // Skip TOC by finding the last occurrence of first section header or after page 2
  function splitSections(raw, isAns) {
    const cleaned = cleanCommonText(raw);
    const lines = cleaned.split('\n');
    const secMap = new Map();
    let curSec = null;
    for (const line of lines) {
      const trimmed = line.trim();
      if (/\.{4,}|\d+\s*$/.test(trimmed) && trimmed.includes('..')) continue; // TOC line
      const matched = sectionNames.find((s) =>
        isAns ? trimmed === `${s}解析` : trimmed === s
      );
      if (matched) {
        curSec = matched;
        if (!secMap.has(curSec)) secMap.set(curSec, []);
        continue;
      }
      if (curSec) secMap.get(curSec).push(line);
    }
    return secMap;
  }

  const qSecs = splitSections(qRaw, false);
  const aSecs = splitSections(aRaw, true);
  const items = [];

  for (const sec of sectionNames) {
    const info = map1300SubType(sec);
    if (!info) continue;
    const qText = (qSecs.get(sec) || []).join('\n');
    const aText = (aSecs.get(sec) || []).join('\n');
    if (!qText || !aText) continue;

    const qMap = new Map();
    const qBlocks = qText.split(/\n(?=\d{1,3}[\.．]\s*)/);
    for (const blk of qBlocks) {
      const m = blk.match(/^(\d{1,3})[\.．]\s*([\s\S]+)$/);
      if (!m) continue;
      const parsed = extractOptionsFromBlock(m[2]);
      if (parsed) qMap.set(m[1], parsed);
    }

    const aMap = new Map();
    const aBlocks = aText.split(/\n(?=\d{1,3}[\.．]\s*)/);
    for (const blk of aBlocks) {
      const m = blk.match(/^(\d{1,3})[\.．]\s*([A-D])?\s*([\s\S]+)$/);
      if (!m) continue;
      const body = m[3];
      let ansChar = m[2];
      if (!ansChar) {
        const am = body.match(/(?:【答案】|故正确答案为)\s*([A-D])/);
        if (am) ansChar = am[1];
      }
      const ansIdx = letterToIdx(ansChar);
      const cleanAnal = joinWrappedLines(
        body.replace(/^【解析】\s*/, '').replace(/故正确答案为\s*[A-D][。.]?\s*$/, '')
      );
      if (ansIdx >= 0 && cleanAnal) aMap.set(m[1], { ansIdx, analysis: cleanAnal });
    }

    const diff = sec.includes('进阶') ? '进阶' : defaultDifficultyMap[sec] || '基础';
    for (const [num, qObj] of qMap.entries()) {
      const aObj = aMap.get(num);
      if (!aObj) continue;
      let subType = info.subType;
      if (info.module === '数量关系') {
        subType = classifyShuliangSubType(qObj.stem, aObj.analysis);
      }
      items.push({
        module: info.module,
        subType,
        difficulty: diff,
        stem: qObj.stem,
        options: qObj.options,
        answer: aObj.ansIdx,
        analysis: aObj.analysis,
        keyPoint: sec,
        source: '行测近六年精选1300题',
      });
    }
  }
  return items;
}

// ==================== 3. 粉笔 26 行测 5000 题新增 ====================
function mapFenbi26ChangshiSub(chap) {
  if (/政治|毛中特|习近平|党史|马哲/.test(chap)) return '政治理论';
  if (/法律/.test(chap)) return '法律常识';
  if (/人文|历史|文学|文化/.test(chap)) return '人文历史';
  if (/科技|地理|生活|物理|化学|生物/.test(chap)) return '科技地理';
  if (/经济|管理/.test(chap)) return '经济管理';
  return '综合常识';
}

function mapFenbi26PanduanSub(chap) {
  if (/类比/.test(chap)) return '类比推理';
  if (/定义/.test(chap)) return '定义判断';
  if (/逻辑/.test(chap)) return '逻辑判断';
  return null;
}

function mapFenbi26YanyuSub(chap) {
  if (/逻辑填空|实词|成语/.test(chap)) return '逻辑填空';
  if (/语句/.test(chap)) return '语句表达';
  return '片段阅读';
}

function parseFenbi26(qRaw, aRaw, moduleName) {
  function stripToc(raw) {
    const cleaned = cleanCommonText(raw);
    const idx = cleaned.search(/\n第一章\s+/);
    const afterFirst = idx >= 0 ? cleaned.slice(idx + 1) : cleaned;
    const idx2 = afterFirst.search(/\n第一章\s+/);
    return idx2 >= 0 ? afterFirst.slice(idx2) : cleaned;
  }

  const qText = stripToc(qRaw);
  const aText = stripToc(aRaw);

  function extractByChapterAndNum(txt, isAns) {
    const lines = txt.split('\n');
    let chap = '第一章';
    let sec = '';
    let kaodian = '';
    let tier = '';
    const entries = new Map();
    let curKey = null;
    let buf = [];
    const flush = () => {
      if (curKey && buf.length) {
        entries.set(curKey, (entries.get(curKey) || '') + '\n' + buf.join('\n'));
      }
      buf = [];
    };
    for (const line of lines) {
      const t = line.trim();
      if (/^第[一二三四五六七八九十]+章\s+/.test(t)) {
        flush();
        chap = t;
        sec = '';
        kaodian = '';
        tier = '';
        curKey = null;
        continue;
      }
      if (/^第[一二三四五六七八九十]+节\s*/.test(t)) {
        flush();
        sec = t;
        kaodian = '';
        tier = '';
        curKey = null;
        continue;
      }
      if (/^考点\s*\d+/.test(t)) {
        flush();
        kaodian = t;
        tier = '';
        curKey = null;
        continue;
      }
      if (/^（[一二]）\s*(?:夯实基础|高难进阶|提升进阶)/.test(t)) {
        flush();
        tier = t;
        curKey = null;
        continue;
      }
      if (/^决战真题$/.test(t)) {
        flush();
        curKey = null;
        continue;
      }
      const qm = t.match(
        isAns
          ? /^(\d{1,3})\.\s*【答案】([A-D])/
          : /^(\d{1,3})\.\s*(?:（\d{4}|[^\d])/
      );
      if (qm) {
        flush();
        curKey = `${chap}::${sec}::${kaodian}::${tier}::${qm[1]}`;
        buf.push(t);
        continue;
      }
      if (curKey) buf.push(line);
    }
    flush();
    return entries;
  }

  const qEntries = extractByChapterAndNum(qText, false);
  const aEntries = extractByChapterAndNum(aText, true);
  const items = [];

  for (const [key, qBlk] of qEntries.entries()) {
    const aBlk = aEntries.get(key);
    if (!aBlk) continue;
    const [chap] = key.split('::');
    if (moduleName === '判断推理' && /图形推理/.test(chap)) continue;

    const qBody = qBlk.replace(/^\s*\d{1,3}\.\s*/, '');
    const parsed = extractOptionsFromBlock(qBody);
    if (!parsed) continue;

    const am = aBlk.match(/【答案】([A-D])[。.]?[\s\S]*?【解析】([\s\S]+)$/);
    if (!am) continue;
    const ansIdx = letterToIdx(am[1]);
    const analysis = joinWrappedLines(
      am[2].replace(/故正确答案为\s*[A-D][。.]?[\s\S]*$/, '')
    );

    let subType = '综合';
    if (moduleName === '常识判断') subType = mapFenbi26ChangshiSub(chap);
    else if (moduleName === '判断推理') subType = mapFenbi26PanduanSub(chap);
    else if (moduleName === '言语理解') subType = mapFenbi26YanyuSub(chap);
    else if (moduleName === '数量关系') subType = classifyShuliangSubType(parsed.stem, analysis);

    if (!subType) continue;

    items.push({
      module: moduleName,
      subType,
      difficulty: '进阶',
      stem: parsed.stem,
      options: parsed.options,
      answer: ansIdx,
      analysis,
      keyPoint: chap.replace(/\s+/g, ' '),
      source: '粉笔26行测5000题新增',
    });
  }
  return items;
}

function parseFenbi26ZiliaoTextOnly(qRaw, aRaw) {
  function sliceChapter1(raw) {
    const cleaned = cleanCommonText(raw);
    const first = cleaned.search(/第一章\s+文字资料/);
    const second = first >= 0 ? cleaned.indexOf('第一章 文字资料', first + 10) : -1;
    const start = second >= 0 ? second : first;
    if (start < 0) return '';
    const end = cleaned.indexOf('第二章 表格资料', start);
    return end >= 0 ? cleaned.slice(start, end) : cleaned.slice(start);
  }

  const qCh1 = sliceChapter1(qRaw);
  const aCh1 = sliceChapter1(aRaw);

  // Split by group markers （一）, （二）, ...
  function splitGroups(txt) {
    const parts = txt.split(/\n(?=（[一二三四五六七八九十]+）\s*\n)/);
    return parts.filter((p) => /^（[一二三四五六七八九十]+）/.test(p.trim()));
  }

  const qGroups = splitGroups(qCh1);
  const aGroups = splitGroups(aCh1);
  const items = [];
  const count = Math.min(qGroups.length, aGroups.length);

  for (let gi = 0; gi < count; gi++) {
    const qg = qGroups[gi].replace(/^（[一二三四五六七八九十]+）\s*\n/, '');
    const ag = aGroups[gi].replace(/^（[一二三四五六七八九十]+）\s*\n/, '');
    const firstQIdx = qg.search(/\n1[\.．]\s*/);
    if (firstQIdx < 0) continue;
    const passage = joinWrappedLines(qg.slice(0, firstQIdx));
    if (!passage || passage.length < 40) continue;

    const qBlocks = qg.slice(firstQIdx + 1).split(/\n(?=\d[\.．]\s*)/);
    const aBlocks = ag.split(/\n(?=\d[\.．]\s*【答案】)/);

    const aMap = new Map();
    for (const ab of aBlocks) {
      const am = ab.match(/^(\d)[\.．]\s*【答案】([A-D])[。.]?[\s\S]*?【解析】([\s\S]+)$/);
      if (!am) continue;
      aMap.set(am[1], {
        ansIdx: letterToIdx(am[2]),
        analysis: joinWrappedLines(am[3].replace(/故正确答案为\s*[A-D][。.]?[\s\S]*$/, '')),
      });
    }

    for (const qb of qBlocks) {
      const qm = qb.match(/^(\d)[\.．]\s*([\s\S]+)$/);
      if (!qm) continue;
      const ans = aMap.get(qm[1]);
      if (!ans) continue;
      const parsed = extractOptionsFromBlock(qm[2]);
      if (!parsed) continue;
      items.push({
        module: '资料分析',
        subType: '文字资料真题',
        difficulty: '进阶',
        stem: `【资料】${passage}\n\n${parsed.stem}`,
        options: parsed.options,
        answer: ans.ansIdx,
        analysis: ans.analysis,
        keyPoint: '粉笔文字资料专项',
        source: '粉笔26行测5000题新增',
      });
    }
  }
  return items;
}

// ==================== 4. 言语理解专项 2000 题 ====================
function classifyYanyuSubType(stem, options) {
  if (/重新排列|语序正确|语序最恰当/.test(stem)) return '语句表达';
  if (/填入画横线处最恰当/.test(stem) && options.every((o) => o.length > 10)) return '语句表达';
  if (/接下来最可能|这段文字接下来/.test(stem)) return '语句表达';
  if (/依次填入|填入画横线/.test(stem) && options.every((o) => o.length <= 18)) return '逻辑填空';
  return '片段阅读';
}

function parseYanyu2000(qRaw, aRaw) {
  const qClean = cleanCommonText(qRaw);
  const aClean = cleanCommonText(aRaw);

  const qMap = new Map();
  for (const blk of qClean.split(/\n(?=\d{1,4}\.\s*)/)) {
    const m = blk.match(/^(\d{1,4})\.\s*([\s\S]+)$/);
    if (!m) continue;
    const parsed = extractOptionsFromBlock(m[2]);
    if (parsed) qMap.set(m[1], parsed);
  }

  const aMap = new Map();
  for (const blk of aClean.split(/\n(?=\d{1,4}、\s*参考答案)/)) {
    const m = blk.match(/^(\d{1,4})、\s*参考答案[:：]\s*([A-D])\s*\n([\s\S]+)$/);
    if (!m) continue;
    const ansIdx = letterToIdx(m[2]);
    const analysis = joinWrappedLines(
      m[3].replace(/^解析[:：]\s*/, '').replace(/故正确答案为\s*[A-D][。.]?\s*$/, '')
    );
    if (ansIdx >= 0 && analysis) aMap.set(m[1], { ansIdx, analysis });
  }

  const items = [];
  for (const [num, qObj] of qMap.entries()) {
    const aObj = aMap.get(num);
    if (!aObj) continue;
    items.push({
      module: '言语理解',
      subType: classifyYanyuSubType(qObj.stem, qObj.options),
      difficulty: '进阶',
      stem: qObj.stem,
      options: qObj.options,
      answer: aObj.ansIdx,
      analysis: aObj.analysis,
      keyPoint: '言语理解专项真题',
      source: '言语理解专项2000题',
    });
  }
  return items;
}

// ==================== 5. 千题册自包含答案本（类比2.0 / 片段1.0 / 语句1.0） ====================
function parseSelfContainedQiantice(raw, moduleName, subType, sourceName) {
  const cleaned = cleanCommonText(raw);
  // Skip TOC before first "序号 年份 题目"
  const startIdx = cleaned.indexOf('2024年');
  const body = startIdx >= 0 ? cleaned.slice(Math.max(0, startIdx - 120)) : cleaned;

  const blocks = body.split(/\n(?=\d{1,4}\s+20[12]\d年)/);
  const items = [];
  for (const blk of blocks) {
    const hm = blk.match(/^(\d{1,4})\s+(20[12]\d年[^\n]*)\n([\s\S]+)$/);
    if (!hm) continue;
    const rest = hm[3];
    const ansMatch = rest.match(/故正确答案为\s*([A-D])[。.]?/);
    if (!ansMatch) continue;
    const ansIdx = letterToIdx(ansMatch[1]);

    // Find D. option and split analysis after D option line
    const dPos = rest.search(/\nD[\.．、]/);
    if (dPos < 0) continue;
    const afterD = rest.slice(dPos + 1);
    const firstStepPos = afterD.search(
      /\n(?:第一步[:：]|逐一代入|对比选项|文段|本题|解析[:：]|【解析】|正确答案为|A\s*项[:：])/
    );
    if (firstStepPos < 0) continue;

    const qPart = rest.slice(0, dPos + 1 + firstStepPos);
    const analPart = afterD.slice(firstStepPos + 1, ansMatch.index - (dPos + 1) + ansMatch[0].length);
    const parsed = extractOptionsFromBlock(qPart);
    if (!parsed) continue;

    const analysis = joinWrappedLines(
      analPart.replace(/故正确答案为\s*[A-D][。.]?\s*$/, '')
    );

    items.push({
      module: moduleName,
      subType,
      difficulty: '进阶',
      stem: parsed.stem,
      options: parsed.options,
      answer: ansIdx,
      analysis: analysis || `故正确答案为 ${ansMatch[1]}。`,
      keyPoint: `${hm[2].trim()} · ${subType}`,
      source: sourceName,
    });
  }
  return items;
}

// ==================== 6. 逻辑判断千题册 2.0（题目本 + 答案1/2） ====================
function parseLuoji20(qRaw, a1Raw, a2Raw) {
  function stripAfterToc(raw) {
    const cleaned = cleanCommonText(raw);
    const m = cleaned.match(/逻辑判断千题册[—\-]+1\.1/);
    return m ? cleaned.slice(m.index) : cleaned;
  }

  const qText = stripAfterToc(qRaw);
  const aText = stripAfterToc(a1Raw) + '\n' + stripAfterToc(a2Raw);

  // Split qText into sections by "逻辑判断千题册—"
  const qMap = new Map();
  const qSecParts = qText.split(/\n(?=逻辑判断千题册[—\-]+)/);
  for (const part of qSecParts) {
    const lines = part.split('\n');
    const secTitle = (lines[0] || '').trim();
    const rest = lines.slice(1).join('\n');
    for (const blk of rest.split(/\n(?=\d{1,3}\s+20[12]\d\s*年)/)) {
      const m = blk.match(/^(\d{1,3})\s+(20[12]\d\s*年[^\n]*)\n([\s\S]+)$/);
      if (!m) continue;
      // Remove stray province/num lines like "省\n" or "市\n"
      const body = m[3].replace(/^(?:省|市|区|自治区)\s*\n/gm, '');
      const parsed = extractOptionsFromBlock(body);
      if (parsed) {
        qMap.set(`${secTitle}::${m[1]}`, { ...parsed, year: m[2].trim(), secTitle });
      }
    }
  }

  // Extract answers from aText: match "第一步：找出论点..." / "故正确答案为X" blocks
  const aMap = new Map();
  const aSecParts = aText.split(/\n(?=逻辑判断千题册[—\-]+)/);
  for (const part of aSecParts) {
    const lines = part.split('\n');
    const secTitle = (lines[0] || '').trim();
    const rest = lines.slice(1).join('\n');
    // Match each analysis ending with 故正确答案为X
    const blocks = rest.split(/故正确答案为\s*([A-D])[。.]?/);
    // Notice blocks[0], ans0, blocks[1], ans1...
    for (let i = 0; i + 1 < blocks.length; i += 2) {
      const chunk = blocks[i];
      const ansChar = blocks[i + 1];
      const numMatch = chunk.match(/(?:^|\n)(\d{1,3})\s*\n/);
      const stepIdx = chunk.search(/(?:第一步[:：]|逐一分析|题干|本题|翻译[:：])/);
      if (numMatch && stepIdx >= 0) {
        const anal = joinWrappedLines(chunk.slice(stepIdx));
        aMap.set(`${secTitle}::${numMatch[1]}`, {
          ansIdx: letterToIdx(ansChar),
          analysis: anal,
        });
      }
    }
  }

  const items = [];
  for (const [k, qObj] of qMap.entries()) {
    const aObj = aMap.get(k);
    if (!aObj) continue;
    items.push({
      module: '判断推理',
      subType: '逻辑判断',
      difficulty: '进阶',
      stem: qObj.stem,
      options: qObj.options,
      answer: aObj.ansIdx,
      analysis: aObj.analysis,
      keyPoint: qObj.secTitle.replace(/逻辑判断千题册[—\-]+/, ''),
      source: '逻辑判断千题册2.0',
    });
  }
  return items;
}

// ==================== Normalize existing 692 questions ====================
function normalizeExisting(q) {
  let source = q.source || '';
  if (!source) {
    if (/^yn202[345]-/.test(q.id)) source = '云南省考真题';
    else if (/^sz2026-/.test(q.id)) source = '2026四海时政';
    else source = '微课与精编母题';
  }

  let subType = q.subType || '综合';
  if (q.module === '常识判断') {
    if (/政治|理论/.test(subType)) subType = '政治理论';
    else if (/时政/.test(subType)) subType = '时政热点';
    else if (/法/.test(subType)) subType = '法律常识';
    else if (/人文|历史|文化|诗词/.test(subType)) subType = '人文历史';
    else if (/科技|地理|自然|生活/.test(subType)) subType = '科技地理';
    else if (/经济|管理/.test(subType)) subType = '经济管理';
    else subType = '综合常识';
  } else if (q.module === '言语理解') {
    if (/填空|成语|实词/.test(subType)) subType = '逻辑填空';
    else if (/语句|排序|接语/.test(subType)) subType = '语句表达';
    else subType = '片段阅读';
  } else if (q.module === '判断推理') {
    if (/类比/.test(subType)) subType = '类比推理';
    else if (/定义/.test(subType)) subType = '定义判断';
    else subType = '逻辑判断';
  } else if (q.module === '数量关系') {
    if (/工程|行程|流水|牛吃草/.test(subType)) subType = '工程与行程';
    else if (/经济|利润|溶液|浓度/.test(subType)) subType = '经济与浓度';
    else if (/排列|组合|概率|比赛/.test(subType)) subType = '排列组合与概率';
    else if (/几何|容斥/.test(subType)) subType = '几何与容斥';
    else if (/年龄|最值|方程|鸡兔|植树|星期|数列|余数|统筹/.test(subType)) subType = '方程与最值';
    else subType = '综合数学运算';
  } else if (q.module === '资料分析') {
    if (/文字/.test(subType)) subType = '文字资料真题';
    else if (/增长率|增长量|减少量|间隔|混合|拉动|年均|百分点/.test(subType)) subType = '增长率与增长量';
    else if (/比重|平均数|贡献率|十字/.test(subType)) subType = '比重与平均数';
    else if (/基期|现期|倍数|翻番|顺差|部分/.test(subType)) subType = '基期与倍数';
    else subType = '增长率与增长量';
  }

  return { ...q, subType, source };
}

async function readTxt(name) {
  return fs.readFile(path.join(TXT_DIR, name), 'utf-8');
}

async function main() {
  const questionsPath = path.join(ROOT_DIR, 'data/questions.json');
  const existingRaw = JSON.parse(await fs.readFile(questionsPath, 'utf-8'));
  const baseQuestions = existingRaw
    .filter((q) => !String(q.id).startsWith('imp-'))
    .map(normalizeExisting);

  const batches = [];

  // 1. 半月谈 300
  batches.push(['2027半月谈政治理论300题', parseBanyuetan(await readTxt('banyuetan300.txt'))]);

  // 2. 1300 精选
  batches.push([
    '行测近六年精选1300题-言语',
    parse1300(
      await readTxt('1300-yanyu-q.txt'),
      await readTxt('1300-yanyu-a.txt'),
      ['逻辑填空基础 75 题', '逻辑填空进阶 75 题', '阅读理解基础 65 题', '阅读理解进阶 65 题', '语句表达基础 60 题', '语句表达进阶 60 题']
    ),
  ]);
  batches.push([
    '行测近六年精选1300题-判断',
    parse1300(
      await readTxt('1300-panduan-q.txt'),
      await readTxt('1300-panduan-a.txt'),
      ['类比推理精选基础 65 题', '类比推理精选进阶 60 题', '定义判断精选基础 65 题', '定义判断精选进阶 60 题', '逻辑判断精选基础 65 题', '逻辑判断精选进阶 60 题']
    ),
  ]);
  batches.push([
    '行测近六年精选1300题-数量',
    parse1300(
      await readTxt('1300-shuliang-q.txt'),
      await readTxt('1300-shuliang-a.txt'),
      ['数量关系基础 125 题', '数量关系进阶 125 题']
    ),
  ]);

  // 3. 粉笔26新增
  batches.push([
    '粉笔26新增-常识',
    parseFenbi26(await readTxt('fb26-changshi-q.txt'), await readTxt('fb26-changshi-a.txt'), '常识判断'),
  ]);
  batches.push([
    '粉笔26新增-言语',
    parseFenbi26(await readTxt('fb26-yanyu-q.txt'), await readTxt('fb26-yanyu-a.txt'), '言语理解'),
  ]);
  batches.push([
    '粉笔26新增-判断',
    parseFenbi26(await readTxt('fb26-panduan-q.txt'), await readTxt('fb26-panduan-a.txt'), '判断推理'),
  ]);
  batches.push([
    '粉笔26新增-数量',
    parseFenbi26(await readTxt('fb26-shuliang-q.txt'), await readTxt('fb26-shuliang-a.txt'), '数量关系'),
  ]);
  batches.push([
    '粉笔26新增-资料文字',
    parseFenbi26ZiliaoTextOnly(await readTxt('fb26-ziliao-q.txt'), await readTxt('fb26-ziliao-a.txt')),
  ]);

  // 4. 言语 2000
  batches.push([
    '言语理解专项2000题',
    parseYanyu2000(await readTxt('yy2000-q.txt'), await readTxt('yy2000-a.txt')),
  ]);

  // 5. 千题册（单栏纯文本：类比推理千题册2.0）
  batches.push([
    '类比推理千题册2.0',
    parseSelfContainedQiantice(await readTxt('leibi20-a.txt'), '判断推理', '类比推理', '类比推理千题册2.0'),
  ]);

  // Deduplicate & validate
  const seenKeys = new Set();
  for (const q of baseQuestions) {
    seenKeys.add(normalizeDedupKey(q.stem, q.options[0]));
  }

  const finalList = [...baseQuestions];
  let impCounter = 1;
  const rejectStats = {};
  const batchSummary = [];

  for (const [label, candidates] of batches) {
    let kept = 0;
    let duped = 0;
    let rejected = 0;
    const samples = [];
    for (const c of candidates) {
      const err = validateCandidate(c);
      if (err) {
        rejected++;
        rejectStats[err] = (rejectStats[err] || 0) + 1;
        continue;
      }
      const dk = normalizeDedupKey(c.stem, c.options[0]);
      if (seenKeys.has(dk)) {
        duped++;
        continue;
      }
      seenKeys.add(dk);
      const q = {
        id: `imp-${impCounter++}`,
        module: c.module,
        subType: c.subType,
        difficulty: c.difficulty,
        stem: c.stem,
        options: c.options,
        answer: c.answer,
        analysis: c.analysis,
        keyPoint: c.keyPoint,
        source: c.source,
      };
      finalList.push(q);
      kept++;
      if (samples.length < 2) samples.push(q);
    }
    batchSummary.push({ label, raw: candidates.length, kept, duped, rejected, samples });
  }

  // Final strict check matching test/server.test.js
  for (const q of finalList) {
    assert.ok(q.id && VALID_MODULES.has(q.module));
    assert.ok(Array.isArray(q.options) && q.options.length === 4);
    assert.ok(Number.isInteger(q.answer) && q.answer >= 0 && q.answer <= 3);
    assert.ok(q.stem.trim().length > 0 && q.analysis.trim().length > 0);
  }

  // Write compact-per-line JSON array for readability & lean size
  const lines = finalList.map((q) => '  ' + JSON.stringify(q));
  await fs.writeFile(questionsPath, `[\n${lines.join(',\n')}\n]\n`, 'utf-8');

  console.log('\n=== Batch Summary ===');
  for (const b of batchSummary) {
    console.log(`${b.label}: raw=${b.raw}, kept=${b.kept}, duped=${b.duped}, rejected=${b.rejected}`);
  }
  console.log('\nReject reasons:', rejectStats);

  const byMod = {};
  const bySub = {};
  const bySource = {};
  for (const q of finalList) {
    byMod[q.module] = (byMod[q.module] || 0) + 1;
    const sk = `${q.module} > ${q.subType}`;
    bySub[sk] = (bySub[sk] || 0) + 1;
    bySource[q.source] = (bySource[q.source] || 0) + 1;
  }
  console.log('\nTotal questions:', finalList.length);
  console.log('By module:', byMod);
  console.log('By module > subType:', bySub);
  console.log('By source:', bySource);

  console.log('\n=== Spot Check Samples (first 1 per batch) ===');
  for (const b of batchSummary) {
    if (b.samples[0]) {
      const s = b.samples[0];
      console.log(`[${b.label}] (${s.module}/${s.subType}) ${s.stem.slice(0, 70)}... | A:${s.options[0].slice(0, 20)} | ans=${s.answer}`);
    }
  }
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
