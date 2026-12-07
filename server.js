import http from 'node:http';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const MAX_BODY_BYTES = 1024 * 1024; // 1MB
const VALID_MODULES = new Set([
  '常识判断',
  '言语理解',
  '数量关系',
  '判断推理',
  '资料分析',
]);

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
};

function getTodayDateString() {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function getYesterdayDateString(todayStr) {
  const [y, m, d] = todayStr.split('-').map(Number);
  const dt = new Date(y, m - 1, d);
  dt.setDate(dt.getDate() - 1);
  return `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}-${String(
    dt.getDate()
  ).padStart(2, '0')}`;
}

function applyTodayCheckIn(progress) {
  const today = getTodayDateString();
  const dates = Array.isArray(progress.checkInDates) ? [...progress.checkInDates] : [];
  if (!dates.includes(today)) {
    dates.push(today);
    dates.sort();
    const yesterday = getYesterdayDateString(today);
    if (progress.lastCheckInDate === yesterday) {
      progress.streakDays = (Number(progress.streakDays) || 0) + 1;
    } else {
      progress.streakDays = 1;
    }
    progress.lastCheckInDate = today;
    progress.checkInDates = dates;
  }
  return progress;
}

async function readJson(filePath, fallback) {
  try {
    const raw = await fs.readFile(filePath, 'utf-8');
    return JSON.parse(raw);
  } catch (err) {
    if (err.code === 'ENOENT') return fallback;
    throw err;
  }
}

async function writeJson(filePath, data) {
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  await fs.writeFile(filePath, JSON.stringify(data, null, 2) + '\n', 'utf-8');
}

function sendJson(res, statusCode, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

function sendError(res, statusCode, message) {
  sendJson(res, statusCode, { error: message });
}

async function parseJsonBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        const err = new Error('Request body too large');
        err.statusCode = 413;
        reject(err);
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (chunks.length === 0) {
        resolve({});
        return;
      }
      try {
        const raw = Buffer.concat(chunks).toString('utf-8');
        resolve(JSON.parse(raw));
      } catch {
        const err = new Error('Invalid JSON body');
        err.statusCode = 400;
        reject(err);
      }
    });
    req.on('error', (err) => reject(err));
  });
}

function resolveContainedPath(baseDir, targetRelative) {
  const resolvedBase = path.resolve(baseDir);
  const resolvedTarget = path.resolve(resolvedBase, targetRelative);
  if (
    resolvedTarget !== resolvedBase &&
    !resolvedTarget.startsWith(resolvedBase + path.sep)
  ) {
    return null;
  }
  return resolvedTarget;
}

function validateNoteFilename(rawFilename) {
  let decoded;
  try {
    decoded = decodeURIComponent(rawFilename);
  } catch {
    return null;
  }
  if (
    !decoded ||
    decoded.includes('..') ||
    decoded.includes('/') ||
    decoded.includes('\\') ||
    !decoded.endsWith('.md')
  ) {
    return null;
  }
  return decoded;
}

