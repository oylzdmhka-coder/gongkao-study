import { execFileSync } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');
const MATERIALS_DIR = path.join(ROOT_DIR, 'materials');
const LETTER_TO_IDX = { A: 0, B: 1, C: 2, D: 3 };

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

function cleanShizhengText(raw) {
  return raw
    .replace(/\r/g, '\n')
    .replace(/关注“花生十三”公众号[^\n]*/g, '')
    .replace(/（联系微：[^）]+）/g, '')
    .replace(/第\s*\d+\s*页\s*，\s*共\s*\d+\s*页/g, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function joinWrapped(text) {
  const lines = text
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);
  let out = '';
  for (const line of lines) {
    if (!out) out = line;
    else if (/^[①②③④⑤⑥⑦⑧⑨⑩]/.test(line) || /[。？！：；”]$/.test(out)) {
      out += '\n' + line;
    } else {
      out += line;
    }
  }
  return out;
}

function parseOptionsBlock(block) {
  const re = /(?:^|[\s\n])([ABCD])[\.．、]\s*/g;
  const matches = [...block.matchAll(re)];
  if (matches.length < 4) return null;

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

  const stem = joinWrapped(stemRaw);
  const options = [optA, optB, optC, optD].map((o) =>
    o.replace(/\n+/g, ' ').replace(/\s{2,}/g, ' ').trim()
  );

  if (!stem || stem.length < 10 || stem.length > 750) return null;
  if (/[ABCD][\.．、]/.test(stem)) return null;
  if (/(下图|如图所示|左图|右图|表格)/.test(stem)) return null;
  if (options.some((o) => !o || o.length > 180)) return null;
  return { stem, options };
}

function parseShizhengQuestions(rawText) {
  const text = cleanShizhengText(rawText);
  const lines = text.split('\n');
  const map = new Map();
  let curNum = null;
  let buf = [];

  const flush = () => {
    if (curNum !== null && buf.length > 0) {
      const parsed = parseOptionsBlock(buf.join('\n'));
      if (parsed) map.set(curNum, parsed);
    }
    buf = [];
  };

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;
    const m = line.match(/^(\d{1,2})[\.．、]\s*(.*)$/);
    if (m) {
      const n = Number(m[1]);
      if (n >= 1 && n <= 60) {
        flush();
        curNum = n;
        if (m[2]) buf.push(m[2]);
        continue;
      }
    }
    if (curNum !== null) buf.push(line);
  }
  flush();
  return map;
}

function parseShizhengAnswers(rawText) {
  const text = cleanShizhengText(rawText);
  const lines = text.split('\n');
  const map = new Map();
  let curNum = null;
  let curAns = null;
  let buf = [];

  const flush = () => {
    if (curNum !== null && curAns !== null) {
      const analysis = joinWrapped(buf.join('\n'));
      if (analysis.length >= 6) {
        map.set(curNum, { answer: curAns, analysis });
      }
    }
    buf = [];
  };

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;
    const m = line.match(/^(\d{1,2})[\.．、]\s*([ABCD])(?:[\s。．,，：:]+(.*))?$/);
    if (m) {
      const n = Number(m[1]);
      if (n >= 1 && n <= 60) {
        flush();
        curNum = n;
        curAns = LETTER_TO_IDX[m[2]];
        if (m[3]) buf.push(m[3]);
        continue;
      }
    }
    if (curNum !== null) buf.push(line);
  }
  flush();
  return map;
}

async function importShizheng2026() {
  const dir = path.join(MATERIALS_DIR, '讲义');
  const files = await fs.readdir(dir);
  const results = [];

  for (let month = 1; month <= 10; month += 1) {
    const qFile = files.find(
      (f) => f.includes(`${month}月时政`) && f.includes('练习题') && !f.includes('答案') && f.endsWith('.pdf')
    );
    const aFile = files.find(
      (f) => f.includes(`${month}月时政`) && f.includes('练习题答案') && f.endsWith('.pdf')
    );
    if (!qFile || !aFile) continue;

    const qMap = parseShizhengQuestions(extractPdfText(path.join(dir, qFile)));
    const aMap = parseShizhengAnswers(extractPdfText(path.join(dir, aFile)));

    for (const [num, q] of [...qMap.entries()].sort((a, b) => a[0] - b[0])) {
      const a = aMap.get(num);
      if (!a) continue;
      results.push({
        id: `sz2026-m${month}-q${num}`,
        module: '常识判断',
        subType: `2026年${month}月时政`,
        difficulty: '时政热点',
        stem: q.stem,
        options: q.options,
        answer: a.answer,
        analysis: a.analysis,
        keyPoint: `2026年${month}月时政要点`,
      });
    }
  }
  return results;
}