async function listNotes(notesDir) {
  await fs.mkdir(notesDir, { recursive: true });
  const entries = await fs.readdir(notesDir, { withFileTypes: true });
  const mdFiles = entries
    .filter((e) => e.isFile() && e.name.endsWith('.md'))
    .map((e) => e.name)
    .sort((a, b) => a.localeCompare(b, 'zh-CN'));

  const result = [];
  for (const filename of mdFiles) {
    const fullPath = path.join(notesDir, filename);
    const [stat, content] = await Promise.all([
      fs.stat(fullPath),
      fs.readFile(fullPath, 'utf-8'),
    ]);
    const headingMatch = content.match(/^#\s+(.+)$/m);
    const title = headingMatch
      ? headingMatch[1].trim()
      : filename.replace(/\.md$/i, '');
    result.push({
      filename,
      title,
      updatedAt: stat.mtime.toISOString(),
    });
  }
  return result;
}

function validateQuestionItem(item, existingCount) {
  if (!item || typeof item !== 'object') {
    return '题目格式必须为对象';
  }
  if (!VALID_MODULES.has(item.module)) {
    return `模块必须是以下之一: ${[...VALID_MODULES].join('、')}`;
  }
  if (typeof item.stem !== 'string' || !item.stem.trim()) {
    return '题干 stem 不能为空';
  }
  if (!Array.isArray(item.options) || item.options.length !== 4) {
    return '选项 options 必须包含 4 项';
  }
  if (item.options.some((opt) => typeof opt !== 'string' || !opt.trim())) {
    return '4 个选项均不能为空字符串';
  }
  const ans = Number(item.answer);
  if (!Number.isInteger(ans) || ans < 0 || ans > 3) {
    return '答案 answer 必须是 0 到 3 之间的整数';
  }
  return {
    id:
      typeof item.id === 'string' && item.id.trim()
        ? item.id.trim()
        : `q-custom-${Date.now()}-${existingCount + 1}`,
    module: item.module,
    subType:
      typeof item.subType === 'string' && item.subType.trim()
        ? item.subType.trim()
        : '专项练习',
    difficulty:
      typeof item.difficulty === 'string' && item.difficulty.trim()
        ? item.difficulty.trim()
        : '中等',
    stem: item.stem.trim(),
    options: item.options.map((o) => o.trim()),
    answer: ans,
    analysis:
      typeof item.analysis === 'string' && item.analysis.trim()
        ? item.analysis.trim()
        : '暂无解析，可在错题本中补充笔记。',
    keyPoint:
      typeof item.keyPoint === 'string' && item.keyPoint.trim()
        ? item.keyPoint.trim()
        : item.module,
  };
}

export function createRequestHandler({
  dataDir = path.join(__dirname, 'data'),
  notesDir = path.join(__dirname, 'notes'),
  publicDir = path.join(__dirname, 'public'),
} = {}) {
  const paths = {
    questions: path.join(dataDir, 'questions.json'),
    speedMath: path.join(dataDir, 'speed_math.json'),
    essays: path.join(dataDir, 'essays.json'),
    progress: path.join(dataDir, 'progress.json'),
    mistakes: path.join(dataDir, 'mistakes.json'),
    courses: path.join(dataDir, 'courses.json'),
  };

  return async (req, res) => {
    try {
      const reqUrl = new URL(req.url || '/', 'http://127.0.0.1');
      const pathname = reqUrl.pathname;
      const method = req.method || 'GET';

      // --- API Routes ---
      if (pathname === '/api/bootstrap' && method === 'GET') {
        const [progress, questions, mistakes, speedMath, essays, courses, notesList] =
          await Promise.all([
            readJson(paths.progress, {
              examName: '云南省公务员考试（省考）',
              examDate: '2027-03-20',
              dailyTargetQuestions: 20,
              streakDays: 0,
              lastCheckInDate: null,
              checkInDates: [],
              totalStudyMinutes: 0,
              completedLessons: [],
              sessions: [],
              tasks: [],
            }),
            readJson(paths.questions, []),
            readJson(paths.mistakes, []),
            readJson(paths.speedMath, { fractions: [], formulas: [] }),
            readJson(paths.essays, {
              normativeTerms: [],
              templates: [],
              materials: [],
              drafts: [],
            }),
            readJson(paths.courses, []),
            listNotes(notesDir),
          ]);
        return sendJson(res, 200, {
          progress,
          questions,
          mistakes,
          speedMath,
          essays,
          courses,
          notesList,
        });
      }

      if (pathname === '/api/progress' && method === 'PUT') {
        const body = await parseJsonBody(req);
        const current = await readJson(paths.progress, {});
        const updated = {
          ...current,
          ...body,
        };
        if (body.checkInToday) {
          delete updated.checkInToday;
          applyTodayCheckIn(updated);
        }
        await writeJson(paths.progress, updated);
        return sendJson(res, 200, { progress: updated });
      }

      if (pathname === '/api/practice/submit' && method === 'POST') {
        const body = await parseJsonBody(req);
        const answers = Array.isArray(body.answers) ? body.answers : [];
        if (answers.length === 0) {
          return sendError(res, 400, '作答记录 answers 不能为空');
        }
        const durationSec = Math.max(0, Number(body.durationSec) || 0);
        const addedMinutes = Math.max(1, Math.round(durationSec / 60));
        const correctCount = answers.filter((a) => Boolean(a.correct)).length;
        const wrongAnswers = answers.filter((a) => !a.correct && a.questionId);

        const [progress, mistakes] = await Promise.all([
          readJson(paths.progress, {
            streakDays: 0,
            lastCheckInDate: null,
            checkInDates: [],
            totalStudyMinutes: 0,
            sessions: [],
            tasks: [],
          }),
          readJson(paths.mistakes, []),
        ]);

        const sessionSummary = {
          id: `sess-${Date.now()}`,
          module: body.module || '全部',
          mode: body.mode || '逐题练习',
          total: answers.length,
          correct: correctCount,
          durationSec,
          submittedAt: new Date().toISOString(),
        };

        progress.sessions = Array.isArray(progress.sessions)
          ? [...progress.sessions, sessionSummary]
          : [sessionSummary];
        progress.totalStudyMinutes =
          (Number(progress.totalStudyMinutes) || 0) + addedMinutes;
        applyTodayCheckIn(progress);

        const nowIso = new Date().toISOString();
        const mistakeMap = new Map(mistakes.map((m) => [m.questionId, m]));
        for (const item of wrongAnswers) {
          const existing = mistakeMap.get(item.questionId);
          if (existing) {
            existing.wrongCount = (Number(existing.wrongCount) || 1) + 1;
            existing.lastWrongAt = nowIso;
            existing.mastered = false;
          } else {
            mistakeMap.set(item.questionId, {
              questionId: item.questionId,
              wrongCount: 1,
              lastWrongAt: nowIso,
              reason: '知识点盲区',
              note: '',
              mastered: false,
              reviewCount: 0,
            });
          }
        }

        const updatedMistakes = [...mistakeMap.values()];
        await Promise.all([
          writeJson(paths.progress, progress),
          writeJson(paths.mistakes, updatedMistakes),
        ]);

        return sendJson(res, 200, {
          progress,
          mistakes: updatedMistakes,
          summary: sessionSummary,
        });
      }

      if (pathname === '/api/casual/answer' && method === 'POST') {
        const body = await parseJsonBody(req);
        if (typeof body.questionId !== 'string' || !body.questionId.trim()) {
          return sendError(res, 400, '缺少有效的 questionId');
        }
        const questionId = body.questionId.trim();
        const isCorrect = Boolean(body.correct);
        const forceMistake = Boolean(body.forceMistake);

        const [progress, mistakes] = await Promise.all([
          readJson(paths.progress, {
            streakDays: 0,
            lastCheckInDate: null,
            checkInDates: [],
            totalStudyMinutes: 0,
            completedLessons: [],
            seenQuestionIds: [],
            casualStats: { total: 0, correct: 0, todayDate: null, todayTotal: 0, todayCorrect: 0 },
            sessions: [],
            tasks: [],
          }),
          readJson(paths.mistakes, []),
        ]);

        const seenSet = new Set(Array.isArray(progress.seenQuestionIds) ? progress.seenQuestionIds : []);
        seenSet.add(questionId);
        progress.seenQuestionIds = [...seenSet];

        const today = getTodayDateString();
        const prevStats = progress.casualStats || {};
        const sameDay = prevStats.todayDate === today;
        const nextTotal = (Number(prevStats.total) || 0) + 1;
        if (!forceMistake) {
          progress.casualStats = {
            total: nextTotal,
            correct: (Number(prevStats.correct) || 0) + (isCorrect ? 1 : 0),
            todayDate: today,
            todayTotal: (sameDay ? Number(prevStats.todayTotal) || 0 : 0) + 1,
            todayCorrect: (sameDay ? Number(prevStats.todayCorrect) || 0 : 0) + (isCorrect ? 1 : 0),
          };
          if (nextTotal % 3 === 1) {
            progress.totalStudyMinutes = (Number(progress.totalStudyMinutes) || 0) + 1;
          }
          applyTodayCheckIn(progress);
        }

        const nowIso = new Date().toISOString();
        const mistakeMap = new Map(mistakes.map((m) => [m.questionId, m]));
        if (!isCorrect || forceMistake) {
          const existing = mistakeMap.get(questionId);
          if (existing) {
            existing.wrongCount = (Number(existing.wrongCount) || 1) + 1;
            existing.lastWrongAt = nowIso;
            existing.mastered = false;
          } else {
            mistakeMap.set(questionId, {
              questionId,
              wrongCount: 1,
              lastWrongAt: nowIso,
              reason: '知识点盲区',
              note: '',
              mastered: false,
              reviewCount: 0,
            });
          }
        }

        const updatedMistakes = [...mistakeMap.values()];
        await Promise.all([
          writeJson(paths.progress, progress),
          writeJson(paths.mistakes, updatedMistakes),
        ]);

        return sendJson(res, 200, {
          progress,
          mistakes: updatedMistakes,
        });
      }

      if (pathname === '/api/questions' && method === 'POST') {
        const body = await parseJsonBody(req);
        const incoming = Array.isArray(body.questions)
          ? body.questions
          : Array.isArray(body)
            ? body
            : [body];

        if (incoming.length === 0) {
          return sendError(res, 400, '请提供至少一道题目');
        }

        const existing = await readJson(paths.questions, []);
        const normalized = [];
        for (let i = 0; i < incoming.length; i += 1) {
          const result = validateQuestionItem(
            incoming[i],
            existing.length + i
          );
          if (typeof result === 'string') {
            return sendError(res, 400, `第 ${i + 1} 题校验失败: ${result}`);
          }
          normalized.push(result);
        }

        const updated = [...existing, ...normalized];
        await writeJson(paths.questions, updated);
        return sendJson(res, 201, {
          added: normalized,
          total: updated.length,
        });
      }

      if (pathname.startsWith('/api/mistakes/')) {
        const questionId = decodeURIComponent(
          pathname.slice('/api/mistakes/'.length)
        );
        if (!questionId) {
          return sendError(res, 400, '缺少 questionId');
        }
        const mistakes = await readJson(paths.mistakes, []);
        const idx = mistakes.findIndex((m) => m.questionId === questionId);

        if (method === 'PATCH') {
          if (idx === -1) {
            return sendError(res, 404, '未找到对应错题记录');
          }
          const body = await parseJsonBody(req);
          const item = { ...mistakes[idx] };
          if (typeof body.reason === 'string') item.reason = body.reason;
          if (typeof body.note === 'string') item.note = body.note;
          if (typeof body.mastered === 'boolean') item.mastered = body.mastered;
          if (body.incrementReview) {
            item.reviewCount = (Number(item.reviewCount) || 0) + 1;
          }
          mistakes[idx] = item;
          await writeJson(paths.mistakes, mistakes);
          return sendJson(res, 200, { mistake: item, mistakes });
        }

        if (method === 'DELETE') {
          if (idx === -1) {
            return sendError(res, 404, '未找到对应错题记录');
          }
          const updated = mistakes.filter((m) => m.questionId !== questionId);
          await writeJson(paths.mistakes, updated);
          return sendJson(res, 200, { mistakes: updated });
        }
      }

      if (pathname === '/api/essays/drafts' && method === 'POST') {
        const body = await parseJsonBody(req);
        const essays = await readJson(paths.essays, {
          normativeTerms: [],
          templates: [],
          materials: [],
          drafts: [],
        });
        const draft = {
          id: `draft-${Date.now()}`,
          title:
            typeof body.title === 'string' && body.title.trim()
              ? body.title.trim()
              : '未命名练笔',
          questionType: body.questionType || '归纳概括',
          targetWords: Number(body.targetWords) || 350,
          content: typeof body.content === 'string' ? body.content : '',
          updatedAt: new Date().toISOString(),
        };
        essays.drafts = [draft, ...(essays.drafts || [])];
        await writeJson(paths.essays, essays);
        return sendJson(res, 201, { draft, drafts: essays.drafts });
      }

      if (pathname.startsWith('/api/essays/drafts/')) {
        const draftId = decodeURIComponent(
          pathname.slice('/api/essays/drafts/'.length)
        );
        const essays = await readJson(paths.essays, {
          normativeTerms: [],
          templates: [],
          materials: [],
          drafts: [],
        });
        const drafts = Array.isArray(essays.drafts) ? essays.drafts : [];
        const idx = drafts.findIndex((d) => d.id === draftId);

        if (method === 'PUT') {
          if (idx === -1) return sendError(res, 404, '未找到草稿');
          const body = await parseJsonBody(req);
          const updatedDraft = {
            ...drafts[idx],
            title:
              typeof body.title === 'string' ? body.title : drafts[idx].title,
            questionType: body.questionType || drafts[idx].questionType,
            targetWords:
              body.targetWords !== undefined
                ? Number(body.targetWords)
                : drafts[idx].targetWords,
            content:
              typeof body.content === 'string'
                ? body.content
                : drafts[idx].content,
            updatedAt: new Date().toISOString(),
          };
          drafts[idx] = updatedDraft;
          essays.drafts = drafts;
          await writeJson(paths.essays, essays);
          return sendJson(res, 200, { draft: updatedDraft, drafts });
        }

        if (method === 'DELETE') {
          if (idx === -1) return sendError(res, 404, '未找到草稿');
          essays.drafts = drafts.filter((d) => d.id !== draftId);
          await writeJson(paths.essays, essays);
          return sendJson(res, 200, { drafts: essays.drafts });
        }
      }

      if (pathname === '/api/essays/materials' && method === 'POST') {
        const body = await parseJsonBody(req);
        if (!body.title || !body.quote) {
          return sendError(res, 400, '素材标题和金句内容不能为空');
        }
        const essays = await readJson(paths.essays, {
          normativeTerms: [],
          templates: [],
          materials: [],
          drafts: [],
        });
        const material = {
          id: `mat-${Date.now()}`,
          theme: (body.theme || '综合主题').trim(),
          title: body.title.trim(),
          quote: body.quote.trim(),
          usage: (body.usage || '日常积累').trim(),
        };
        essays.materials = [material, ...(essays.materials || [])];
        await writeJson(paths.essays, essays);
        return sendJson(res, 201, { material, materials: essays.materials });
      }

      if (pathname === '/api/notes' && method === 'GET') {
        const notesList = await listNotes(notesDir);
        return sendJson(res, 200, { notesList });
      }

      if (pathname.startsWith('/api/notes/')) {
        const rawFilename = pathname.slice('/api/notes/'.length);
        const filename = validateNoteFilename(rawFilename);
        if (!filename) {
          return sendError(res, 400, '非法笔记文件名，必须为单级 .md 文件');
        }
        const targetPath = resolveContainedPath(notesDir, filename);
        if (!targetPath) {
          return sendError(res, 403, '禁止访问笔记目录之外的路径');
        }

        if (method === 'GET') {
          try {
            const content = await fs.readFile(targetPath, 'utf-8');
            return sendJson(res, 200, { filename, content });
          } catch (err) {
            if (err.code === 'ENOENT') {
              return sendError(res, 404, '笔记文件不存在');
            }
            throw err;
          }
        }

        if (method === 'PUT') {
          const body = await parseJsonBody(req);
          if (typeof body.content !== 'string') {
            return sendError(res, 400, '笔记内容 content 必须为字符串');
          }
          await fs.mkdir(notesDir, { recursive: true });
          await fs.writeFile(targetPath, body.content, 'utf-8');
          const notesList = await listNotes(notesDir);
          return sendJson(res, 200, { filename, content: body.content, notesList });
        }
      }

      if (pathname.startsWith('/api/')) {
        return sendError(res, 404, 'API 路由不存在');
      }

      // --- Static File Serving ---
      const relativePath =
        pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
      const filePath = resolveContainedPath(publicDir, relativePath);
      if (!filePath) {
        res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Forbidden');
        return;
      }

      try {
        const stat = await fs.stat(filePath);
        if (!stat.isFile()) {
          throw Object.assign(new Error('Not a file'), { code: 'ENOENT' });
        }
        const ext = path.extname(filePath).toLowerCase();
        const contentType = MIME_TYPES[ext] || 'application/octet-stream';
        const content = await fs.readFile(filePath);
        res.writeHead(200, { 'Content-Type': contentType });
        res.end(content);
      } catch (err) {
        if (err.code === 'ENOENT') {
          const fallbackHtml = await fs.readFile(
            path.join(publicDir, 'index.html')
          );
          res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
          res.end(fallbackHtml);
          return;
        }
        throw err;
      }
    } catch (err) {
      const status = err.statusCode || 500;
      sendError(res, status, err.message || '服务器内部错误');
    }
  };
}

export function createAppServer(options = {}) {
  return http.createServer(createRequestHandler(options));
}

if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
  const port = Number(process.env.PORT) || 3456;
  const host = process.env.HOST || '0.0.0.0';
  const server = createAppServer();
  server.listen(port, host, () => {
    console.log(`公考备考工作台已启动: http://127.0.0.1:${port}`);
    const nets = os.networkInterfaces();
    for (const addrs of Object.values(nets)) {
      for (const info of addrs || []) {
        if (info.family === 'IPv4' && !info.internal) {
          console.log(`局域网 / iPad 访问地址: http://${info.address}:${port}`);
        }
      }
    }
  });
}