function inferQuestionType(prompt) {
  if (/写一篇文章|自拟题目|议论文/.test(prompt)) return '申发论述';
  if (/拟定|起草|汇报|摘要|倡议|公开信|发言|宣传|报告|方案|短评/.test(prompt)) return '贯彻执行';
  if (/对策|建议|措施|解决/.test(prompt)) return '提出对策';
  if (/谈谈|理解|分析|原因|启示|评价/.test(prompt)) return '综合分析';
  return '归纳概括';
}

function extractWordLimit(prompt) {
  const m = prompt.match(/(\d{3,4})\s*字/);
  return m ? Number(m[1]) : 350;
}

function splitByMarkers(block, regex) {
  const cnNums = ['一', '二', '三', '四', '五'];
  const matches = [...block.matchAll(regex)];
  const out = [];
  for (let i = 0; i < matches.length; i += 1) {
    const start = matches[i].index + matches[i][0].length;
    const end = i + 1 < matches.length ? matches[i + 1].index : block.length;
    const idx = cnNums.indexOf(matches[i][1]);
    if (idx >= 0) {
      out[idx] = { label: `第${matches[i][1]}题`, text: joinWrapped(block.slice(start, end).trim()) };
    }
  }
  return out;
}

function parseShenlunPaper(filename, rawText) {
  const cleaned = rawText
    .replace(/\r/g, '\n')
    .replace(/（认准[^）]+）/g, '')
    .replace(/第\s*\d+\s*页\s*，\s*共\s*\d+\s*页/g, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

  let ansStart = -1;
  let ansLen = 0;
  const standaloneAns = cleaned.match(/\n[^\S\n]*参考答案[^\S\n]*\n/);
  const bracketAns = cleaned.match(/\n[^\S\n]*【问题一参考答案】/);
  if (standaloneAns && (!bracketAns || standaloneAns.index < bracketAns.index)) {
    ansStart = standaloneAns.index;
    ansLen = standaloneAns[0].length;
  } else if (bracketAns) {
    ansStart = bracketAns.index;
    ansLen = 0;
  } else {
    return null;
  }

  const beforeAns = cleaned.slice(0, ansStart);
  const ansBlock = cleaned.slice(ansStart + ansLen).trim();

  let reqBlock = '';
  const reqMatch = beforeAns.match(/【?作答要求】?/);
  if (reqMatch) {
    reqBlock = beforeAns.slice(reqMatch.index + reqMatch[0].length).trim();
  } else {
    const altStart = beforeAns.search(/(?:^|\n)\s*(?:【问题一】|问题一\b|一\s*[．\.、]\s*根据)/);
    if (altStart === -1) return null;
    reqBlock = beforeAns.slice(altStart).trim();
  }

  let qItems = splitByMarkers(reqBlock, /(?:^|\n)\s*【问题([一二三四五])】/g);
  if (qItems.filter(Boolean).length < 2) {
    qItems = splitByMarkers(reqBlock, /(?:^|\n)\s*问题([一二三四五])\s*/g);
  }
  if (qItems.filter(Boolean).length < 2) {
    qItems = splitByMarkers(reqBlock, /(?:^|\n)\s*([一二三四五])\s*[\.．、]\s*/g);
  }
  if (qItems.filter(Boolean).length < 2) return null;

  let aItems = splitByMarkers(ansBlock, /(?:^|\n)\s*【问题([一二三四五])参考答案】/g);
  if (aItems.filter(Boolean).length < 2) {
    aItems = splitByMarkers(ansBlock, /(?:^|\n)\s*问题([一二三四五])\s*\n/g);
  }
  if (aItems.filter(Boolean).length < 2) {
    aItems = splitByMarkers(ansBlock, /(?:^|\n)\s*([一二三四五])\s*\n?\s*[\.．、]\s*[（(]?\d+/g);
  }

  const questions = [];
  for (let i = 0; i < qItems.length; i += 1) {
    const qi = qItems[i];
    const ai = aItems[i];
    if (!qi || !ai) continue;
    if (qi.text.length >= 15 && ai.text.length >= 20) {
      questions.push({
        num: i + 1,
        label: qi.label,
        questionType: inferQuestionType(qi.text),
        targetWords: extractWordLimit(qi.text),
        prompt: qi.text,
        referenceAnswer: ai.text,
      });
    }
  }

  if (questions.length < 2) return null;
  const yearMatch = filename.match(/(20\d\d)/);
  const year = yearMatch ? yearMatch[1] : '历年';
  const typeTag = filename.includes('县乡') || filename.includes('乡镇')
    ? '县乡卷'
    : filename.includes('州市')
      ? '州市卷'
      : '省市卷';

  return {
    id: `yn-sl-${year}-${typeTag === '县乡卷' ? 'xx' : typeTag === '州市卷' ? 'zs' : 'ss'}`,
    title: `${year}年云南省考申论真题（${typeTag}）`,
    year: Number(year) || 2024,
    paperType: typeTag,
    questions,
  };
}

async function importYunnanShenlun() {
  const targets = [
    '2024年云南省申论真题（州市卷）及参考答案.pdf',
    '2024年云南省申论真题（县乡卷）及参考答案.pdf',
    '2023年云南公务员考试申论真题及答案（州市卷）.pdf',
    '2023年云南公务员考试申论真题及答案（县乡卷）.pdf',
    '2022年0709云南公务员考试申论真题及答案（省市卷）u.pdf',
    '2022年0709云南公务员考试申论真题及答案（县乡卷）.pdf',
  ];
  const papers = [];
  for (const f of targets) {
    const full = path.join(MATERIALS_DIR, f);
    try {
      const text = extractPdfText(full);
      const parsed = parseShenlunPaper(f, text);
      if (parsed) papers.push(parsed);
    } catch {
      // skip missing
    }
  }
  return papers;
}

async function main() {
  const questionsPath = path.join(ROOT_DIR, 'data/questions.json');
  const existingQ = JSON.parse(await fs.readFile(questionsPath, 'utf-8'));
  const baseQ = existingQ.filter((q) => !String(q.id).startsWith('sz2026-'));
  const shizhengQ = await importShizheng2026();
  const mergedQ = [...baseQ, ...shizhengQ];
  await fs.writeFile(questionsPath, JSON.stringify(mergedQ, null, 2) + '\n', 'utf-8');

  const essaysPath = path.join(ROOT_DIR, 'data/essays.json');
  const essays = JSON.parse(await fs.readFile(essaysPath, 'utf-8'));
  const pastPapers = await importYunnanShenlun();
  essays.pastPapers = pastPapers;

  const extraTemplates = [
    {
      id: 'tpl-5',
      type: '通知',
      structure: '1. 标题：关于……的通知\n2. 称谓：各有关单位 / 全体居民：\n3. 正文：通知缘由与目的 → 具体事项（时间、地点、要求、分条列出）→ 执行要求\n4. 落款：发文单位 + 日期',
      tips: '重在事项清晰、要素齐全（时间/地点/对象/要求），语言平实庄重。',
    },
    {
      id: 'tpl-6',
      type: '发言稿 / 讲话稿',
      structure: '1. 标题：在……会议上的发言（或自拟主题标题）\n2. 称谓：尊敬的各位领导、各位代表 / 同志们：\n3. 正文：开场问候 → 总结成效/分析问题 → 提出下一步工作倡议或表态\n4. 结尾：谢谢大家！',
      tips: '发言稿不需要落款！注意契合说话人身份，多用第一人称“我们”。',
    },
    {
      id: 'tpl-7',
      type: '工作方案 / 建议书',
      structure: '1. 标题：关于……的工作方案（或建议书）\n2. 开头：背景目的与总体目标\n3. 主体：一、基本原则；二、重点任务（3-4条具体措施）；三、保障机制\n4. 落款：单位 + 日期',
      tips: '措施务必可操作、有抓手（明确谁来做、怎么做、达到什么效果）。',
    },
    {
      id: 'tpl-8',
      type: '汇报材料提纲 / 情况摘要',
      structure: '1. 标题：关于……情况的汇报提纲（或摘要）\n2. 正文：\n   一、基本情况与主要亮点\n   二、存在的突出问题\n   三、下一步改进措施\n（注：题干出现“提纲/要点/摘要”时，省略称谓和落款！）',
      tips: '云南省考县乡卷高频题型！把字数全留给干货要点，不写多余客套话。',
    },
    {
      id: 'tpl-9',
      type: '县乡卷三农与基层治理大作文框架',
      structure: '【开头】名言引入（“民族要复兴，乡村必振兴”）+ 结合材料点出三农/基层治理现状 → 亮明中心总论点。\n【分论点1】产业兴旺是根基，立足“土特产”做强特色产业。\n【分论点2】精细治理是保障，推行共建共治共享微治理。\n【分论点3】人才实干是关键，引导青年干部扎根一线。\n【结尾】强国必先强农，接续奋斗绘就和美乡村新画卷。',
      tips: '适用于云南省考县乡卷，分论点务必结合给定资料案例展开。',
    },
    {
      id: 'tpl-10',
      type: '州市卷宏观发展与创新治理大作文框架',
      structure: '【开头】时代背景（高质量发展/新质生产力）+ 剖析材料核心矛盾 → 提出总论点。\n【分论点1】以科技创新驱动产业向高端化、智能化、绿色化跃升。\n【分论点2】以营商环境与制度创新激发市场主体内生动力。\n【分论点3】以数字赋能与民生温度提升城市精细治理效能。\n【结尾】回扣总论点，呼吁久久为功、谱写跨越式发展新篇章。',
      tips: '适用于云南省考州市卷（省市直卷），注意结合云南“三个定位”与“3815”战略。',
    },
  ];

  const extraMaterials = [
    {
      id: 'mat-12',
      theme: '科技创新',
      title: '打通“从0到1”与“从1到100”转化链条',
      quote: '抓创新就是抓发展，谋创新就是谋未来。要强化企业科技创新主体地位，推动“科技副总”等柔性引才机制落地，加速科技成果从实验室走向生产线。',
      usage: '适用于科技成果转化、产学研协同、新质生产力话题。',
    },
    {
      id: 'mat-13',
      theme: '绿色发展',
      title: '厚植高质量发展绿色底色',
      quote: '协同推进降碳、减污、扩绿、增长，完善生态产品价值实现机制，推动产业结构向绿色低碳转型，让良好生态环境成为最普惠的民生福祉。',
      usage: '适用于生态文明、绿色能源、高原湖泊保护类申论题。',
    },
    {
      id: 'mat-14',
      theme: '粮食安全',
      title: '端牢中国饭碗的耕地与科技支撑',
      quote: '保障粮食安全必须藏粮于地、藏粮于技。要严守耕地红线，推进高标准农田建设，加快农业关键核心技术攻关，把饭碗牢牢端在自己手中。',
      usage: '适用于耕地保护、粮食单产提升、农业现代化主题。',
    },
    {
      id: 'mat-15',
      theme: '文化双创',
      title: '推动优秀传统文化创造性转化、创新性发展',
      quote: '对待传统文化要坚持守正创新，深挖非遗技艺与历史街区的时代价值，借助数字技术与文旅融合场景，让古老文化在当代生活中“活”起来、“火”起来。',
      usage: '适用于非遗传承、博物馆文创、历史文化名城保护。',
    },
    {
      id: 'mat-16',
      theme: '民生改善',
      title: '以“一米高度”建设全龄友好型城市',
      quote: '民生无小事，枝叶总关情。要聚焦“一老一小”急难愁盼，推进适老化改造与儿童友好空间建设，把均等化、普惠性公共服务送到群众心坎上。',
      usage: '适用于城市更新、一老一小、十五分钟便民生活圈。',
    },
    {
      id: 'mat-17',
      theme: '乡村振兴',
      title: '做好“土特产”文章，健全联农带农机制',
      quote: '依托各地独特资源禀赋，把小农户融入大产业，探索“党支部+龙头企业+合作社”利益联结机制，让农民更多分享产业链增值收益。',
      usage: '适用于云南咖啡/茶叶/鲜花等特色农业与农民增收。',
    },
    {
      id: 'mat-18',
      theme: '数字经济',
      title: '以数字赋能提升政务服务与产业效能',
      quote: '打破部门间“数据孤岛”，推动公共数据平台一体化共享，实现从“群众跑腿”到“数据跑路”的转变，让城市治理更聪明、企业办事更省心。',
      usage: '适用于数字政府、高效办成一件事、数字赋能产业。',
    },
    {
      id: 'mat-19',
      theme: '共同富裕',
      title: '缩小城乡差距，推动公共服务均等化',
      quote: '促进共同富裕，最艰巨最繁重的任务仍然在农村。要推动优质教育、医疗、文化资源向基层和农村下沉，让改革发展成果更多更公平惠及全体人民。',
      usage: '适用于城乡融合、基本公共服务均等化、区域协调发展。',
    },
    {
      id: 'mat-20',
      theme: '基层治理',
      title: '共治共享激发社区微治理活力',
      quote: '上面千条线，下面一根针。要健全“群众点单、政府接单”的社区议事协商机制，把居民从治理的“旁观者”变成“参与者”和“受益者”。',
      usage: '适用于社区治理、老旧小区改造、物业纠纷化解。',
    },
    {
      id: 'mat-21',
      theme: '营商环境',
      title: '精准助企纾困，稳定市场主体预期',
      quote: '要针对中小企业痛点提供差异化精准扶持，精简审批流程、打造一体化线上审批平台、保护知识产权，真正做到“无事不扰、有求必应”。',
      usage: '适用于民营经济、中小企业扶持、政务改革。',
    },
    {
      id: 'mat-22',
      theme: '青年担当',
      title: '于危机中育新机，于变局中开新局',
      quote: '对机会的把握就像拔河，一头是危机，一头是新机；用力才可能赢得新机，泄力就可能输给危机。青年干部要迎难而上、实干笃行。',
      usage: '适用于 2024 云南县乡卷大作文同款立意及实干担当结尾。',
    },
    {
      id: 'mat-23',
      theme: '云南省情',
      title: '口岸经济与面向南亚东南亚辐射中心',
      quote: '依托中老铁路黄金通道优势，统筹发展资源经济、园区经济、口岸经济，提升跨境物流与贸易便利化水平，加快构建沿边开放新高地。',
      usage: '适用于云南对外开放、口岸建设、沿边高质量发展主题。',
    },
    {
      id: 'mat-24',
      theme: '基层治理',
      title: '以“四下基层”作风破解一线难题',
      quote: '调查研究是谋事之基、成事之道。广大干部要扑下身子、沉到一线，听真话、察实情，把问题清单转化为群众满意的实效清单。',
      usage: '适用于调研报告、干部作风、基层减负与实效。',
    },
  ];

  const tplMap = new Map((essays.templates || []).map((t) => [t.id, t]));
  for (const t of extraTemplates) tplMap.set(t.id, t);
  essays.templates = [...tplMap.values()];

  const matMap = new Map((essays.materials || []).map((m) => [m.id, m]));
  for (const m of extraMaterials) matMap.set(m.id, m);
  essays.materials = [...matMap.values()];

  await fs.writeFile(essaysPath, JSON.stringify(essays, null, 2) + '\n', 'utf-8');

  console.log(`Imported 2026 Shizheng questions: ${shizhengQ.length}`);
  console.log(`Total questions in questions.json: ${mergedQ.length}`);
  console.log(`Imported Yunnan Shenlun papers: ${pastPapers.length}`);
  for (const p of pastPapers) {
    console.log(`  - ${p.title}: ${p.questions.length} questions`);
  }
  if (shizhengQ[0]) {
    console.log('Sample Shizheng:', shizhengQ[0].id, shizhengQ[0].stem.slice(0, 80));
  }
}

main();
