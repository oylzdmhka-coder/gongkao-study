import {
  buildSyncPayload,
  mergeSyncState,
  findOrCreateSyncGist,
  pullFromGist,
  pushToGist,
  loadGistConfig,
  saveGistConfig,
  clearGistConfig,
  loadLocalUserState,
  saveLocalUserState,
} from './sync.js';

const MODULES = ['常识判断', '言语理解', '数量关系', '判断推理', '资料分析'];
const LETTERS = ['A', 'B', 'C', 'D'];
const VIEW_TITLES = {
  dashboard: '备考总览',
  casual: '随手刷',
  courses: '系统微课',
  practice: '行测刷题',
  speedmath: '速算训练',
  mistakes: '错题本',
  essays: '申论工作台',
  notes: '学习笔记',
};

const state = {
  runtimeMode: 'server', // 'server' | 'static'
  baseData: null,
  baseIds: {
    questions: new Set(),
    materials: new Set(),
  },
  customNotes: {},
  localUpdatedAt: null,
  syncTimerId: null,
  activeView: 'dashboard',
  progress: null,
  questions: [],
  mistakes: [],
  speedMath: { fractions: [], formulas: [] },
  essays: { normativeTerms: [], templates: [], materials: [], drafts: [] },
  courses: [],
  notesList: [],

  courseView: {
    module: '全部',
    selectedId: null,
    answers: {},
  },

  casualView: {
    module: '全部',
    subType: '全部',
    source: '全部',
    unseenOnly: true,
    currentId: null,
    selected: null,
    sessionSeenIds: [],
    addedMistake: false,
  },

  practice: {
    module: '全部',
    subType: '全部',
    source: '全部',
    batchSize: 20,
    mode: '逐题练习', // '逐题练习' | '限时模考'
    pool: [],
    index: 0,
    answers: {}, // { [questionId]: selectedIdx }
    revealed: {}, // { [questionId]: true }
    startedAt: Date.now(),
    elapsedSec: 0,
    timerId: null,
    finishedSummary: null,
  },

  speed: {
    tab: 'fraction', // 'fraction' | 'estimation' | 'reference'
    refSearch: '',
    fracQuiz: null,
    estQuiz: null,
  },

  mistakeView: {
    module: '全部',
    status: '待攻克', // '待攻克' | '已掌握' | '全部'
    expandedId: null,
    retryMode: false,
    retryPool: [],
    retryIndex: 0,
    retrySelected: null,
  },

  essayView: {
    tab: 'drafts', // 'drafts' | 'pastPapers' | 'terms' | 'materials'
    selectedDraftId: null,
    selectedPaperId: null,
    revealedAnswers: {},
    termSearch: '',
    materialTheme: '全部',
    expandedTplId: null,
  },

  notesView: {
    selectedFilename: null,
    content: '',
    editing: false,
  },

  pomo: {
    mode: 'focus', // 'focus' | 'break'
    secondsLeft: 25 * 60,
    running: false,
    intervalId: null,
  },
};

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function showToast(msg) {
  const container = document.getElementById('toast-container');
  const el = document.createElement('div');
  el.className = 'toast';
  el.textContent = msg;
  container.appendChild(el);
  setTimeout(() => {
    el.remove();
  }, 2600);
}

function updateSyncStatusUI(status = 'idle', label) {
  const dot = document.getElementById('sync-dot');
  const textEl = document.getElementById('sync-status-text');
  const runtimeEl = document.getElementById('sync-runtime-badge');
  const lastTimeEl = document.getElementById('sync-last-time');
  const cfg = loadGistConfig();

  if (dot) {
    dot.className = `sync-dot ${status === 'idle' ? '' : status}`;
  }
  if (textEl) {
    if (label) {
      textEl.textContent = label;
    } else if (cfg.token && cfg.gistId) {
      textEl.textContent = cfg.lastSyncAt
        ? `已云同步 ${cfg.lastSyncAt.slice(11, 16)}`
        : '已连接云同步';
    } else {
      textEl.textContent = state.runtimeMode === 'static' ? '离线存储' : '未配置云同步';
    }
  }
  if (runtimeEl) {
    runtimeEl.textContent =
      state.runtimeMode === 'server' ? '本地服务模式' : '离线 PWA 模式';
  }
  if (lastTimeEl) {
    lastTimeEl.textContent = cfg.lastSyncAt
      ? `最近同步：${new Date(cfg.lastSyncAt).toLocaleString('zh-CN')}`
      : '尚未进行云端同步';
  }
}

function buildCurrentSyncPayload(overrideUpdatedAt) {
  const customQuestions = state.questions.filter(
    (q) => !state.baseIds.questions.has(q.id)
  );
  const customMaterials = (state.essays.materials || []).filter(
    (m) => !state.baseIds.materials.has(m.id)
  );
  return buildSyncPayload({
    progress: state.progress,
    mistakes: state.mistakes,
    customQuestions,
    drafts: state.essays.drafts || [],
    customMaterials,
    customNotes: state.customNotes,
    updatedAt: overrideUpdatedAt || state.localUpdatedAt || new Date().toISOString(),
  });
}

function applyMergedState(merged, updatedAt) {
  state.progress = merged.progress;
  state.questions = merged.questions;
  state.mistakes = merged.mistakes;
  state.essays = merged.essays;
  state.notesList = merged.notesList;
  state.customNotes = merged.customNotes || {};
  if (updatedAt) state.localUpdatedAt = updatedAt;
  saveLocalUserState(buildCurrentSyncPayload(state.localUpdatedAt));
}

async function syncPushToGist({ silent = true } = {}) {
  const cfg = loadGistConfig();
  if (!cfg.token || !cfg.gistId) return false;
  updateSyncStatusUI('syncing', '正在同步...');
  try {
    const payload = buildCurrentSyncPayload();
    await pushToGist({ token: cfg.token, gistId: cfg.gistId, payload });
    const nowIso = new Date().toISOString();
    saveGistConfig({ ...cfg, lastSyncAt: nowIso });
    updateSyncStatusUI('synced');
    if (!silent) showToast('已推送到 GitHub 私有云空间');
    return true;
  } catch (err) {
    updateSyncStatusUI('error', '同步异常(已本地暂存)');
    if (!silent) showToast(`云同步失败：${err.message}`);
    return false;
  }
}

async function syncPullFromGist({ forceApply = false, silent = true } = {}) {
  const cfg = loadGistConfig();
  if (!cfg.token || !cfg.gistId) return false;
  updateSyncStatusUI('syncing', '拉取中...');
  try {
    const remote = await pullFromGist({ token: cfg.token, gistId: cfg.gistId });
    const nowIso = new Date().toISOString();
    saveGistConfig({ ...cfg, lastSyncAt: nowIso });

    const shouldApply =
      remote &&
      (forceApply ||
        !state.localUpdatedAt ||
        (remote.updatedAt && remote.updatedAt > state.localUpdatedAt));

    if (shouldApply) {
      const merged = mergeSyncState(state.baseData, remote);
      applyMergedState(merged, remote.updatedAt || nowIso);
      if (state.runtimeMode === 'server' && remote.progress) {
        await fetch('./api/progress', {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(remote.progress),
        }).catch(() => {});
      }
      resetPracticeSession(state.practice.module, state.practice.mode);
      updateTopbar();
      renderCurrentView();
      if (!silent) showToast('已从云端恢复最新学习进度');
    } else if (!silent) {
      showToast('本地已是最新进度');
    }
    updateSyncStatusUI('synced');
    return true;
  } catch (err) {
    updateSyncStatusUI('error', '拉取失败');
    if (!silent) showToast(`拉取失败：${err.message}`);
    return false;
  }
}

function persistLocalAndScheduleSync() {
  state.localUpdatedAt = new Date().toISOString();
  saveLocalUserState(buildCurrentSyncPayload(state.localUpdatedAt));
  const cfg = loadGistConfig();
  if (cfg.token && cfg.gistId && cfg.autoSync !== false) {
    if (state.syncTimerId) clearTimeout(state.syncTimerId);
    updateSyncStatusUI('syncing', '待同步...');
    state.syncTimerId = setTimeout(() => {
      syncPushToGist({ silent: true });
    }, 1200);
  }
}

function applyTodayCheckInLocal(progress) {
  const today = getTodayStr();
  const dt = new Date();
  dt.setDate(dt.getDate() - 1);
  const yesterday = `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}-${String(
    dt.getDate()
  ).padStart(2, '0')}`;
  const dates = Array.isArray(progress.checkInDates) ? [...progress.checkInDates] : [];
  if (!dates.includes(today)) {
    dates.push(today);
    dates.sort();
    progress.streakDays =
      progress.lastCheckInDate === yesterday ? (Number(progress.streakDays) || 0) + 1 : 1;
    progress.lastCheckInDate = today;
    progress.checkInDates = dates;
  }
  return progress;
}

async function handleStaticApi(url, options = {}) {
  const method = (options.method || 'GET').toUpperCase();
  const body = options.body ? JSON.parse(options.body) : {};

  if (url === '/api/progress' && method === 'PUT') {
    const updated = { ...state.progress, ...body };
    if (body.checkInToday) {
      delete updated.checkInToday;
      applyTodayCheckInLocal(updated);
    }
    state.progress = updated;
    persistLocalAndScheduleSync();
    return { progress: updated };
  }

  if (url === '/api/practice/submit' && method === 'POST') {
    const answers = Array.isArray(body.answers) ? body.answers : [];
    const durationSec = Math.max(0, Number(body.durationSec) || 0);
    const addedMinutes = Math.max(1, Math.round(durationSec / 60));
    const correctCount = answers.filter((a) => Boolean(a.correct)).length;
    const wrongAnswers = answers.filter((a) => !a.correct && a.questionId);
    const summary = {
      id: `sess-${Date.now()}`,
      module: body.module || '全部',
      mode: body.mode || '逐题练习',
      total: answers.length,
      correct: correctCount,
      durationSec,
      submittedAt: new Date().toISOString(),
    };
    const progress = {
      ...state.progress,
      sessions: [...(state.progress.sessions || []), summary],
      totalStudyMinutes: (Number(state.progress.totalStudyMinutes) || 0) + addedMinutes,
    };
    applyTodayCheckInLocal(progress);
    const nowIso = new Date().toISOString();
    const mistakeMap = new Map(state.mistakes.map((m) => [m.questionId, { ...m }]));
    for (const item of wrongAnswers) {
      const ex = mistakeMap.get(item.questionId);
      if (ex) {
        ex.wrongCount = (Number(ex.wrongCount) || 1) + 1;
        ex.lastWrongAt = nowIso;
        ex.mastered = false;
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
    state.progress = progress;
    state.mistakes = [...mistakeMap.values()];
    persistLocalAndScheduleSync();
    return { progress: state.progress, mistakes: state.mistakes, summary };
  }

  if (url === '/api/casual/answer' && method === 'POST') {
    const questionId = String(body.questionId || '').trim();
    const isCorrect = Boolean(body.correct);
    const forceMistake = Boolean(body.forceMistake);
    const progress = { ...state.progress };
    const seenSet = new Set(Array.isArray(progress.seenQuestionIds) ? progress.seenQuestionIds : []);
    seenSet.add(questionId);
    progress.seenQuestionIds = [...seenSet];

    const today = getTodayStr();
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
      applyTodayCheckInLocal(progress);
    }

    const nowIso = new Date().toISOString();
    const mistakeMap = new Map(state.mistakes.map((m) => [m.questionId, { ...m }]));
    if (!isCorrect || forceMistake) {
      const ex = mistakeMap.get(questionId);
      if (ex) {
        ex.wrongCount = (Number(ex.wrongCount) || 1) + 1;
        ex.lastWrongAt = nowIso;
        ex.mastered = false;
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
    state.progress = progress;
    state.mistakes = [...mistakeMap.values()];
    persistLocalAndScheduleSync();
    return { progress: state.progress, mistakes: state.mistakes };
  }

  if (url === '/api/questions' && method === 'POST') {
    const incoming = Array.isArray(body.questions)
      ? body.questions
      : Array.isArray(body)
        ? body
        : [body];
    const added = incoming.map((item, idx) => ({
      id: item.id || `q-custom-${Date.now()}-${idx + 1}`,
      module: item.module,
      subType: item.subType || '专项练习',
      difficulty: item.difficulty || '中等',
      stem: String(item.stem || '').trim(),
      options: (item.options || []).map((o) => String(o).trim()),
      answer: Number(item.answer),
      analysis: item.analysis || '暂无解析，可在错题本中补充笔记。',
      keyPoint: item.keyPoint || item.module,
    }));
    state.questions = [...state.questions, ...added];
    persistLocalAndScheduleSync();
    return { added, total: state.questions.length };
  }

  if (url.startsWith('/api/mistakes/')) {
    const questionId = decodeURIComponent(url.slice('/api/mistakes/'.length));
    if (method === 'PATCH') {
      state.mistakes = state.mistakes.map((m) => {
        if (m.questionId !== questionId) return m;
        const next = { ...m };
        if (typeof body.reason === 'string') next.reason = body.reason;
        if (typeof body.note === 'string') next.note = body.note;
        if (typeof body.mastered === 'boolean') next.mastered = body.mastered;
        if (body.incrementReview) next.reviewCount = (Number(next.reviewCount) || 0) + 1;
        return next;
      });
      persistLocalAndScheduleSync();
      return {
        mistake: state.mistakes.find((m) => m.questionId === questionId),
        mistakes: state.mistakes,
      };
    }
    if (method === 'DELETE') {
      state.mistakes = state.mistakes.filter((m) => m.questionId !== questionId);
      persistLocalAndScheduleSync();
      return { mistakes: state.mistakes };
    }
  }

  if (url === '/api/essays/drafts' && method === 'POST') {
    const draft = {
      id: `draft-${Date.now()}`,
      title: body.title?.trim() || '未命名练笔',
      questionType: body.questionType || '归纳概括',
      targetWords: Number(body.targetWords) || 350,
      content: body.content || '',
      updatedAt: new Date().toISOString(),
    };
    state.essays.drafts = [draft, ...(state.essays.drafts || [])];
    persistLocalAndScheduleSync();
    return { draft, drafts: state.essays.drafts };
  }

  if (url.startsWith('/api/essays/drafts/')) {
    const draftId = decodeURIComponent(url.slice('/api/essays/drafts/'.length));
    if (method === 'PUT') {
      let updatedDraft = null;
      state.essays.drafts = (state.essays.drafts || []).map((d) => {
        if (d.id !== draftId) return d;
        updatedDraft = {
          ...d,
          ...body,
          updatedAt: new Date().toISOString(),
        };
        return updatedDraft;
      });
      persistLocalAndScheduleSync();
      return { draft: updatedDraft, drafts: state.essays.drafts };
    }
    if (method === 'DELETE') {
      state.essays.drafts = (state.essays.drafts || []).filter((d) => d.id !== draftId);
      persistLocalAndScheduleSync();
      return { drafts: state.essays.drafts };
    }
  }

  if (url === '/api/essays/materials' && method === 'POST') {
    const material = {
      id: `mat-${Date.now()}`,
      theme: (body.theme || '综合主题').trim(),
      title: body.title.trim(),
      quote: body.quote.trim(),
      usage: (body.usage || '日常积累').trim(),
    };
    state.essays.materials = [material, ...(state.essays.materials || [])];
    persistLocalAndScheduleSync();
    return { material, materials: state.essays.materials };
  }

  if (url.startsWith('/api/notes/')) {
    const filename = decodeURIComponent(url.slice('/api/notes/'.length));
    if (method === 'GET') {
      if (Object.prototype.hasOwnProperty.call(state.customNotes, filename)) {
        return { filename, content: state.customNotes[filename] };
      }
      const res = await fetch(`./notes/${encodeURIComponent(filename)}`);
      if (!res.ok) throw new Error('笔记文件不存在');
      return { filename, content: await res.text() };
    }
    if (method === 'PUT') {
      state.customNotes[filename] = body.content;
      const headingMatch = String(body.content || '').match(/^#\s+(.+)$/m);
      const title = headingMatch
        ? headingMatch[1].trim()
        : filename.replace(/\.md$/i, '');
      const idx = state.notesList.findIndex((n) => n.filename === filename);
      const entry = { filename, title, updatedAt: new Date().toISOString() };
      if (idx >= 0) state.notesList[idx] = entry;
      else state.notesList.push(entry);
      state.notesList.sort((a, b) => a.filename.localeCompare(b.filename, 'zh-CN'));
      persistLocalAndScheduleSync();
      return { filename, content: body.content, notesList: state.notesList };
    }
  }

  throw new Error(`离线模式不支持的操作: ${method} ${url}`);
}

async function api(url, options = {}) {
  if (state.runtimeMode === 'static') {
    return handleStaticApi(url, options);
  }
  const targetUrl = url.startsWith('/') ? `.${url}` : url;
  const res = await fetch(targetUrl, {
    headers: { 'Content-Type': 'application/json', ...(options.headers || {}) },
    ...options,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data.error || `请求失败 (${res.status})`);
  }
  const method = (options.method || 'GET').toUpperCase();
  if (method !== 'GET') {
    setTimeout(() => {
      if (url === '/api/notes/' || url.startsWith('/api/notes/')) {
        if (data.content !== undefined) state.customNotes[data.filename] = data.content;
      }
      persistLocalAndScheduleSync();
    }, 0);
  }
  return data;
}

function getTodayStr() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(
    d.getDate()
  ).padStart(2, '0')}`;
}

function daysUntil(dateStr) {
  if (!dateStr) return '--';
  const target = new Date(`${dateStr}T00:00:00`);
  const now = new Date();
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const diff = Math.ceil((target - today) / (1000 * 60 * 60 * 24));
  return diff >= 0 ? diff : 0;
}

function formatDuration(sec) {
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

function updateTopbar() {
  document.getElementById('page-title').textContent =
    VIEW_TITLES[state.activeView] || '备考工作台';
  if (state.progress) {
    document.getElementById('topbar-exam-name').textContent =
      state.progress.examName || '云南省公务员考试（省考）';
    document.getElementById('topbar-countdown').textContent = `${daysUntil(
      state.progress.examDate
    )} 天`;
  }
  const unmasteredCount = state.mistakes.filter((m) => !m.mastered).length;
  document.getElementById('mistake-badge').textContent = String(unmasteredCount);
  const mobileBadge = document.getElementById('mobile-mistake-badge');
  if (mobileBadge) mobileBadge.textContent = String(unmasteredCount);
}

function switchView(viewName) {
  state.activeView = viewName;
  document.querySelectorAll('#sidebar-nav .nav-item').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.view === viewName);
  });
  document.querySelectorAll('#bottom-nav .bottom-nav-item[data-view]').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.view === viewName);
  });
  const sheet = document.getElementById('mobile-more-sheet');
  if (sheet) sheet.classList.add('hidden');
  updateTopbar();
  renderCurrentView();
}

/* ==================== UI Prefs (Portrait / Theme / Font) ==================== */
const UI_PREFS_KEY = 'gongkao_ui_prefs_v1';

function loadUiPrefs() {
  try {
    const raw = localStorage.getItem(UI_PREFS_KEY);
    return {
      layoutMode: 'auto', // 'auto' | 'portrait' | 'wide'
      theme: 'light', // 'light' | 'dark'
      fontSize: 'normal', // 'normal' | 'large'
      ...(raw ? JSON.parse(raw) : {}),
    };
  } catch {
    return { layoutMode: 'auto', theme: 'light', fontSize: 'normal' };
  }
}

function saveUiPrefs(prefs) {
  try {
    localStorage.setItem(UI_PREFS_KEY, JSON.stringify(prefs));
  } catch {
    // ignore
  }
}

function isEffectivePortrait(prefs) {
  return (
    prefs.layoutMode === 'portrait' ||
    (prefs.layoutMode === 'auto' && window.innerWidth <= 680)
  );
}

function applyUiPrefs() {
  const prefs = loadUiPrefs();
  const portrait = isEffectivePortrait(prefs);
  document.body.classList.toggle('layout-portrait', portrait);
  document.body.classList.toggle('theme-dark', prefs.theme === 'dark');
  document.body.classList.toggle('font-large', prefs.fontSize === 'large');

  const layoutBtn = document.getElementById('layout-toggle-btn');
  const themeBtn = document.getElementById('theme-toggle-btn');
  const fontBtn = document.getElementById('font-toggle-btn');
  if (layoutBtn) {
    layoutBtn.textContent = portrait ? '切宽屏' : '切竖屏';
    layoutBtn.classList.toggle('active', portrait);
  }
  if (themeBtn) {
    themeBtn.textContent = prefs.theme === 'dark' ? '日间' : '暗夜';
    themeBtn.classList.toggle('active', prefs.theme === 'dark');
  }
  if (fontBtn) {
    fontBtn.textContent = prefs.fontSize === 'large' ? '标准字' : '大字';
    fontBtn.classList.toggle('active', prefs.fontSize === 'large');
  }
}

function initUiPrefs() {
  applyUiPrefs();
  window.addEventListener('resize', applyUiPrefs);

  document.getElementById('layout-toggle-btn')?.addEventListener('click', () => {
    const prefs = loadUiPrefs();
    const currentlyPortrait = isEffectivePortrait(prefs);
    prefs.layoutMode = currentlyPortrait ? 'wide' : 'portrait';
    saveUiPrefs(prefs);
    applyUiPrefs();
    showToast(currentlyPortrait ? '已切换为宽屏模式' : '已切换为手机竖屏模式');
  });

  document.getElementById('theme-toggle-btn')?.addEventListener('click', () => {
    const prefs = loadUiPrefs();
    prefs.theme = prefs.theme === 'dark' ? 'light' : 'dark';
    saveUiPrefs(prefs);
    applyUiPrefs();
  });

  document.getElementById('font-toggle-btn')?.addEventListener('click', () => {
    const prefs = loadUiPrefs();
    prefs.fontSize = prefs.fontSize === 'large' ? 'normal' : 'large';
    saveUiPrefs(prefs);
    applyUiPrefs();
  });

  document.querySelectorAll('#bottom-nav .bottom-nav-item[data-view]').forEach((btn) => {
    btn.addEventListener('click', () => switchView(btn.dataset.view));
  });

  const moreBtn = document.getElementById('mobile-more-btn');
  const moreSheet = document.getElementById('mobile-more-sheet');
  if (moreBtn && moreSheet) {
    moreBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      moreSheet.classList.toggle('hidden');
    });
    document.addEventListener('click', (e) => {
      if (!moreSheet.classList.contains('hidden') && !moreSheet.contains(e.target)) {
        moreSheet.classList.add('hidden');
      }
    });
  }

  document.querySelectorAll('[data-more-view]').forEach((btn) => {
    btn.addEventListener('click', () => switchView(btn.dataset.moreView));
  });

  document.getElementById('more-ipad-guide')?.addEventListener('click', () => {
    state.notesView.selectedFilename = '06-iPad与GoodNotes保姆级使用手册.md';
    state.notesView.content = '';
    switchView('notes');
    loadNoteContent('06-iPad与GoodNotes保姆级使用手册.md');
  });

  document.getElementById('more-exam-config')?.addEventListener('click', () => {
    moreSheet?.classList.add('hidden');
    document.getElementById('exam-config-btn')?.click();
  });
}

/* ==================== Pomodoro Timer ==================== */
function renderPomodoro() {
  const modeBtn = document.getElementById('pomo-mode-btn');
  const timeEl = document.getElementById('pomo-time');
  const toggleBtn = document.getElementById('pomo-toggle-btn');
  modeBtn.textContent = state.pomo.mode === 'focus' ? '专注' : '休息';
  timeEl.textContent = formatDuration(state.pomo.secondsLeft);
  toggleBtn.textContent = state.pomo.running ? '暂停' : '开始';
}

function stopPomodoroInterval() {
  if (state.pomo.intervalId) {
    clearInterval(state.pomo.intervalId);
    state.pomo.intervalId = null;
  }
  state.pomo.running = false;
}

async function onPomodoroComplete() {
  stopPomodoroInterval();
  if (state.pomo.mode === 'focus') {
    const newTotal = (Number(state.progress?.totalStudyMinutes) || 0) + 25;
    try {
      const res = await api('/api/progress', {
        method: 'PUT',
        body: JSON.stringify({ totalStudyMinutes: newTotal, checkInToday: true }),
      });
      state.progress = res.progress;
      showToast('完成 1 个番茄专注（+25 分钟）！');
      if (state.activeView === 'dashboard') renderCurrentView();
    } catch {
      showToast('专注结束，计时已记录');
    }
    state.pomo.mode = 'break';
    state.pomo.secondsLeft = 5 * 60;
  } else {
    showToast('休息结束，准备开始下一轮专注');
    state.pomo.mode = 'focus';
    state.pomo.secondsLeft = 25 * 60;
  }
  renderPomodoro();
}

function initPomodoro() {
  document.getElementById('pomo-mode-btn').addEventListener('click', () => {
    stopPomodoroInterval();
    state.pomo.mode = state.pomo.mode === 'focus' ? 'break' : 'focus';
    state.pomo.secondsLeft = state.pomo.mode === 'focus' ? 25 * 60 : 5 * 60;
    renderPomodoro();
  });

  document.getElementById('pomo-toggle-btn').addEventListener('click', () => {
    if (state.pomo.running) {
      stopPomodoroInterval();
      renderPomodoro();
      return;
    }
    state.pomo.running = true;
    state.pomo.intervalId = setInterval(() => {
      state.pomo.secondsLeft -= 1;
      if (state.pomo.secondsLeft <= 0) {
        onPomodoroComplete();
      } else {
        renderPomodoro();
      }
    }, 1000);
    renderPomodoro();
  });

  document.getElementById('pomo-reset-btn').addEventListener('click', () => {
    stopPomodoroInterval();
    state.pomo.secondsLeft = state.pomo.mode === 'focus' ? 25 * 60 : 5 * 60;
    renderPomodoro();
  });

  renderPomodoro();
}

/* ==================== View 1: Dashboard ==================== */
function renderDashboard(container) {
  const p = state.progress;
  const sessions = p.sessions || [];
  const totalAnswered = sessions.reduce((acc, s) => acc + (s.total || 0), 0);
  const totalCorrect = sessions.reduce((acc, s) => acc + (s.correct || 0), 0);
  const accuracy = totalAnswered ? Math.round((totalCorrect / totalAnswered) * 100) : 0;
  const unmastered = state.mistakes.filter((m) => !m.mastered).length;
  const checkedInToday = (p.checkInDates || []).includes(getTodayStr());

  const moduleStats = MODULES.map((mod) => {
    const modSessions = sessions.filter((s) => s.module === mod);
    const modTotal = modSessions.reduce((a, s) => a + (s.total || 0), 0);
    const modCorrect = modSessions.reduce((a, s) => a + (s.correct || 0), 0);
    const modMistakes = state.mistakes.filter((m) => {
      const q = state.questions.find((item) => item.id === m.questionId);
      return q && q.module === mod && !m.mastered;
    }).length;
    const rate = modTotal > 0 ? Math.round((modCorrect / modTotal) * 100) : null;
    const qCount = state.questions.filter((q) => q.module === mod).length;
    return { mod, modTotal, rate, modMistakes, qCount };
  });

  const tasksHtml = (p.tasks || [])
    .map(
      (t) => `
      <div class="task-item ${t.done ? 'done' : ''}">
        <input type="checkbox" data-toggle-task="${escapeHtml(t.id)}" ${t.done ? 'checked' : ''} />
        <span class="badge badge-accent">${escapeHtml(t.module)}</span>
        <span class="task-text">${escapeHtml(t.text)}</span>
        <button class="btn-icon" data-delete-task="${escapeHtml(t.id)}" title="删除任务">✕</button>
      </div>`
    )
    .join('');

  container.innerHTML = `
    <div class="stack-lg">
      <div class="grid-4">
        <div class="stat-card">
          <div class="stat-label">距离 ${escapeHtml(p.examName)}</div>
          <div class="stat-value" style="color: var(--vermilion)">${daysUntil(p.examDate)} 天</div>
          <div class="stat-sub">目标日期：${escapeHtml(p.examDate)}</div>
        </div>
        <div class="stat-card">
          <div class="stat-label">累计刷题 / 正确率</div>
          <div class="stat-value">${totalAnswered} 题</div>
          <div class="stat-sub">综合正确率：${accuracy}%（每日目标 ${p.dailyTargetQuestions || 30} 题）</div>
        </div>
        <div class="stat-card">
          <div class="stat-label">错题待攻克</div>
          <div class="stat-value" style="color: ${unmastered > 0 ? 'var(--amber)' : 'var(--sage)'}">${unmastered} 题</div>
          <div class="stat-sub">总错题记录：${state.mistakes.length} 题</div>
        </div>
        <div class="stat-card">
          <div class="stat-label">连续打卡 / 专注时长</div>
          <div class="stat-value" style="color: var(--sage)">${p.streakDays || 0} 天</div>
          <div class="stat-sub">累计学习 ${p.totalStudyMinutes || 0} 分钟</div>
        </div>
      </div>

      <div class="grid-2">
        <div class="card">
          <div class="card-header">
            <h2 class="card-title">行测五大模块掌握度</h2>
            <button class="btn btn-sm ${checkedInToday ? 'btn-outline' : 'btn-sage'}" id="checkin-btn" ${checkedInToday ? 'disabled' : ''}>
              ${checkedInToday ? '今日已打卡' : '今日学习打卡'}
            </button>
          </div>
          <div class="stack-md">
            ${moduleStats
              .map(
                (ms) => `
              <div>
                <div style="display:flex;justify-content:space-between;font-size:13.5px;margin-bottom:4px;">
                  <span><strong>${ms.mod}</strong> <span style="color:var(--ink-muted)">(题库 ${ms.qCount} 题)</span></span>
                  <span>${ms.rate !== null ? `正确率 ${ms.rate}%` : '暂未专项作答'} · 待攻克 ${ms.modMistakes}</span>
                </div>
                <div class="progress-track">
                  <div class="progress-fill ${ms.rate >= 80 ? 'sage' : ''}" style="width:${ms.rate !== null ? ms.rate : 8}%"></div>
                </div>
              </div>`
              )
              .join('')}
          </div>
        </div>

        <div class="card">
          <div class="card-header">
            <h2 class="card-title">今日学习任务清单</h2>
            <span class="badge">${(p.tasks || []).filter((t) => t.done).length} / ${(p.tasks || []).length} 完成</span>
          </div>
          <div class="task-list" id="task-list">
            ${tasksHtml || '<div class="empty-state">暂无任务，添加一条开始今天的学习吧</div>'}
          </div>
          <form class="inline-add" id="add-task-form">
            <select id="new-task-module">
              <option value="行测">行测</option>
              <option value="资料分析">资料分析</option>
              <option value="判断推理">判断推理</option>
              <option value="言语理解">言语理解</option>
              <option value="数量关系">数量关系</option>
              <option value="申论">申论</option>
            </select>
            <input type="text" id="new-task-text" placeholder="添加今日学习任务..." required />
            <button type="submit" class="btn btn-primary">添加</button>
          </form>
        </div>
      </div>

      <div class="grid-3">
        <div class="card">
          <h3 class="card-title">10 分钟系统微课</h3>
          <p style="color:var(--ink-secondary);font-size:13.5px;">基于《花生资料分析笔记》与云南真题精编，支持一键导出 GoodNotes 手写讲义 PDF。</p>
          <div style="display:flex;gap:8px;flex-wrap:wrap;">
            <button class="btn btn-primary" data-jump-view="courses">进入系统微课</button>
            <button class="btn btn-outline" id="open-ipad-manual-btn">iPad 使用手册</button>
          </div>
        </div>
        <div class="card">
          <h3 class="card-title">随手刷 1 题（零碎时间）</h3>
          <p style="color:var(--ink-secondary);font-size:13.5px;">打开手机随时做 1–2 道云南真题，点选即出解析，错题自动收入错题本。</p>
          <div style="display:flex;gap:8px;flex-wrap:wrap;">
            <button class="btn btn-primary" data-jump-view="casual">立刻随手刷</button>
            <button class="btn btn-outline" id="dash-quick-sprint-btn">3 分钟快刷 (5题)</button>
          </div>
        </div>
        <div class="card">
          <h3 class="card-title">资料分析百化分速测</h3>
          <p style="color:var(--ink-secondary);font-size:13.5px;">10 题随机百化分与增长量/基期估算快练，提升考场直觉。</p>
          <button class="btn btn-outline" data-jump-view="speedmath">进入速算训练</button>
        </div>
      </div>
    </div>
  `;

  const checkinBtn = document.getElementById('checkin-btn');
  if (checkinBtn && !checkedInToday) {
    checkinBtn.addEventListener('click', async () => {
      const res = await api('/api/progress', {
        method: 'PUT',
        body: JSON.stringify({ checkInToday: true }),
      });
      state.progress = res.progress;
      showToast('今日打卡成功！坚持就是上岸。');
      renderCurrentView();
    });
  }

  container.querySelectorAll('[data-toggle-task]').forEach((cb) => {
    cb.addEventListener('change', async () => {
      const id = cb.dataset.toggleTask;
      const tasks = (state.progress.tasks || []).map((t) =>
        t.id === id ? { ...t, done: cb.checked } : t
      );
      const res = await api('/api/progress', {
        method: 'PUT',
        body: JSON.stringify({ tasks }),
      });
      state.progress = res.progress;
      renderCurrentView();
    });
  });

  container.querySelectorAll('[data-delete-task]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const id = btn.dataset.deleteTask;
      const tasks = (state.progress.tasks || []).filter((t) => t.id !== id);
      const res = await api('/api/progress', {
        method: 'PUT',
        body: JSON.stringify({ tasks }),
      });
      state.progress = res.progress;
      renderCurrentView();
    });
  });

  document.getElementById('add-task-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const textInput = document.getElementById('new-task-text');
    const modInput = document.getElementById('new-task-module');
    const text = textInput.value.trim();
    if (!text) return;
    const tasks = [
      ...(state.progress.tasks || []),
      { id: `task-${Date.now()}`, text, module: modInput.value, done: false },
    ];
    const res = await api('/api/progress', {
      method: 'PUT',
      body: JSON.stringify({ tasks }),
    });
    state.progress = res.progress;
    renderCurrentView();
  });

  container.querySelectorAll('[data-jump-view]').forEach((btn) => {
    btn.addEventListener('click', () => switchView(btn.dataset.jumpView));
  });

  const ipadBtn = document.getElementById('open-ipad-manual-btn');
  if (ipadBtn) {
    ipadBtn.addEventListener('click', () => {
      state.notesView.selectedFilename = '06-iPad与GoodNotes保姆级使用手册.md';
      state.notesView.content = '';
      switchView('notes');
      loadNoteContent('06-iPad与GoodNotes保姆级使用手册.md');
    });
  }

  document.getElementById('dash-quick-sprint-btn')?.addEventListener('click', startQuickSprint);
}

function startQuickSprint() {
  const unmasteredIds = new Set(
    state.mistakes.filter((m) => !m.mastered).map((m) => m.questionId)
  );
  const priority = state.questions.filter((q) => unmasteredIds.has(q.id));
  const rest = state.questions
    .filter((q) => !unmasteredIds.has(q.id))
    .sort(() => Math.random() - 0.5);
  const picked = [...priority, ...rest].slice(0, 5);
  if (picked.length === 0) {
    showToast('题库暂无题目');
    return;
  }
  if (state.practice.timerId) {
    clearInterval(state.practice.timerId);
  }
  state.practice = {
    module: '碎片5题快刷',
    mode: '逐题练习',
    pool: picked,
    index: 0,
    answers: {},
    revealed: {},
    startedAt: Date.now(),
    elapsedSec: 0,
    timerId: null,
    finishedSummary: null,
  };
  switchView('practice');
  showToast('已抽取 5 道碎片快刷题（优先薄弱错题）');
}

/* ==================== View 1.5: Casual Drill (随手刷) ==================== */
function getFilteredQuestions(moduleName = '全部', subTypeName = '全部', sourceName = '全部') {
  return state.questions.filter((q) => {
    if (moduleName !== '全部' && q.module !== moduleName) return false;
    if (subTypeName !== '全部' && q.subType !== subTypeName) return false;
    if (sourceName !== '全部' && (q.source || '其他') !== sourceName) return false;
    return true;
  });
}

function getModuleCounts() {
  const counts = { 全部: state.questions.length };
  for (const m of MODULES) counts[m] = 0;
  for (const q of state.questions) {
    counts[q.module] = (counts[q.module] || 0) + 1;
  }
  return counts;
}

function getSubTypeEntries(moduleName) {
  if (moduleName === '全部') return [];
  const map = new Map();
  for (const q of state.questions) {
    if (q.module !== moduleName) continue;
    const st = q.subType || '综合';
    map.set(st, (map.get(st) || 0) + 1);
  }
  return [...map.entries()].sort((a, b) => b[1] - a[1]);
}

function getSourceEntries(moduleName = '全部', subTypeName = '全部') {
  const map = new Map();
  for (const q of state.questions) {
    if (moduleName !== '全部' && q.module !== moduleName) continue;
    if (subTypeName !== '全部' && q.subType !== subTypeName) continue;
    const src = q.source || '其他';
    map.set(src, (map.get(src) || 0) + 1);
  }
  return [...map.entries()].sort((a, b) => b[1] - a[1]);
}

function shuffleArray(arr) {
  const copy = [...arr];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

function pickNextCasualQuestion() {
  const cv = state.casualView;
  const modPool = getFilteredQuestions(cv.module, cv.subType, cv.source);

  if (modPool.length === 0) {
    cv.currentId = null;
    cv.selected = null;
    cv.addedMistake = false;
    return null;
  }

  const seenSet = new Set(state.progress?.seenQuestionIds || []);
  const sessionSet = new Set(cv.sessionSeenIds || []);
  let candidates = modPool.filter((q) => !sessionSet.has(q.id));
  if (cv.unseenOnly) {
    const unseen = candidates.filter((q) => !seenSet.has(q.id));
    if (unseen.length > 0) {
      candidates = unseen;
    } else if (candidates.length === 0) {
      cv.sessionSeenIds = [];
      candidates = modPool;
      showToast('本模块已刷完一轮，已为你重新洗牌');
    } else {
      showToast('本模块未刷题已刷完，为你随机巩固已刷题');
    }
  } else if (candidates.length === 0) {
    cv.sessionSeenIds = [];
    candidates = modPool;
  }

  const picked = candidates[Math.floor(Math.random() * candidates.length)];
  cv.currentId = picked.id;
  cv.selected = null;
  cv.addedMistake = false;
  if (!cv.sessionSeenIds.includes(picked.id)) {
    cv.sessionSeenIds.push(picked.id);
  }
  return picked;
}

async function submitCasualAnswer(question, optIdx, forceMistake = false) {
  const cv = state.casualView;
  const isCorrect = optIdx === question.answer;
  if (!forceMistake) {
    cv.selected = optIdx;
    cv.addedMistake = !isCorrect;
  } else {
    cv.addedMistake = true;
  }
  renderCurrentView();

  try {
    const res = await api('/api/casual/answer', {
      method: 'POST',
      body: JSON.stringify({
        questionId: question.id,
        selected: optIdx,
        correct: isCorrect,
        forceMistake,
      }),
    });
    state.progress = res.progress;
    state.mistakes = res.mistakes;
    updateTopbar();
    if (forceMistake) {
      showToast('已收入错题本，方便之后重点复习');
    }
    renderCurrentView();
  } catch (err) {
    showToast(err.message);
  }
}

function renderCasual(container) {
  const cv = state.casualView;
  const filteredPool = getFilteredQuestions(cv.module, cv.subType, cv.source);
  let q = filteredPool.find((item) => item.id === cv.currentId);
  if (!q) {
    q = pickNextCasualQuestion();
  }

  const stats = state.progress?.casualStats || {};
  const today = getTodayStr();
  const todayTotal = stats.todayDate === today ? Number(stats.todayTotal) || 0 : 0;
  const todayCorrect = stats.todayDate === today ? Number(stats.todayCorrect) || 0 : 0;
  const todayRate = todayTotal ? Math.round((todayCorrect / todayTotal) * 100) : 0;

  const modCounts = getModuleCounts();
  const subEntries = getSubTypeEntries(cv.module);
  const srcEntries = getSourceEntries(cv.module, cv.subType);
  const seenSet = new Set(state.progress?.seenQuestionIds || []);
  const unseenInFilter = filteredPool.filter((item) => !seenSet.has(item.id)).length;

  const subRowHtml =
    cv.module !== '全部' && subEntries.length > 1
      ? `<div class="subfilter-bar">
          <span class="subfilter-label">细分题型</span>
          <div class="filter-pills">
            <button class="pill-btn ${cv.subType === '全部' ? 'active' : ''}" data-casual-sub="全部">全部 <span class="pill-count">${modCounts[cv.module] || 0}</span></button>
            ${subEntries
              .map(
                ([st, cnt]) =>
                  `<button class="pill-btn ${cv.subType === st ? 'active' : ''}" data-casual-sub="${escapeHtml(st)}">${escapeHtml(st)} <span class="pill-count">${cnt}</span></button>`
              )
              .join('')}
          </div>
        </div>`
      : '';

  const filterHtml = `
    <div class="casual-header-bar">
      <div class="filter-pills">
        ${['全部', ...MODULES]
          .map(
            (m) =>
              `<button class="pill-btn ${cv.module === m ? 'active' : ''}" data-casual-mod="${m}">${m} <span class="pill-count">${modCounts[m] || 0}</span></button>`
          )
          .join('')}
      </div>
      ${subRowHtml}
      <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
        <select class="filter-select" id="casual-source-select" aria-label="按题源筛选">
          <option value="全部" ${cv.source === '全部' ? 'selected' : ''}>全部题源 (${getFilteredQuestions(cv.module, cv.subType, '全部').length})</option>
          ${srcEntries
            .map(
              ([src, cnt]) =>
                `<option value="${escapeHtml(src)}" ${cv.source === src ? 'selected' : ''}>${escapeHtml(src)} (${cnt})</option>`
            )
            .join('')}
        </select>
        <button class="pill-btn ${cv.unseenOnly ? 'active' : ''}" id="casual-unseen-toggle">
          ${cv.unseenOnly ? '✓ 优先未刷' : '全部随机'}
        </button>
        <span class="badge badge-accent">今日随手刷 ${todayTotal} 题 · 正确率 ${todayRate}%</span>
      </div>
    </div>
  `;

  if (!q) {
    container.innerHTML = `${filterHtml}<div class="card empty-state">当前模块暂无题目。</div>`;
  } else {
    const answered = cv.selected !== null;
    const isCorrect = answered && cv.selected === q.answer;
    const optionsHtml = q.options
      .map((opt, idx) => {
        let cls = 'option-btn';
        if (answered) {
          if (idx === q.answer) cls += ' correct';
          else if (cv.selected === idx) cls += ' wrong';
        }
        return `
          <button class="${cls}" data-casual-opt="${idx}" ${answered ? 'disabled' : ''}>
            <span class="option-letter">${LETTERS[idx]}</span>
            <span>${escapeHtml(opt)}</span>
          </button>`;
      })
      .join('');

    const analysisHtml = answered
      ? `
        <div class="analysis-box">
          <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:8px;">
            <strong style="color:${isCorrect ? 'var(--sage)' : 'var(--vermilion)'};">
              ${isCorrect ? '✓ 回答正确' : `✕ 回答错误（正确答案：${LETTERS[q.answer]}）`}
            </strong>
            ${
              cv.addedMistake
                ? '<span class="casual-saved-badge">已自动加入错题本</span>'
                : '<button class="btn btn-outline btn-sm" id="casual-force-mistake-btn">蒙对的？收入错题本</button>'
            }
          </div>
          <div style="font-size:14px;color:var(--ink-secondary);line-height:1.7;">${escapeHtml(q.analysis)}</div>
          <div style="margin-top:8px;font-size:12px;color:var(--ink-muted);">考点来源：${escapeHtml(q.keyPoint)}</div>
        </div>
        <div class="casual-action-row">
          <button class="btn btn-primary" id="casual-next-btn" style="width:100%;min-height:46px;font-size:15px;">
            下一题 →
          </button>
        </div>`
      : `
        <div class="casual-action-row">
          <span style="font-size:12.5px;color:var(--ink-muted);">点选答案即刻出解析（错题自动入库）</span>
          <button class="btn btn-outline btn-sm" id="casual-skip-btn">换一题</button>
        </div>`;

    container.innerHTML = `
      ${filterHtml}
      <div class="card">
        <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;">
          <div style="display:flex;gap:6px;align-items:center;flex-wrap:wrap;">
            <span class="badge badge-accent">${escapeHtml(q.module)}</span>
            <span class="badge">${escapeHtml(q.subType)}</span>
            ${q.source ? `<span class="badge badge-source">${escapeHtml(q.source)}</span>` : ''}
          </div>
          <span style="font-size:12px;color:var(--ink-muted);">当前筛选 ${filteredPool.length} 题 · 未刷 ${unseenInFilter} 题</span>
        </div>
        <div class="question-stem">${escapeHtml(q.stem)}</div>
        <div class="option-list">${optionsHtml}</div>
        ${analysisHtml}
      </div>
    `;
  }

  container.querySelectorAll('[data-casual-mod]').forEach((btn) => {
    btn.addEventListener('click', () => {
      cv.module = btn.dataset.casualMod;
      cv.subType = '全部';
      cv.source = '全部';
      cv.sessionSeenIds = [];
      pickNextCasualQuestion();
      renderCurrentView();
    });
  });

  container.querySelectorAll('[data-casual-sub]').forEach((btn) => {
    btn.addEventListener('click', () => {
      cv.subType = btn.dataset.casualSub;
      cv.source = '全部';
      cv.sessionSeenIds = [];
      pickNextCasualQuestion();
      renderCurrentView();
    });
  });

  document.getElementById('casual-source-select')?.addEventListener('change', (e) => {
    cv.source = e.target.value;
    cv.sessionSeenIds = [];
    pickNextCasualQuestion();
    renderCurrentView();
  });

  document.getElementById('casual-unseen-toggle')?.addEventListener('click', () => {
    cv.unseenOnly = !cv.unseenOnly;
    renderCurrentView();
  });

  container.querySelectorAll('[data-casual-opt]').forEach((btn) => {
    btn.addEventListener('click', () => {
      submitCasualAnswer(q, Number(btn.dataset.casualOpt), false);
    });
  });

  document.getElementById('casual-force-mistake-btn')?.addEventListener('click', () => {
    submitCasualAnswer(q, cv.selected, true);
  });

  document.getElementById('casual-next-btn')?.addEventListener('click', () => {
    pickNextCasualQuestion();
    renderCurrentView();
  });

  document.getElementById('casual-skip-btn')?.addEventListener('click', () => {
    pickNextCasualQuestion();
    renderCurrentView();
  });
}

/* ==================== View 2: Courses (系统微课) ==================== */
function renderCourses(container) {
  const courses = state.courses || [];
  if (courses.length === 0) {
    container.innerHTML = `<div class="card empty-state">暂无微课内容。</div>`;
    return;
  }

  const cv = state.courseView;
  const courseModules = ['全部', '资料分析', '判断推理', '言语理解', '数量关系', '申论'];
  const filteredCourses =
    cv.module === '全部'
      ? courses
      : courses.filter((c) => c.module === cv.module);

  const activePool = filteredCourses.length > 0 ? filteredCourses : courses;
  if (!cv.selectedId || !activePool.some((c) => c.id === cv.selectedId)) {
    cv.selectedId = activePool[0].id;
  }
  const current = activePool.find((c) => c.id === cv.selectedId);
  const completedSet = new Set(state.progress?.completedLessons || []);
  const isCompleted = completedSet.has(current.id);
  const doneCount = courses.filter((c) => completedSet.has(c.id)).length;
  const pct = Math.round((doneCount / courses.length) * 100);

  const modulePillsHtml = `
    <div class="filter-pills">
      ${courseModules
        .map(
          (m) =>
            `<button class="pill-btn ${cv.module === m ? 'active' : ''}" data-course-mod="${m}">${m}</button>`
        )
        .join('')}
    </div>
  `;

  const listHtml = activePool
    .map((c) => {
      const done = completedSet.has(c.id);
      return `
        <button class="list-item-btn ${c.id === current.id ? 'active' : ''}" data-select-course="${escapeHtml(c.id)}">
          <div style="display:flex;justify-content:space-between;align-items:center;gap:6px;width:100%;">
            <span class="badge badge-accent">${escapeHtml(c.module)}</span>
            <span style="font-size:12px;color:${done ? 'var(--sage)' : 'var(--ink-muted)'};font-weight:600;">
              ${done ? '✓ 已学完' : `${c.durationMin} 分钟`}
            </span>
          </div>
          <span class="list-item-title">${escapeHtml(c.title)}</span>
        </button>`;
    })
    .join('');

  const sectionsHtml = (current.sections || [])
    .map(
      (sec) => `
      <div class="course-card-section">
        <h3>${escapeHtml(sec.heading)}</h3>
        <ul class="course-points">
          ${(sec.points || []).map((pt) => `<li>${escapeHtml(pt)}</li>`).join('')}
        </ul>
        ${sec.tip ? `<div class="course-tip-box">考场口诀：${escapeHtml(sec.tip)}</div>` : ''}
      </div>`
    )
    .join('');

  const practiceHtml = (current.practice || [])
    .map((q, qIdx) => {
      const selected = cv.answers[q.id];
      const answered = selected !== undefined;
      return `
        <div class="course-practice-item">
          <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px;">
            <span class="badge badge-accent">随堂练习 ${qIdx + 1} · ${escapeHtml(q.tag)}</span>
            ${
              answered
                ? `<span class="badge ${selected === q.answer ? 'badge-sage' : 'badge-vermilion'}">${
                    selected === q.answer ? '回答正确' : `参考答案：${LETTERS[q.answer]}`
                  }</span>`
                : ''
            }
          </div>
          <div style="font-size:14.5px;line-height:1.7;margin-bottom:12px;white-space:pre-wrap;">${escapeHtml(q.stem)}</div>
          <div class="grid-2">
            ${q.options
              .map((opt, idx) => {
                let cls = 'option-btn';
                if (answered) {
                  if (idx === q.answer) cls += ' correct';
                  else if (selected === idx) cls += ' wrong';
                }
                return `<button class="${cls}" data-course-q="${escapeHtml(q.id)}" data-course-opt="${idx}">
                  <span class="option-letter">${LETTERS[idx]}</span>
                  <span>${escapeHtml(opt)}</span>
                </button>`;
              })
              .join('')}
          </div>
          <div class="print-only scratchpad-box">草稿演算区（GoodNotes 手写区）</div>
          ${
            answered
              ? `<div class="analysis-box no-print" style="margin-top:12px;">
                  <strong>解析：</strong>${escapeHtml(q.analysis)}
                </div>`
              : ''
          }
        </div>`;
    })
    .join('');

  const printAnswerSheetHtml = `
    <div class="print-only print-answer-sheet">
      <h2>本课随堂真题答案与解析（${escapeHtml(current.title)}）</h2>
      <div class="stack-md">
        ${(current.practice || [])
          .map(
            (q, idx) => `
          <div style="padding:10px 0;border-bottom:1px solid #DDD6C8;">
            <div><strong>第 ${idx + 1} 题（${escapeHtml(q.tag)}）</strong>：正确答案 <strong>${LETTERS[q.answer]}</strong></div>
            <div style="margin-top:4px;font-size:13px;color:#333;">${escapeHtml(q.analysis)}</div>
          </div>`
          )
          .join('')}
      </div>
    </div>
  `;

  container.innerHTML = `
    <div class="split-pane">
      <div class="card stack-md course-list-panel">
        <div style="display:flex;justify-content:space-between;align-items:center;">
          <strong>微课目录</strong>
          <span class="badge">${doneCount} / ${courses.length} 已学完</span>
        </div>
        <div class="progress-track">
          <div class="progress-fill sage" style="width:${pct}%"></div>
        </div>
        ${modulePillsHtml}
        <div class="stack-md">${listHtml}</div>
        <div style="padding-top:10px;border-top:1px solid var(--border);font-size:12.5px;color:var(--ink-secondary);">
          不会在 iPad 上导出手写讲义？
          <button class="btn btn-outline btn-sm" id="course-ipad-guide-btn" style="width:100%;margin-top:6px;">查看 iPad 保姆级手册</button>
        </div>
      </div>

      <div class="card course-reader-card stack-lg">
        <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:12px;flex-wrap:wrap;">
          <div>
            <div style="display:flex;gap:6px;align-items:center;margin-bottom:6px;flex-wrap:wrap;">
              <span class="badge badge-accent">${escapeHtml(current.module)}</span>
              <span class="badge">${escapeHtml(current.source)}</span>
              <span class="badge">${current.durationMin} 分钟</span>
            </div>
            <h2 style="margin:0;font-size:20px;">${escapeHtml(current.title)}</h2>
            <p style="margin:6px 0 0;font-size:13.5px;color:var(--ink-secondary);">${escapeHtml(current.summary)}</p>
          </div>
          <div class="no-print" style="display:flex;gap:8px;flex-wrap:wrap;">
            <button class="btn btn-outline btn-sm" id="export-course-pdf-btn">导出 GoodNotes PDF</button>
            <button class="btn btn-sm ${isCompleted ? 'btn-sage' : 'btn-primary'}" id="toggle-course-done-btn">
              ${isCompleted ? '✓ 本课已学完' : '标记本课已学完'}
            </button>
          </div>
        </div>

        <div class="stack-md">${sectionsHtml}</div>

        <div class="stack-md">
          <h3 style="margin:0;font-size:16px;">本课随堂真题（点击作答 · 打印版自动附带草稿区与末页解析）</h3>
          ${practiceHtml}
        </div>

        ${printAnswerSheetHtml}
      </div>
    </div>
  `;

  container.querySelectorAll('[data-course-mod]').forEach((btn) => {
    btn.addEventListener('click', () => {
      cv.module = btn.dataset.courseMod;
      renderCurrentView();
    });
  });

  container.querySelectorAll('[data-select-course]').forEach((btn) => {
    btn.addEventListener('click', () => {
      cv.selectedId = btn.dataset.selectCourse;
      renderCurrentView();
    });
  });

  container.querySelectorAll('[data-course-q]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const qid = btn.dataset.courseQ;
      const opt = Number(btn.dataset.courseOpt);
      cv.answers[qid] = opt;
      renderCurrentView();
    });
  });

  const pdfBtn = document.getElementById('export-course-pdf-btn');
  if (pdfBtn) {
    pdfBtn.addEventListener('click', () => {
      showToast('iPad 提示：弹出预览后，双指在预览图向外捏开放大即可存入 GoodNotes');
      setTimeout(() => window.print(), 120);
    });
  }

  const doneBtn = document.getElementById('toggle-course-done-btn');
  if (doneBtn) {
    doneBtn.addEventListener('click', async () => {
      const set = new Set(state.progress?.completedLessons || []);
      if (set.has(current.id)) set.delete(current.id);
      else set.add(current.id);
      const res = await api('/api/progress', {
        method: 'PUT',
        body: JSON.stringify({ completedLessons: [...set], checkInToday: true }),
      });
      state.progress = res.progress;
      showToast(set.has(current.id) ? '已标记学完并同步打卡！' : '已取消完成标记');
      renderCurrentView();
    });
  }

  const guideBtn = document.getElementById('course-ipad-guide-btn');
  if (guideBtn) {
    guideBtn.addEventListener('click', () => {
      state.notesView.selectedFilename = '06-iPad与GoodNotes保姆级使用手册.md';
      state.notesView.content = '';
      switchView('notes');
      loadNoteContent('06-iPad与GoodNotes保姆级使用手册.md');
    });
  }
}

/* ==================== View 2: Practice ==================== */
function resetPracticeSession(
  moduleName = state.practice.module,
  modeName = state.practice.mode,
  subTypeName = state.practice.subType,
  sourceName = state.practice.source,
  batchSize = state.practice.batchSize
) {
  if (state.practice.timerId) {
    clearInterval(state.practice.timerId);
    state.practice.timerId = null;
  }
  const allMatching = getFilteredQuestions(moduleName, subTypeName, sourceName);
  const seenSet = new Set(state.progress?.seenQuestionIds || []);
  const unseen = shuffleArray(allMatching.filter((q) => !seenSet.has(q.id)));
  const seen = shuffleArray(allMatching.filter((q) => seenSet.has(q.id)));
  const limit = Number(batchSize) || 20;
  const pool = [...unseen, ...seen].slice(0, limit);

  state.practice = {
    module: moduleName,
    subType: subTypeName,
    source: sourceName,
    batchSize: limit,
    mode: modeName,
    pool,
    index: 0,
    answers: {},
    revealed: {},
    startedAt: Date.now(),
    elapsedSec: 0,
    timerId: null,
    finishedSummary: null,
  };

  if (pool.length > 0 && modeName === '限时模考') {
    state.practice.timerId = setInterval(() => {
      state.practice.elapsedSec = Math.floor((Date.now() - state.practice.startedAt) / 1000);
      const timerEl = document.getElementById('practice-timer-text');
      if (timerEl) timerEl.textContent = formatDuration(state.practice.elapsedSec);
    }, 1000);
  }
}

async function submitPracticeSession() {
  const pr = state.practice;
  if (pr.timerId) {
    clearInterval(pr.timerId);
    pr.timerId = null;
  }
  const durationSec = Math.max(
    1,
    Math.floor((Date.now() - pr.startedAt) / 1000)
  );
  const payloadAnswers = pr.pool
    .filter((q) => pr.answers[q.id] !== undefined)
    .map((q) => ({
      questionId: q.id,
      selected: pr.answers[q.id],
      correct: pr.answers[q.id] === q.answer,
    }));

  if (payloadAnswers.length === 0) {
    showToast('请至少作答一题后再提交');
    return;
  }

  const res = await api('/api/practice/submit', {
    method: 'POST',
    body: JSON.stringify({
      module: pr.module,
      mode: pr.mode,
      durationSec,
      answers: payloadAnswers,
    }),
  });
  state.progress = res.progress;
  state.mistakes = res.mistakes;
  pr.finishedSummary = res.summary;
  updateTopbar();
  showToast('练习已提交，错题已自动同步至错题本');
  renderCurrentView();
}

function renderPractice(container) {
  const pr = state.practice;
  if (pr.pool.length === 0 && state.questions.length > 0 && !pr.finishedSummary) {
    resetPracticeSession(pr.module, pr.mode, pr.subType, pr.source, pr.batchSize);
  }

  const modCounts = getModuleCounts();
  const subEntries = getSubTypeEntries(pr.module);
  const srcEntries = getSourceEntries(pr.module, pr.subType);
  const matchingTotal = getFilteredQuestions(pr.module, pr.subType, pr.source).length;

  const subRowHtml =
    pr.module !== '全部' && subEntries.length > 1
      ? `<div class="subfilter-bar" style="width:100%;">
          <span class="subfilter-label">细分题型</span>
          <div class="filter-pills">
            <button class="pill-btn ${pr.subType === '全部' ? 'active' : ''}" data-practice-sub="全部">全部 <span class="pill-count">${modCounts[pr.module] || 0}</span></button>
            ${subEntries
              .map(
                ([st, cnt]) =>
                  `<button class="pill-btn ${pr.subType === st ? 'active' : ''}" data-practice-sub="${escapeHtml(st)}">${escapeHtml(st)} <span class="pill-count">${cnt}</span></button>`
              )
              .join('')}
          </div>
        </div>`
      : '';

  const filterHtml = `
    <div class="toolbar">
      <div class="filter-pills">
        ${['全部', ...MODULES]
          .map(
            (m) =>
              `<button class="pill-btn ${pr.module === m ? 'active' : ''}" data-practice-mod="${m}">${m} <span class="pill-count">${modCounts[m] || 0}</span></button>`
          )
          .join('')}
      </div>
      ${subRowHtml}
      <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;width:100%;justify-content:space-between;">
        <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
          <div class="filter-pills">
            <button class="pill-btn ${pr.mode === '逐题练习' ? 'active' : ''}" data-practice-mode="逐题练习">逐题练习</button>
            <button class="pill-btn ${pr.mode === '限时模考' ? 'active' : ''}" data-practice-mode="限时模考">限时模考</button>
          </div>
          <select class="filter-select" id="practice-source-select" aria-label="按题源筛选">
            <option value="全部" ${pr.source === '全部' ? 'selected' : ''}>全部题源 (${getFilteredQuestions(pr.module, pr.subType, '全部').length})</option>
            ${srcEntries
              .map(
                ([src, cnt]) =>
                  `<option value="${escapeHtml(src)}" ${pr.source === src ? 'selected' : ''}>${escapeHtml(src)} (${cnt})</option>`
              )
              .join('')}
          </select>
          <select class="filter-select" id="practice-batch-select" aria-label="每组题量">
            ${[15, 20, 30, 50]
              .map(
                (n) =>
                  `<option value="${n}" ${pr.batchSize === n ? 'selected' : ''}>每组 ${n} 题</option>`
              )
              .join('')}
          </select>
          <button class="btn btn-outline btn-sm" id="practice-reshuffle-btn" title="从当前筛选池优先抽取未刷题">换一批 (${matchingTotal}题池)</button>
        </div>
        <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
          <button class="btn btn-primary btn-sm" id="practice-quick-sprint-btn">3分钟快刷5题</button>
          <button class="btn btn-outline btn-sm" id="open-question-modal-btn">+ 录入/导入题目</button>
        </div>
      </div>
    </div>
  `;

  if (pr.finishedSummary) {
    const s = pr.finishedSummary;
    const rate = Math.round((s.correct / s.total) * 100);
    const reviewHtml = pr.pool
      .filter((q) => pr.answers[q.id] !== undefined)
      .map((q, i) => {
        const userAns = pr.answers[q.id];
        const isOk = userAns === q.answer;
        return `
          <div class="card">
            <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;">
              <span class="badge ${isOk ? 'badge-sage' : 'badge-vermilion'}">${isOk ? '正确' : '错误'} · ${escapeHtml(q.module)}</span>
              <span style="font-size:12px;color:var(--ink-muted)">第 ${i + 1} 题 · ${escapeHtml(q.keyPoint)}</span>
            </div>
            <p style="margin:10px 0;font-weight:500;">${escapeHtml(q.stem)}</p>
            <div style="font-size:13.5px;color:var(--ink-secondary);">
              你的答案：<strong>${LETTERS[userAns]}</strong> ｜ 正确答案：<strong style="color:var(--sage)">${LETTERS[q.answer]}</strong>
            </div>
            <div class="analysis-box" style="margin-top:10px;">
              <strong>解析：</strong>${escapeHtml(q.analysis)}
            </div>
          </div>`;
      })
      .join('');

    container.innerHTML = `
      ${filterHtml}
      <div class="stack-lg">
        <div class="card">
          <div class="card-header">
            <h2 class="card-title">本次练习成绩单</h2>
            <button class="btn btn-primary" id="restart-practice-btn">再来一组</button>
          </div>
          <div class="grid-3">
            <div class="stat-card">
              <div class="stat-label">作答正确率</div>
              <div class="stat-value" style="color:var(--accent)">${rate}%</div>
              <div class="stat-sub">答对 ${s.correct} / ${s.total} 题</div>
            </div>
            <div class="stat-card">
              <div class="stat-label">本次用时</div>
              <div class="stat-value">${formatDuration(s.durationSec)}</div>
              <div class="stat-sub">模式：${escapeHtml(s.mode)}</div>
            </div>
            <div class="stat-card">
              <div class="stat-label">错题沉淀</div>
              <div class="stat-value" style="color:var(--vermilion)">${s.total - s.correct} 题</div>
              <div class="stat-sub">已自动收录至错题本</div>
            </div>
          </div>
        </div>
        <div class="stack-md">${reviewHtml}</div>
      </div>
    `;
  } else if (pr.pool.length === 0) {
    container.innerHTML = `${filterHtml}<div class="card empty-state">当前模块暂无题目，点击右上角「+ 录入/导入题目」添加练习题。</div>`;
  } else {
    const q = pr.pool[pr.index];
    const selected = pr.answers[q.id];
    const isRevealed = pr.mode === '逐题练习' && pr.revealed[q.id];
    const answeredCount = Object.keys(pr.answers).length;

    const optionsHtml = q.options
      .map((opt, idx) => {
        let cls = 'option-btn';
        if (isRevealed) {
          if (idx === q.answer) cls += ' correct';
          else if (selected === idx) cls += ' wrong';
        } else if (selected === idx) {
          cls += ' selected';
        }
        return `
          <button class="${cls}" data-option-idx="${idx}" ${isRevealed ? 'disabled' : ''}>
            <span class="option-letter">${LETTERS[idx]}</span>
            <span>${escapeHtml(opt)}</span>
          </button>`;
      })
      .join('');

    const analysisHtml = isRevealed
      ? `
        <div class="analysis-box">
          <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:6px;">
            <strong>${selected === q.answer ? '回答正确' : `回答错误（正确答案：${LETTERS[q.answer]}）`}</strong>
            <span class="badge badge-accent">考点：${escapeHtml(q.keyPoint)}</span>
          </div>
          <div style="font-size:14px;color:var(--ink-secondary);">${escapeHtml(q.analysis)}</div>
        </div>`
      : '';

    const sheetHtml =
      pr.mode === '限时模考'
        ? `
        <div class="card">
          <div class="card-header">
            <h3 class="card-title">答题卡</h3>
            <span class="badge" id="practice-timer-text">${formatDuration(pr.elapsedSec)}</span>
          </div>
          <div class="sheet-grid">
            ${pr.pool
              .map(
                (item, idx) => `
              <button class="sheet-num ${idx === pr.index ? 'current' : ''} ${
                  pr.answers[item.id] !== undefined ? 'answered' : ''
                }" data-jump-q="${idx}">${idx + 1}</button>`
              )
              .join('')}
          </div>
          <div style="margin-top:16px;">
            <button class="btn btn-sage" style="width:100%;" id="submit-practice-btn">交卷并查看解析 (${answeredCount}/${pr.pool.length})</button>
          </div>
        </div>`
        : '';

    container.innerHTML = `
      ${filterHtml}
      <div class="practice-layout ${pr.mode === '逐题练习' ? 'single' : ''}">
        <div class="card">
          <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;">
            <div style="display:flex;gap:6px;align-items:center;flex-wrap:wrap;">
              <span class="badge badge-accent">${escapeHtml(q.module)}</span>
              <span class="badge">${escapeHtml(q.subType)}</span>
              ${q.source ? `<span class="badge badge-source">${escapeHtml(q.source)}</span>` : ''}
            </div>
            <span style="font-family:var(--font-mono);font-size:13px;color:var(--ink-muted);">
              第 ${pr.index + 1} / ${pr.pool.length} 题
            </span>
          </div>

          <div class="question-stem">${escapeHtml(q.stem)}</div>
          <div class="option-list">${optionsHtml}</div>
          ${analysisHtml}

          <div style="display:flex;justify-content:space-between;align-items:center;margin-top:20px;gap:10px;">
            <button class="btn btn-outline" id="prev-q-btn" ${pr.index === 0 ? 'disabled' : ''}>上一题</button>
            <div style="display:flex;gap:8px;">
              ${
                pr.mode === '逐题练习' && answeredCount > 0
                  ? `<button class="btn btn-sage" id="submit-practice-btn">结束本组并结算 (${answeredCount}题)</button>`
                  : ''
              }
              <button class="btn btn-primary" id="next-q-btn" ${
                pr.index >= pr.pool.length - 1 ? 'disabled' : ''
              }>下一题</button>
            </div>
          </div>
          <div style="margin-top:10px;text-align:center;font-size:12px;color:var(--ink-muted);">
            提示：手机竖屏可左右滑动切换上一题 / 下一题
          </div>
        </div>
        ${sheetHtml}
      </div>
    `;
  }

  container.querySelectorAll('[data-practice-mod]').forEach((btn) => {
    btn.addEventListener('click', () => {
      resetPracticeSession(btn.dataset.practiceMod, state.practice.mode, '全部', '全部', state.practice.batchSize);
      renderCurrentView();
    });
  });

  container.querySelectorAll('[data-practice-sub]').forEach((btn) => {
    btn.addEventListener('click', () => {
      resetPracticeSession(state.practice.module, state.practice.mode, btn.dataset.practiceSub, '全部', state.practice.batchSize);
      renderCurrentView();
    });
  });

  document.getElementById('practice-source-select')?.addEventListener('change', (e) => {
    resetPracticeSession(state.practice.module, state.practice.mode, state.practice.subType, e.target.value, state.practice.batchSize);
    renderCurrentView();
  });

  document.getElementById('practice-batch-select')?.addEventListener('change', (e) => {
    resetPracticeSession(state.practice.module, state.practice.mode, state.practice.subType, state.practice.source, Number(e.target.value));
    renderCurrentView();
  });

  document.getElementById('practice-reshuffle-btn')?.addEventListener('click', () => {
    resetPracticeSession(state.practice.module, state.practice.mode, state.practice.subType, state.practice.source, state.practice.batchSize);
    renderCurrentView();
  });

  container.querySelectorAll('[data-practice-mode]').forEach((btn) => {
    btn.addEventListener('click', () => {
      resetPracticeSession(state.practice.module, btn.dataset.practiceMode, state.practice.subType, state.practice.source, state.practice.batchSize);
      renderCurrentView();
    });
  });

  const openModalBtn = document.getElementById('open-question-modal-btn');
  if (openModalBtn) {
    openModalBtn.addEventListener('click', () => {
      document.getElementById('question-modal').classList.remove('hidden');
    });
  }

  document.getElementById('practice-quick-sprint-btn')?.addEventListener('click', startQuickSprint);

  const restartBtn = document.getElementById('restart-practice-btn');
  if (restartBtn) {
    restartBtn.addEventListener('click', () => {
      resetPracticeSession(state.practice.module, state.practice.mode);
      renderCurrentView();
    });
  }

  container.querySelectorAll('[data-option-idx]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const idx = Number(btn.dataset.optionIdx);
      const q = state.practice.pool[state.practice.index];
      state.practice.answers[q.id] = idx;
      if (state.practice.mode === '逐题练习') {
        state.practice.revealed[q.id] = true;
      } else if (state.practice.index < state.practice.pool.length - 1) {
        state.practice.index += 1;
      }
      renderCurrentView();
    });
  });

  container.querySelectorAll('[data-jump-q]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.practice.index = Number(btn.dataset.jumpQ);
      renderCurrentView();
    });
  });

  const prevBtn = document.getElementById('prev-q-btn');
  if (prevBtn) {
    prevBtn.addEventListener('click', () => {
      if (state.practice.index > 0) {
        state.practice.index -= 1;
        renderCurrentView();
      }
    });
  }

  const nextBtn = document.getElementById('next-q-btn');
  if (nextBtn) {
    nextBtn.addEventListener('click', () => {
      if (state.practice.index < state.practice.pool.length - 1) {
        state.practice.index += 1;
        renderCurrentView();
      }
    });
  }

  const submitBtn = document.getElementById('submit-practice-btn');
  if (submitBtn) {
    submitBtn.addEventListener('click', submitPracticeSession);
  }
}

/* ==================== View 3: Speed Math ==================== */
function startFractionQuiz() {
  const all = state.speedMath.fractions || [];
  if (all.length < 4) return;
  const shuffled = [...all].sort(() => Math.random() - 0.5).slice(0, 10);
  const questions = shuffled.map((item) => {
    const askPercent = Math.random() > 0.5;
    const distractors = all
      .filter((x) => x.fraction !== item.fraction)
      .sort(() => Math.random() - 0.5)
      .slice(0, 3);
    const choices = [item, ...distractors].sort(() => Math.random() - 0.5);
    return {
      prompt: askPercent ? `${item.percent}%` : item.fraction,
      subPrompt: askPercent ? '对应百化分分数是？' : '对应百分数是？',
      options: choices.map((c) => (askPercent ? c.fraction : `${c.percent}%`)),
      answerIdx: choices.findIndex((c) => c.fraction === item.fraction),
      tip: item.tip,
    };
  });
  state.speed.fracQuiz = {
    questions,
    index: 0,
    correct: 0,
    startedAt: Date.now(),
    selected: null,
    finished: false,
    elapsedMs: 0,
  };
}

function generateEstimationQuestion() {
  const candidates = (state.speedMath.fractions || []).filter(
    (f) => Number.isInteger(f.denominator) && f.denominator >= 3 && f.denominator <= 16
  );
  const picked = candidates[Math.floor(Math.random() * candidates.length)];
  const isGrowthAmount = Math.random() > 0.4;
  const baseFactor = Math.floor(Math.random() * 50) + 25;

  if (isGrowthAmount) {
    const n = picked.denominator;
    const present = baseFactor * (n + 1);
    const exact = Math.round(present / (n + 1));
    const opts = [
      exact,
      Math.round(exact * 0.88),
      Math.round(exact * 1.12),
      Math.round(present / n),
    ];
    const uniqueOpts = [...new Set(opts)];
    while (uniqueOpts.length < 4) uniqueOpts.push(exact + uniqueOpts.length * 13);
    const shuffled = uniqueOpts.sort(() => Math.random() - 0.5);
    return {
      type: '增长量百化分估算',
      stem: `现期量为 ${present} 亿元，同比增长率约为 ${picked.percent}%，则增长量约为多少亿元？`,
      options: shuffled.map((v) => `${v} 亿元`),
      answerIdx: shuffled.indexOf(exact),
      explanation: `${picked.percent}% ≈ ${picked.fraction}（n=${n}），增长量 = 现期 / (n+1) = ${present} / ${n + 1} = ${exact} 亿元。`,
    };
  } else {
    const r = picked.percent / 100;
    const base = baseFactor * 10;
    const present = Math.round(base * (1 + r));
    const opts = [
      base,
      Math.round(base * 0.91),
      Math.round(base * 1.09),
      Math.round(present * (1 - r * 1.5)),
    ];
    const uniqueOpts = [...new Set(opts)];
    while (uniqueOpts.length < 4) uniqueOpts.push(base + uniqueOpts.length * 17);
    const shuffled = uniqueOpts.sort(() => Math.random() - 0.5);
    return {
      type: '基期量估算',
      stem: `现期量为 ${present} 万元，同比增长 ${picked.percent}%，则基期量约为多少万元？`,
      options: shuffled.map((v) => `${v} 万元`),
      answerIdx: shuffled.indexOf(base),
      explanation: `基期 = 现期 / (1 + ${picked.percent}%) ≈ ${present} / ${(1 + r).toFixed(3)} ≈ ${base} 万元。`,
    };
  }
}

function renderSpeedMath(container) {
  const sp = state.speed;
  const tabsHtml = `
    <div class="tab-bar">
      <button class="tab-btn ${sp.tab === 'fraction' ? 'active' : ''}" data-speed-tab="fraction">百化分速测 (10题)</button>
      <button class="tab-btn ${sp.tab === 'estimation' ? 'active' : ''}" data-speed-tab="estimation">资料分析估算快练</button>
      <button class="tab-btn ${sp.tab === 'reference' ? 'active' : ''}" data-speed-tab="reference">公式与百化分速查表</button>
    </div>
  `;

  let bodyHtml = '';
  if (sp.tab === 'fraction') {
    if (!sp.fracQuiz) startFractionQuiz();
    const qz = sp.fracQuiz;
    if (qz.finished) {
      const avgSec = (qz.elapsedMs / 1000 / qz.questions.length).toFixed(2);
      bodyHtml = `
        <div class="card" style="text-align:center;padding:32px 20px;">
          <h2>百化分速测完成</h2>
          <div class="drill-big">${qz.correct} / ${qz.questions.length}</div>
          <p style="color:var(--ink-secondary);">正确率 ${Math.round((qz.correct / qz.questions.length) * 100)}% · 平均每题耗时 <strong>${avgSec} 秒</strong></p>
          <button class="btn btn-primary" id="restart-frac-btn">再来一轮速测</button>
        </div>
      `;
    } else {
      const cur = qz.questions[qz.index];
      bodyHtml = `
        <div class="card">
          <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:14px;">
            <span class="badge badge-accent">第 ${qz.index + 1} / ${qz.questions.length} 题</span>
            <span style="font-size:13px;color:var(--ink-muted);">已答对 ${qz.correct} 题</span>
          </div>
          <div class="drill-prompt-card">
            <div style="font-size:13px;color:var(--ink-muted);">${cur.subPrompt}</div>
            <div class="drill-big">${escapeHtml(cur.prompt)}</div>
          </div>
          <div class="grid-2">
            ${cur.options
              .map((opt, idx) => {
                let cls = 'option-btn';
                if (qz.selected !== null) {
                  if (idx === cur.answerIdx) cls += ' correct';
                  else if (qz.selected === idx) cls += ' wrong';
                }
                return `<button class="${cls}" data-frac-opt="${idx}" ${qz.selected !== null ? 'disabled' : ''}>
                  <span class="option-letter">${LETTERS[idx]}</span><span>${escapeHtml(opt)}</span>
                </button>`;
              })
              .join('')}
          </div>
          ${
            qz.selected !== null
              ? `<div class="analysis-box" style="display:flex;justify-content:space-between;align-items:center;gap:12px;">
                  <span><strong>记忆提示：</strong>${escapeHtml(cur.tip)}</span>
                  <button class="btn btn-primary" id="next-frac-btn">${qz.index >= qz.questions.length - 1 ? '查看成绩' : '下一题'}</button>
                </div>`
              : ''
          }
        </div>
      `;
    }
  } else if (sp.tab === 'estimation') {
    if (!sp.estQuiz) {
      sp.estQuiz = { q: generateEstimationQuestion(), selected: null };
    }
    const eq = sp.estQuiz;
    bodyHtml = `
      <div class="card">
        <div class="card-header">
          <span class="badge badge-accent">${escapeHtml(eq.q.type)}</span>
          <button class="btn btn-outline btn-sm" id="new-est-btn">换一题</button>
        </div>
        <div class="question-stem">${escapeHtml(eq.q.stem)}</div>
        <div class="grid-2">
          ${eq.q.options
            .map((opt, idx) => {
              let cls = 'option-btn';
              if (eq.selected !== null) {
                if (idx === eq.q.answerIdx) cls += ' correct';
                else if (eq.selected === idx) cls += ' wrong';
              }
              return `<button class="${cls}" data-est-opt="${idx}" ${eq.selected !== null ? 'disabled' : ''}>
                <span class="option-letter">${LETTERS[idx]}</span><span>${escapeHtml(opt)}</span>
              </button>`;
            })
            .join('')}
        </div>
        ${
          eq.selected !== null
            ? `<div class="analysis-box">
                <strong>速算解析：</strong>${escapeHtml(eq.q.explanation)}
              </div>`
            : ''
        }
      </div>
    `;
  } else {
    const kw = sp.refSearch.trim().toLowerCase();
    const fractions = (sp.tab === 'reference' ? state.speedMath.fractions : []).filter(
      (f) =>
        !kw ||
        f.fraction.toLowerCase().includes(kw) ||
        String(f.percent).includes(kw) ||
        f.tip.toLowerCase().includes(kw)
    );
    const formulas = (state.speedMath.formulas || []).filter(
      (f) =>
        !kw ||
        f.category.toLowerCase().includes(kw) ||
        f.name.toLowerCase().includes(kw) ||
        f.formula.toLowerCase().includes(kw)
    );

    bodyHtml = `
      <div class="stack-lg">
        <div class="card">
          <input type="text" id="ref-search-input" placeholder="搜索公式名称、百分数（如 12.5）或分数（如 1/8）..." value="${escapeHtml(sp.refSearch)}" />
        </div>
        <div class="grid-2">
          <div class="card">
            <div class="card-header"><h3 class="card-title">百化分速查表</h3></div>
            <table class="ref-table">
              <thead><tr><th>分数</th><th>百分数</th><th>速算提示</th></tr></thead>
              <tbody>
                ${fractions
                  .map(
                    (f) => `<tr>
                      <td><code>${escapeHtml(f.fraction)}</code></td>
                      <td><strong>${f.percent}%</strong></td>
                      <td style="color:var(--ink-secondary);font-size:12.5px;">${escapeHtml(f.tip)}</td>
                    </tr>`
                  )
                  .join('')}
              </tbody>
            </table>
          </div>
          <div class="card">
            <div class="card-header"><h3 class="card-title">资料分析核心公式</h3></div>
            <div class="stack-md">
              ${formulas
                .map(
                  (fm) => `<div style="padding:12px;border:1px solid var(--border);border-radius:var(--radius-md);background:var(--bg-subtle);">
                    <div style="display:flex;justify-content:space-between;margin-bottom:4px;">
                      <strong>${escapeHtml(fm.name)}</strong>
                      <span class="badge">${escapeHtml(fm.category)}</span>
                    </div>
                    <div style="font-family:var(--font-mono);font-size:13px;color:var(--accent);margin-bottom:4px;">${escapeHtml(fm.formula)}</div>
                    <div style="font-size:12.5px;color:var(--ink-secondary);">技巧：${escapeHtml(fm.shortcut)}</div>
                  </div>`
                )
                .join('')}
            </div>
          </div>
        </div>
      </div>
    `;
  }

  container.innerHTML = tabsHtml + bodyHtml;

  container.querySelectorAll('[data-speed-tab]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.speed.tab = btn.dataset.speedTab;
      renderCurrentView();
    });
  });

  container.querySelectorAll('[data-frac-opt]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const idx = Number(btn.dataset.fracOpt);
      const qz = state.speed.fracQuiz;
      qz.selected = idx;
      if (idx === qz.questions[qz.index].answerIdx) qz.correct += 1;
      renderCurrentView();
    });
  });

  const nextFracBtn = document.getElementById('next-frac-btn');
  if (nextFracBtn) {
    nextFracBtn.addEventListener('click', () => {
      const qz = state.speed.fracQuiz;
      if (qz.index >= qz.questions.length - 1) {
        qz.finished = true;
        qz.elapsedMs = Date.now() - qz.startedAt;
      } else {
        qz.index += 1;
        qz.selected = null;
      }
      renderCurrentView();
    });
  }

  const restartFracBtn = document.getElementById('restart-frac-btn');
  if (restartFracBtn) {
    restartFracBtn.addEventListener('click', () => {
      startFractionQuiz();
      renderCurrentView();
    });
  }

  container.querySelectorAll('[data-est-opt]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.speed.estQuiz.selected = Number(btn.dataset.estOpt);
      renderCurrentView();
    });
  });

  const newEstBtn = document.getElementById('new-est-btn');
  if (newEstBtn) {
    newEstBtn.addEventListener('click', () => {
      state.speed.estQuiz = { q: generateEstimationQuestion(), selected: null };
      renderCurrentView();
    });
  }

  const refInput = document.getElementById('ref-search-input');
  if (refInput) {
    refInput.addEventListener('input', () => {
      state.speed.refSearch = refInput.value;
      renderCurrentView();
      const restored = document.getElementById('ref-search-input');
      if (restored) {
        restored.focus();
        restored.setSelectionRange(restored.value.length, restored.value.length);
      }
    });
  }
}

/* ==================== View 4: Mistake Book ==================== */
function renderMistakes(container) {
  const mv = state.mistakeView;

  if (mv.retryMode && mv.retryPool.length > 0) {
    const item = mv.retryPool[mv.retryIndex];
    const q = state.questions.find((x) => x.id === item.questionId);
    if (!q) {
      mv.retryMode = false;
      renderCurrentView();
      return;
    }
    container.innerHTML = `
      <div class="stack-lg">
        <div class="toolbar">
          <span class="badge badge-accent">错题重做模式 · 第 ${mv.retryIndex + 1} / ${mv.retryPool.length} 题</span>
          <button class="btn btn-outline btn-sm" id="exit-retry-btn">退出重做</button>
        </div>
        <div class="card">
          <div style="display:flex;gap:6px;">
            <span class="badge badge-accent">${escapeHtml(q.module)}</span>
            <span class="badge badge-vermilion">曾错 ${item.wrongCount} 次</span>
          </div>
          <div class="question-stem">${escapeHtml(q.stem)}</div>
          <div class="option-list">
            ${q.options
              .map((opt, idx) => {
                let cls = 'option-btn';
                if (mv.retrySelected !== null) {
                  if (idx === q.answer) cls += ' correct';
                  else if (mv.retrySelected === idx) cls += ' wrong';
                }
                return `<button class="${cls}" data-retry-opt="${idx}" ${mv.retrySelected !== null ? 'disabled' : ''}>
                  <span class="option-letter">${LETTERS[idx]}</span><span>${escapeHtml(opt)}</span>
                </button>`;
              })
              .join('')}
          </div>
          ${
            mv.retrySelected !== null
              ? `<div class="analysis-box">
                  <div style="margin-bottom:8px;"><strong>${
                    mv.retrySelected === q.answer ? '本次答对！' : `依然有误（正确答案：${LETTERS[q.answer]}）`
                  }</strong></div>
                  <div style="font-size:14px;color:var(--ink-secondary);margin-bottom:12px;">${escapeHtml(q.analysis)}</div>
                  <div style="display:flex;gap:8px;">
                    ${
                      mv.retrySelected === q.answer
                        ? `<button class="btn btn-sage btn-sm" id="retry-mark-mastered">标记为已掌握</button>`
                        : ''
                    }
                    <button class="btn btn-primary btn-sm" id="retry-next-btn">${
                      mv.retryIndex >= mv.retryPool.length - 1 ? '完成重做' : '下一道错题'
                    }</button>
                  </div>
                </div>`
              : ''
          }
        </div>
      </div>
    `;

    document.getElementById('exit-retry-btn').addEventListener('click', () => {
      mv.retryMode = false;
      renderCurrentView();
    });
    container.querySelectorAll('[data-retry-opt]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        mv.retrySelected = Number(btn.dataset.retryOpt);
        await api(`/api/mistakes/${encodeURIComponent(q.id)}`, {
          method: 'PATCH',
          body: JSON.stringify({ incrementReview: true }),
        }).then((res) => {
          state.mistakes = res.mistakes;
        });
        renderCurrentView();
      });
    });
    const markBtn = document.getElementById('retry-mark-mastered');
    if (markBtn) {
      markBtn.addEventListener('click', async () => {
        const res = await api(`/api/mistakes/${encodeURIComponent(q.id)}`, {
          method: 'PATCH',
          body: JSON.stringify({ mastered: true }),
        });
        state.mistakes = res.mistakes;
        updateTopbar();
        showToast('已标记为掌握');
        if (mv.retryIndex < mv.retryPool.length - 1) {
          mv.retryIndex += 1;
          mv.retrySelected = null;
        } else {
          mv.retryMode = false;
        }
        renderCurrentView();
      });
    }
    const nextBtn = document.getElementById('retry-next-btn');
    if (nextBtn) {
      nextBtn.addEventListener('click', () => {
        if (mv.retryIndex < mv.retryPool.length - 1) {
          mv.retryIndex += 1;
          mv.retrySelected = null;
        } else {
          mv.retryMode = false;
          showToast('本轮错题重做已完成');
        }
        renderCurrentView();
      });
    }
    return;
  }

  const enriched = state.mistakes
    .map((m) => ({
      ...m,
      question: state.questions.find((q) => q.id === m.questionId),
    }))
    .filter((m) => m.question);

  const filtered = enriched.filter((m) => {
    const modOk = mv.module === '全部' || m.question.module === mv.module;
    const statusOk =
      mv.status === '全部' ||
      (mv.status === '待攻克' && !m.mastered) ||
      (mv.status === '已掌握' && m.mastered);
    return modOk && statusOk;
  });

  const unmasteredPool = enriched.filter(
    (m) => !m.mastered && (mv.module === '全部' || m.question.module === mv.module)
  );

  container.innerHTML = `
    <div class="toolbar">
      <div class="filter-pills">
        ${['全部', ...MODULES]
          .map(
            (mod) =>
              `<button class="pill-btn ${mv.module === mod ? 'active' : ''}" data-mistake-mod="${mod}">${mod}</button>`
          )
          .join('')}
      </div>
      <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;">
        <div class="filter-pills">
          ${['待攻克', '已掌握', '全部']
            .map(
              (st) =>
                `<button class="pill-btn ${mv.status === st ? 'active' : ''}" data-mistake-status="${st}">${st}</button>`
            )
            .join('')}
        </div>
        <button class="btn btn-primary btn-sm" id="start-retry-btn" ${unmasteredPool.length === 0 ? 'disabled' : ''}>
          重做待攻克错题 (${unmasteredPool.length})
        </button>
      </div>
    </div>

    <div class="stack-md">
      ${
        filtered.length === 0
          ? `<div class="card empty-state">当前筛选条件下暂无错题。去「行测刷题」做题后，错题会自动收录到这里。</div>`
          : filtered
              .map((m) => {
                const q = m.question;
                const isExpanded = mv.expandedId === q.id;
                return `
                  <div class="card">
                    <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:12px;">
                      <div style="flex:1;cursor:pointer;" data-expand-mistake="${escapeHtml(q.id)}">
                        <div style="display:flex;gap:6px;align-items:center;flex-wrap:wrap;margin-bottom:6px;">
                          <span class="badge badge-accent">${escapeHtml(q.module)}</span>
                          <span class="badge">${escapeHtml(q.subType)}</span>
                          ${q.source ? `<span class="badge badge-source">${escapeHtml(q.source)}</span>` : ''}
                          <span class="badge ${m.mastered ? 'badge-sage' : 'badge-vermilion'}">${
                  m.mastered ? '已掌握' : `错 ${m.wrongCount} 次`
                }</span>
                          <span class="badge badge-amber">${escapeHtml(m.reason || '知识点盲区')}</span>
                        </div>
                        <div style="font-weight:600;">${escapeHtml(q.stem)}</div>
                      </div>
                      <div style="display:flex;gap:6px;flex-shrink:0;">
                        <button class="btn btn-sm ${m.mastered ? 'btn-outline' : 'btn-sage'}" data-toggle-mastered="${escapeHtml(q.id)}">
                          ${m.mastered ? '重新复习' : '标记掌握'}
                        </button>
                        <button class="btn btn-sm btn-ghost" data-expand-mistake="${escapeHtml(q.id)}">
                          ${isExpanded ? '收起' : '详情'}
                        </button>
                      </div>
                    </div>

                    ${
                      isExpanded
                        ? `<div style="margin-top:14px;padding-top:14px;border-top:1px solid var(--border);">
                            <div style="font-size:13.5px;color:var(--ink-secondary);margin-bottom:10px;">
                              ${q.options
                                .map(
                                  (opt, idx) =>
                                    `<div style="${
                                      idx === q.answer ? 'color:var(--sage);font-weight:600;' : ''
                                    }">${LETTERS[idx]}. ${escapeHtml(opt)}</div>`
                                )
                                .join('')}
                            </div>
                            <div class="analysis-box" style="margin-bottom:14px;">
                              <strong>解析：</strong>${escapeHtml(q.analysis)}
                            </div>
                            <div class="grid-2">
                              <label class="field">
                                <span>错误归因</span>
                                <select data-mistake-reason="${escapeHtml(q.id)}">
                                  ${['审题失误', '知识点盲区', '计算粗心', '耗时过长']
                                    .map(
                                      (r) =>
                                        `<option value="${r}" ${m.reason === r ? 'selected' : ''}>${r}</option>`
                                    )
                                    .join('')}
                                </select>
                              </label>
                              <div class="field">
                                <span>复盘操作</span>
                                <div style="display:flex;gap:8px;">
                                  <button class="btn btn-danger btn-sm" data-delete-mistake="${escapeHtml(q.id)}">移出错题本</button>
                                </div>
                              </div>
                            </div>
                            <label class="field" style="margin-top:10px;">
                              <span>个人复盘笔记</span>
                              <textarea rows="2" data-mistake-note="${escapeHtml(q.id)}" placeholder="记录避坑要点...">${escapeHtml(m.note || '')}</textarea>
                            </label>
                            <div style="margin-top:8px;text-align:right;">
                              <button class="btn btn-primary btn-sm" data-save-mistake-note="${escapeHtml(q.id)}">保存归因与笔记</button>
                            </div>
                          </div>`
                        : ''
                    }
                  </div>`;
              })
              .join('')
      }
    </div>
  `;

  container.querySelectorAll('[data-mistake-mod]').forEach((btn) => {
    btn.addEventListener('click', () => {
      mv.module = btn.dataset.mistakeMod;
      renderCurrentView();
    });
  });

  container.querySelectorAll('[data-mistake-status]').forEach((btn) => {
    btn.addEventListener('click', () => {
      mv.status = btn.dataset.mistakeStatus;
      renderCurrentView();
    });
  });

  const retryBtn = document.getElementById('start-retry-btn');
  if (retryBtn) {
    retryBtn.addEventListener('click', () => {
      mv.retryMode = true;
      mv.retryPool = unmasteredPool;
      mv.retryIndex = 0;
      mv.retrySelected = null;
      renderCurrentView();
    });
  }

  container.querySelectorAll('[data-expand-mistake]').forEach((el) => {
    el.addEventListener('click', () => {
      const id = el.dataset.expandMistake;
      mv.expandedId = mv.expandedId === id ? null : id;
      renderCurrentView();
    });
  });

  container.querySelectorAll('[data-toggle-mastered]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const id = btn.dataset.toggleMastered;
      const target = state.mistakes.find((m) => m.questionId === id);
      const res = await api(`/api/mistakes/${encodeURIComponent(id)}`, {
        method: 'PATCH',
        body: JSON.stringify({ mastered: !target?.mastered }),
      });
      state.mistakes = res.mistakes;
      updateTopbar();
      renderCurrentView();
    });
  });

  container.querySelectorAll('[data-save-mistake-note]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const id = btn.dataset.saveMistakeNote;
      const reason = container.querySelector(`[data-mistake-reason="${id}"]`).value;
      const note = container.querySelector(`[data-mistake-note="${id}"]`).value;
      const res = await api(`/api/mistakes/${encodeURIComponent(id)}`, {
        method: 'PATCH',
        body: JSON.stringify({ reason, note }),
      });
      state.mistakes = res.mistakes;
      showToast('错题归因与笔记已保存');
      renderCurrentView();
    });
  });

  container.querySelectorAll('[data-delete-mistake]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const id = btn.dataset.deleteMistake;
      const res = await api(`/api/mistakes/${encodeURIComponent(id)}`, {
        method: 'DELETE',
      });
      state.mistakes = res.mistakes;
      updateTopbar();
      showToast('已移出错题本');
      renderCurrentView();
    });
  });
}

/* ==================== View 5: Shenlun Studio ==================== */
function countNonWhitespace(text) {
  return (text || '').replace(/\s+/g, '').length;
}

function renderEssays(container) {
  const ev = state.essayView;
  const drafts = state.essays.drafts || [];
  if (!ev.selectedDraftId && drafts.length > 0) {
    ev.selectedDraftId = drafts[0].id;
  }

  const tabsHtml = `
    <div class="tab-bar">
      <button class="tab-btn ${ev.tab === 'drafts' ? 'active' : ''}" data-essay-tab="drafts">写作练笔</button>
      <button class="tab-btn ${ev.tab === 'pastPapers' ? 'active' : ''}" data-essay-tab="pastPapers">云南申论真题</button>
      <button class="tab-btn ${ev.tab === 'terms' ? 'active' : ''}" data-essay-tab="terms">规范词转换</button>
      <button class="tab-btn ${ev.tab === 'materials' ? 'active' : ''}" data-essay-tab="materials">公文模板与素材</button>
    </div>
  `;

  let bodyHtml = '';
  if (ev.tab === 'drafts') {
    const current = drafts.find((d) => d.id === ev.selectedDraftId) || null;
    const words = current ? countNonWhitespace(current.content) : 0;
    const target = current ? Number(current.targetWords) || 350 : 350;
    const pct = Math.min(100, Math.round((words / target) * 100));

    bodyHtml = `
      <div class="split-pane">
        <div class="card stack-md">
          <button class="btn btn-primary" id="new-draft-btn" style="width:100%;">+ 新建练笔草稿</button>
          <div class="stack-md">
            ${
              drafts.length === 0
                ? '<div class="empty-state" style="padding:16px;">暂无草稿</div>'
                : drafts
                    .map(
                      (d) => `
                  <button class="list-item-btn ${d.id === ev.selectedDraftId ? 'active' : ''}" data-select-draft="${escapeHtml(d.id)}">
                    <span class="list-item-title">${escapeHtml(d.title)}</span>
                    <span class="list-item-meta">${escapeHtml(d.questionType)} · ${countNonWhitespace(d.content)}/${d.targetWords} 字</span>
                  </button>`
                    )
                    .join('')
            }
          </div>
        </div>

        <div class="card">
          ${
            current
              ? `<div class="form-stack">
                  <div class="grid-3">
                    <label class="field" style="grid-column: span 2;">
                      <span>练笔标题</span>
                      <input type="text" id="draft-title" value="${escapeHtml(current.title)}" />
                    </label>
                    <label class="field">
                      <span>题型</span>
                      <select id="draft-type">
                        ${['归纳概括', '综合分析', '提出对策', '贯彻执行', '申发论述']
                          .map(
                            (t) =>
                              `<option value="${t}" ${current.questionType === t ? 'selected' : ''}>${t}</option>`
                          )
                          .join('')}
                      </select>
                    </label>
                  </div>
                  <div style="display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap;">
                    <label style="display:flex;align-items:center;gap:8px;font-size:13px;color:var(--ink-secondary);">
                      <span>字数上限：</span>
                      <select id="draft-target" style="width:110px;padding:4px 8px;">
                        ${[200, 350, 500, 1000]
                          .map(
                            (n) =>
                              `<option value="${n}" ${Number(current.targetWords) === n ? 'selected' : ''}>${n} 字</option>`
                          )
                          .join('')}
                      </select>
                    </label>
                    <span style="font-size:13px;font-family:var(--font-mono);" id="draft-word-counter">
                      已写 ${words} / ${target} 字 (${pct}%)
                    </span>
                  </div>
                  <div class="progress-track">
                    <div class="progress-fill ${words > target ? 'vermilion' : 'sage'}" id="draft-word-bar" style="width:${pct}%"></div>
                  </div>
                  <textarea id="draft-content" rows="13" placeholder="在此输入申论作答内容...">${escapeHtml(current.content)}</textarea>
                  <div style="display:flex;justify-content:space-between;">
                    <button class="btn btn-danger btn-sm" id="delete-draft-btn">删除草稿</button>
                    <button class="btn btn-primary" id="save-draft-btn">保存草稿</button>
                  </div>
                </div>`
              : '<div class="empty-state">请选择或新建一篇申论练笔</div>'
          }
        </div>
      </div>
    `;
  } else if (ev.tab === 'pastPapers') {
    const papers = state.essays.pastPapers || [];
    if (!ev.selectedPaperId && papers.length > 0) {
      ev.selectedPaperId = papers[0].id;
    }
    const curPaper = papers.find((p) => p.id === ev.selectedPaperId) || null;
    bodyHtml = `
      <div class="split-pane">
        <div class="card stack-md">
          <strong>云南省考历年申论真题</strong>
          <div class="stack-md">
            ${
              papers.length === 0
                ? '<div class="empty-state" style="padding:16px;">暂无申论真题</div>'
                : papers
                    .map(
                      (p) => `
                  <button class="list-item-btn ${p.id === ev.selectedPaperId ? 'active' : ''}" data-select-paper="${escapeHtml(p.id)}">
                    <span class="list-item-title">${escapeHtml(p.title)}</span>
                    <span class="list-item-meta">${escapeHtml(p.paperType)} · 共 ${p.questions.length} 题</span>
                  </button>`
                    )
                    .join('')
            }
          </div>
        </div>
        <div class="card stack-md">
          ${
            curPaper
              ? `<div class="card-header">
                  <h3 class="card-title">${escapeHtml(curPaper.title)}</h3>
                  <span class="badge badge-accent">${escapeHtml(curPaper.paperType)}</span>
                </div>
                <div class="stack-md">
                  ${curPaper.questions
                    .map((pq) => {
                      const key = `${curPaper.id}-${pq.num}`;
                      const showAns = Boolean(ev.revealedAnswers?.[key]);
                      return `
                        <div style="border:1px solid var(--border);border-radius:var(--radius-md);padding:16px;background:var(--bg-subtle);">
                          <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:8px;">
                            <div style="display:flex;gap:6px;align-items:center;">
                              <span class="badge badge-accent">${escapeHtml(pq.label)}</span>
                              <span class="badge">${escapeHtml(pq.questionType)}</span>
                              <span class="badge">${pq.targetWords} 字</span>
                            </div>
                            <div style="display:flex;gap:6px;">
                              <button class="btn btn-primary btn-sm" data-practice-paper-q="${escapeHtml(key)}">去练笔写作</button>
                              <button class="btn btn-outline btn-sm" data-toggle-paper-ans="${escapeHtml(key)}">${showAns ? '隐藏答案' : '查看参考答案'}</button>
                            </div>
                          </div>
                          <div style="font-size:14.5px;line-height:1.7;white-space:pre-wrap;">${escapeHtml(pq.prompt)}</div>
                          ${
                            showAns
                              ? `<div class="analysis-box" style="margin-top:12px;">
                                  <strong>参考答案与踩分要点：</strong>
                                  <div style="margin-top:6px;white-space:pre-wrap;font-size:13.5px;line-height:1.7;">${escapeHtml(pq.referenceAnswer)}</div>
                                </div>`
                              : ''
                          }
                        </div>`;
                    })
                    .join('')}
                </div>`
              : '<div class="empty-state">请选择左侧试卷</div>'
          }
        </div>
      </div>
    `;
  } else if (ev.tab === 'terms') {
    const kw = ev.termSearch.trim().toLowerCase();
    const terms = (state.essays.normativeTerms || []).filter(
      (t) =>
        !kw ||
        t.colloquial.toLowerCase().includes(kw) ||
        t.formal.toLowerCase().includes(kw) ||
        t.category.toLowerCase().includes(kw)
    );
    bodyHtml = `
      <div class="stack-lg">
        <div class="card">
          <input type="text" id="term-search-input" placeholder="搜索口语表达、规范词或类别（如：问题表述、对策措施）..." value="${escapeHtml(ev.termSearch)}" />
        </div>
        <div class="card">
          <table class="ref-table">
            <thead><tr><th>类别</th><th>口语化表达</th><th>申论规范表达</th><th>应用例句</th></tr></thead>
            <tbody>
              ${terms
                .map(
                  (t) => `<tr>
                    <td><span class="badge">${escapeHtml(t.category)}</span></td>
                    <td style="color:var(--ink-secondary);">${escapeHtml(t.colloquial)}</td>
                    <td><strong style="color:var(--accent);">${escapeHtml(t.formal)}</strong></td>
                    <td style="font-size:12.5px;color:var(--ink-secondary);">${escapeHtml(t.example)}</td>
                  </tr>`
                )
                .join('')}
            </tbody>
          </table>
        </div>
      </div>
    `;
  } else {
    const themes = ['全部', ...new Set((state.essays.materials || []).map((m) => m.theme))];
    const materials = (state.essays.materials || []).filter(
      (m) => ev.materialTheme === '全部' || m.theme === ev.materialTheme
    );

    bodyHtml = `
      <div class="stack-lg">
        <div class="card">
          <div class="card-header"><h3 class="card-title">高频公文写作模板</h3></div>
          <div class="grid-2">
            ${(state.essays.templates || [])
              .map((tpl) => {
                const open = ev.expandedTplId === tpl.id;
                return `
                  <div style="border:1px solid var(--border);border-radius:var(--radius-md);padding:14px;background:var(--bg-subtle);">
                    <div style="display:flex;justify-content:space-between;align-items:center;">
                      <strong>${escapeHtml(tpl.type)}</strong>
                      <button class="btn btn-sm btn-outline" data-toggle-tpl="${escapeHtml(tpl.id)}">${open ? '收起' : '展开结构'}</button>
                    </div>
                    ${
                      open
                        ? `<pre style="white-space:pre-wrap;font-family:inherit;font-size:13px;margin:10px 0;color:var(--ink-primary);">${escapeHtml(tpl.structure)}</pre>
                           <div style="font-size:12.5px;color:var(--accent);">要点：${escapeHtml(tpl.tips)}</div>`
                        : ''
                    }
                  </div>`;
              })
              .join('')}
          </div>
        </div>

        <div class="card">
          <div class="card-header">
            <h3 class="card-title">主题金句与素材库</h3>
            <div class="filter-pills">
              ${themes
                .map(
                  (th) =>
                    `<button class="pill-btn ${ev.materialTheme === th ? 'active' : ''}" data-mat-theme="${escapeHtml(th)}">${escapeHtml(th)}</button>`
                )
                .join('')}
            </div>
          </div>
          <div class="grid-2" style="margin-bottom:18px;">
            ${materials
              .map(
                (m) => `
                <div style="border:1px solid var(--border);border-radius:var(--radius-md);padding:14px;">
                  <div style="display:flex;justify-content:space-between;margin-bottom:6px;">
                    <strong>${escapeHtml(m.title)}</strong>
                    <span class="badge badge-accent">${escapeHtml(m.theme)}</span>
                  </div>
                  <blockquote style="margin:6px 0;padding-left:10px;border-left:3px solid var(--accent);font-size:13.5px;">${escapeHtml(m.quote)}</blockquote>
                  <div style="font-size:12px;color:var(--ink-muted);">适用场景：${escapeHtml(m.usage)}</div>
                </div>`
              )
              .join('')}
          </div>

          <form id="add-material-form" class="form-stack" style="padding-top:14px;border-top:1px solid var(--border);">
            <strong>添加个人积累素材</strong>
            <div class="grid-3">
              <input type="text" id="mat-theme" placeholder="主题（如：乡村振兴）" required />
              <input type="text" id="mat-title" placeholder="素材标题" required />
              <input type="text" id="mat-usage" placeholder="适用场景" />
            </div>
            <div style="display:flex;gap:8px;">
              <input type="text" id="mat-quote" placeholder="输入金句或规范段落..." required />
              <button type="submit" class="btn btn-primary" style="flex-shrink:0;">添加到素材库</button>
            </div>
          </form>
        </div>
      </div>
    `;
  }

  container.innerHTML = tabsHtml + bodyHtml;

  container.querySelectorAll('[data-essay-tab]').forEach((btn) => {
    btn.addEventListener('click', () => {
      ev.tab = btn.dataset.essayTab;
      renderCurrentView();
    });
  });

  const newDraftBtn = document.getElementById('new-draft-btn');
  if (newDraftBtn) {
    newDraftBtn.addEventListener('click', async () => {
      const res = await api('/api/essays/drafts', {
        method: 'POST',
        body: JSON.stringify({
          title: '新申论练笔',
          questionType: '归纳概括',
          targetWords: 350,
          content: '',
        }),
      });
      state.essays.drafts = res.drafts;
      ev.selectedDraftId = res.draft.id;
      renderCurrentView();
    });
  }

  container.querySelectorAll('[data-select-draft]').forEach((btn) => {
    btn.addEventListener('click', () => {
      ev.selectedDraftId = btn.dataset.selectDraft;
      renderCurrentView();
    });
  });

  const contentEl = document.getElementById('draft-content');
  const targetEl = document.getElementById('draft-target');
  if (contentEl && targetEl) {
    const refreshCounter = () => {
      const words = countNonWhitespace(contentEl.value);
      const target = Number(targetEl.value) || 350;
      const pct = Math.min(100, Math.round((words / target) * 100));
      document.getElementById('draft-word-counter').textContent = `已写 ${words} / ${target} 字 (${pct}%)`;
      const bar = document.getElementById('draft-word-bar');
      bar.style.width = `${pct}%`;
      bar.className = `progress-fill ${words > target ? 'vermilion' : 'sage'}`;
    };
    contentEl.addEventListener('input', refreshCounter);
    targetEl.addEventListener('change', refreshCounter);
  }

  const saveDraftBtn = document.getElementById('save-draft-btn');
  if (saveDraftBtn) {
    saveDraftBtn.addEventListener('click', async () => {
      const res = await api(`/api/essays/drafts/${encodeURIComponent(ev.selectedDraftId)}`, {
        method: 'PUT',
        body: JSON.stringify({
          title: document.getElementById('draft-title').value,
          questionType: document.getElementById('draft-type').value,
          targetWords: Number(document.getElementById('draft-target').value),
          content: document.getElementById('draft-content').value,
        }),
      });
      state.essays.drafts = res.drafts;
      showToast('草稿已保存');
      renderCurrentView();
    });
  }

  const delDraftBtn = document.getElementById('delete-draft-btn');
  if (delDraftBtn) {
    delDraftBtn.addEventListener('click', async () => {
      const res = await api(`/api/essays/drafts/${encodeURIComponent(ev.selectedDraftId)}`, {
        method: 'DELETE',
      });
      state.essays.drafts = res.drafts;
      ev.selectedDraftId = res.drafts[0]?.id || null;
      showToast('草稿已删除');
      renderCurrentView();
    });
  }

  const termSearch = document.getElementById('term-search-input');
  if (termSearch) {
    termSearch.addEventListener('input', () => {
      ev.termSearch = termSearch.value;
      renderCurrentView();
      const restored = document.getElementById('term-search-input');
      if (restored) {
        restored.focus();
        restored.setSelectionRange(restored.value.length, restored.value.length);
      }
    });
  }

  container.querySelectorAll('[data-toggle-tpl]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const id = btn.dataset.toggleTpl;
      ev.expandedTplId = ev.expandedTplId === id ? null : id;
      renderCurrentView();
    });
  });

  container.querySelectorAll('[data-select-paper]').forEach((btn) => {
    btn.addEventListener('click', () => {
      ev.selectedPaperId = btn.dataset.selectPaper;
      renderCurrentView();
    });
  });

  container.querySelectorAll('[data-toggle-paper-ans]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const key = btn.dataset.togglePaperAns;
      ev.revealedAnswers = ev.revealedAnswers || {};
      ev.revealedAnswers[key] = !ev.revealedAnswers[key];
      renderCurrentView();
    });
  });

  container.querySelectorAll('[data-practice-paper-q]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const key = btn.dataset.practicePaperQ;
      const curPaper = (state.essays.pastPapers || []).find((p) => p.id === ev.selectedPaperId);
      const pq = curPaper?.questions.find((q) => `${curPaper.id}-${q.num}` === key);
      if (!curPaper || !pq) return;
      const res = await api('/api/essays/drafts', {
        method: 'POST',
        body: JSON.stringify({
          title: `${curPaper.title} · ${pq.label}`,
          questionType: pq.questionType,
          targetWords: pq.targetWords || 350,
          content: '',
        }),
      });
      state.essays.drafts = res.drafts;
      ev.selectedDraftId = res.draft.id;
      ev.tab = 'drafts';
      showToast('已创建对应真题练笔草稿');
      renderCurrentView();
    });
  });

  container.querySelectorAll('[data-mat-theme]').forEach((btn) => {
    btn.addEventListener('click', () => {
      ev.materialTheme = btn.dataset.matTheme;
      renderCurrentView();
    });
  });

  const matForm = document.getElementById('add-material-form');
  if (matForm) {
    matForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      const res = await api('/api/essays/materials', {
        method: 'POST',
        body: JSON.stringify({
          theme: document.getElementById('mat-theme').value,
          title: document.getElementById('mat-title').value,
          usage: document.getElementById('mat-usage').value,
          quote: document.getElementById('mat-quote').value,
        }),
      });
      state.essays.materials = res.materials;
      showToast('素材已添加到本地库');
      renderCurrentView();
    });
  }
}

/* ==================== View 6: Notes ==================== */
function renderSafeMarkdown(md) {
  const escaped = escapeHtml(md || '');
  const lines = escaped.split('\n');
  const out = [];
  let inList = false;
  let inTable = false;

  const formatInline = (text) =>
    text
      .replace(/`([^`]+)`/g, '<code>$1</code>')
      .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    const trimmed = line.trim();

    if (trimmed.startsWith('|') && trimmed.endsWith('|')) {
      if (inList) {
        out.push('</ul>');
        inList = false;
      }
      const cells = trimmed
        .slice(1, -1)
        .split('|')
        .map((c) => c.trim());
      if (cells.every((c) => /^:?-+:?$/.test(c))) {
        continue;
      }
      if (!inTable) {
        out.push('<table><thead><tr>');
        cells.forEach((c) => out.push(`<th>${formatInline(c)}</th>`));
        out.push('</tr></thead><tbody>');
        inTable = true;
      } else {
        out.push('<tr>');
        cells.forEach((c) => out.push(`<td>${formatInline(c)}</td>`));
        out.push('</tr>');
      }
      continue;
    } else if (inTable) {
      out.push('</tbody></table>');
      inTable = false;
    }

    if (/^---+$/.test(trimmed)) {
      if (inList) {
        out.push('</ul>');
        inList = false;
      }
      out.push('<hr />');
      continue;
    }

    if (/^[-*]\s+/.test(trimmed) || /^\d+\.\s+/.test(trimmed)) {
      if (!inList) {
        out.push('<ul>');
        inList = true;
      }
      const itemText = trimmed.replace(/^([-*]|\d+\.)\s+/, '');
      out.push(`<li>${formatInline(itemText)}</li>`);
      continue;
    } else if (inList) {
      out.push('</ul>');
      inList = false;
    }

    if (trimmed.startsWith('### ')) {
      out.push(`<h3>${formatInline(trimmed.slice(4))}</h3>`);
    } else if (trimmed.startsWith('## ')) {
      out.push(`<h2>${formatInline(trimmed.slice(3))}</h2>`);
    } else if (trimmed.startsWith('# ')) {
      out.push(`<h1>${formatInline(trimmed.slice(2))}</h1>`);
    } else if (trimmed.startsWith('&gt; ')) {
      out.push(`<blockquote>${formatInline(trimmed.slice(5))}</blockquote>`);
    } else if (trimmed === '') {
      out.push('');
    } else {
      out.push(`<p>${formatInline(trimmed)}</p>`);
    }
  }
  if (inList) out.push('</ul>');
  if (inTable) out.push('</tbody></table>');
  return out.join('\n');
}

async function loadNoteContent(filename) {
  const res = await api(`/api/notes/${encodeURIComponent(filename)}`);
  state.notesView.selectedFilename = res.filename;
  state.notesView.content = res.content;
  state.notesView.editing = false;
  renderCurrentView();
}

function renderNotes(container) {
  const nv = state.notesView;
  if (!nv.selectedFilename && state.notesList.length > 0) {
    loadNoteContent(state.notesList[0].filename);
    return;
  }

  container.innerHTML = `
    <div class="split-pane">
      <div class="card stack-md">
        <button class="btn btn-primary" id="open-note-modal-btn" style="width:100%;">+ 新建笔记</button>
        <div class="stack-md">
          ${state.notesList
            .map(
              (n) => `
              <button class="list-item-btn ${n.filename === nv.selectedFilename ? 'active' : ''}" data-open-note="${escapeHtml(n.filename)}">
                <span class="list-item-title">${escapeHtml(n.title)}</span>
                <span class="list-item-meta">${escapeHtml(n.filename)}</span>
              </button>`
            )
            .join('')}
        </div>
      </div>

      <div class="card">
        ${
          nv.selectedFilename
            ? `<div class="card-header">
                <span class="badge badge-accent">${escapeHtml(nv.selectedFilename)}</span>
                <div style="display:flex;gap:8px;">
                  <button class="btn btn-outline btn-sm" id="toggle-note-edit-btn">${
                    nv.editing ? '预览阅读' : '编辑 Markdown'
                  }</button>
                  ${
                    nv.editing
                      ? '<button class="btn btn-primary btn-sm" id="save-note-btn">保存笔记</button>'
                      : ''
                  }
                </div>
              </div>
              ${
                nv.editing
                  ? `<textarea id="note-editor-area" rows="20" style="font-family:var(--font-mono);font-size:13.5px;">${escapeHtml(nv.content)}</textarea>`
                  : `<div class="markdown-body">${renderSafeMarkdown(nv.content)}</div>`
              }`
            : '<div class="empty-state">请选择左侧笔记开始阅读或编辑</div>'
        }
      </div>
    </div>
  `;

  document.getElementById('open-note-modal-btn').addEventListener('click', () => {
    document.getElementById('note-modal').classList.remove('hidden');
  });

  container.querySelectorAll('[data-open-note]').forEach((btn) => {
    btn.addEventListener('click', () => loadNoteContent(btn.dataset.openNote));
  });

  const toggleBtn = document.getElementById('toggle-note-edit-btn');
  if (toggleBtn) {
    toggleBtn.addEventListener('click', () => {
      if (nv.editing) {
        nv.content = document.getElementById('note-editor-area').value;
      }
      nv.editing = !nv.editing;
      renderCurrentView();
    });
  }

  const saveBtn = document.getElementById('save-note-btn');
  if (saveBtn) {
    saveBtn.addEventListener('click', async () => {
      const content = document.getElementById('note-editor-area').value;
      const res = await api(`/api/notes/${encodeURIComponent(nv.selectedFilename)}`, {
        method: 'PUT',
        body: JSON.stringify({ content }),
      });
      nv.content = res.content;
      state.notesList = res.notesList;
      nv.editing = false;
      showToast('笔记已保存到 notes/ 目录');
      renderCurrentView();
    });
  }
}

function renderCurrentView() {
  const container = document.getElementById('view-container');
  try {
    switch (state.activeView) {
      case 'dashboard':
        renderDashboard(container);
        break;
      case 'casual':
        renderCasual(container);
        break;
      case 'courses':
        renderCourses(container);
        break;
      case 'practice':
        renderPractice(container);
        break;
      case 'speedmath':
        renderSpeedMath(container);
        break;
      case 'mistakes':
        renderMistakes(container);
        break;
      case 'essays':
        renderEssays(container);
        break;
      case 'notes':
        renderNotes(container);
        break;
    }
  } catch (err) {
    container.innerHTML = `<div class="card empty-state">页面渲染异常：${escapeHtml(err.message)}</div>`;
  }
}

/* ==================== Global Modals & Shortcuts ==================== */
function initModals() {
  document.querySelectorAll('[data-close-modal]').forEach((btn) => {
    btn.addEventListener('click', () => {
      document.getElementById(btn.dataset.closeModal).classList.add('hidden');
    });
  });

  document.getElementById('exam-config-btn').addEventListener('click', () => {
    document.getElementById('input-exam-name').value = state.progress.examName || '';
    document.getElementById('input-exam-date').value = state.progress.examDate || '';
    document.getElementById('input-daily-target').value =
      state.progress.dailyTargetQuestions || 30;
    document.getElementById('exam-modal').classList.remove('hidden');
  });

  document.getElementById('exam-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const res = await api('/api/progress', {
      method: 'PUT',
      body: JSON.stringify({
        examName: document.getElementById('input-exam-name').value.trim(),
        examDate: document.getElementById('input-exam-date').value,
        dailyTargetQuestions: Number(document.getElementById('input-daily-target').value),
      }),
    });
    state.progress = res.progress;
    updateTopbar();
    document.getElementById('exam-modal').classList.add('hidden');
    showToast('目标考试设置已更新');
    if (state.activeView === 'dashboard') renderCurrentView();
  });

  document.querySelectorAll('[data-import-tab]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const tab = btn.dataset.importTab;
      document.querySelectorAll('[data-import-tab]').forEach((b) =>
        b.classList.toggle('active', b.dataset.importTab === tab)
      );
      document
        .getElementById('single-question-form')
        .classList.toggle('hidden', tab !== 'single');
      document
        .getElementById('json-question-form')
        .classList.toggle('hidden', tab !== 'json');
    });
  });

  document
    .getElementById('single-question-form')
    .addEventListener('submit', async (e) => {
      e.preventDefault();
      try {
        const res = await api('/api/questions', {
          method: 'POST',
          body: JSON.stringify({
            module: document.getElementById('q-module').value,
            subType: document.getElementById('q-subtype').value,
            difficulty: document.getElementById('q-difficulty').value,
            stem: document.getElementById('q-stem').value,
            options: [
              document.getElementById('q-opt-0').value,
              document.getElementById('q-opt-1').value,
              document.getElementById('q-opt-2').value,
              document.getElementById('q-opt-3').value,
            ],
            answer: Number(document.getElementById('q-answer').value),
            keyPoint: document.getElementById('q-keypoint').value,
            analysis: document.getElementById('q-analysis').value,
          }),
        });
        state.questions.push(...res.added);
        resetPracticeSession(state.practice.module, state.practice.mode);
        e.target.reset();
        document.getElementById('question-modal').classList.add('hidden');
        showToast(`成功添加 1 道题目（题库共 ${res.total} 题）`);
        renderCurrentView();
      } catch (err) {
        showToast(err.message);
      }
    });

  document
    .getElementById('json-question-form')
    .addEventListener('submit', async (e) => {
      e.preventDefault();
      try {
        const parsed = JSON.parse(document.getElementById('q-json-input').value);
        const res = await api('/api/questions', {
          method: 'POST',
          body: JSON.stringify({ questions: Array.isArray(parsed) ? parsed : [parsed] }),
        });
        state.questions.push(...res.added);
        resetPracticeSession(state.practice.module, state.practice.mode);
        e.target.reset();
        document.getElementById('question-modal').classList.add('hidden');
        showToast(`成功批量导入 ${res.added.length} 道题目`);
        renderCurrentView();
      } catch (err) {
        showToast(err.message);
      }
    });

  document.getElementById('new-note-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    let filename = document.getElementById('input-note-filename').value.trim();
    const title = document.getElementById('input-note-title').value.trim();
    if (!filename.endsWith('.md')) filename += '.md';
    try {
      const content = `# ${title}\n\n在此记录备考笔记...\n`;
      const res = await api(`/api/notes/${encodeURIComponent(filename)}`, {
        method: 'PUT',
        body: JSON.stringify({ content }),
      });
      state.notesList = res.notesList;
      state.notesView.selectedFilename = res.filename;
      state.notesView.content = res.content;
      state.notesView.editing = true;
      e.target.reset();
      document.getElementById('note-modal').classList.add('hidden');
      showToast('新笔记已创建');
      renderCurrentView();
    } catch (err) {
      showToast(err.message);
    }
  });
}

function initKeyboardShortcuts() {
  document.addEventListener('keydown', (e) => {
    if (['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement?.tagName)) {
      return;
    }
    const key = e.key.toUpperCase();
    const map = { '1': 0, '2': 1, '3': 2, '4': 3, A: 0, B: 1, C: 2, D: 3 };

    if (state.activeView === 'casual') {
      const cv = state.casualView;
      const q = state.questions.find((item) => item.id === cv.currentId);
      if (!q) return;
      if (map[key] !== undefined && cv.selected === null) {
        submitCasualAnswer(q, map[key], false);
      } else if (e.key === 'Enter' || e.key === 'ArrowRight') {
        pickNextCasualQuestion();
        renderCurrentView();
      }
      return;
    }

    if (state.activeView !== 'practice' || state.practice.finishedSummary) return;
    const pr = state.practice;
    if (pr.pool.length === 0) return;

    if (map[key] !== undefined) {
      const q = pr.pool[pr.index];
      if (pr.mode === '逐题练习' && pr.revealed[q.id]) return;
      pr.answers[q.id] = map[key];
      if (pr.mode === '逐题练习') pr.revealed[q.id] = true;
      renderCurrentView();
    } else if (e.key === 'Enter' || e.key === 'ArrowRight') {
      if (pr.index < pr.pool.length - 1) {
        pr.index += 1;
        renderCurrentView();
      }
    }
  });
}

function initSyncModal() {
  const modal = document.getElementById('sync-modal');
  const tokenInput = document.getElementById('input-gist-token');
  const gistIdInput = document.getElementById('input-gist-id');
  const autoSyncInput = document.getElementById('input-auto-sync');

  document.getElementById('sync-status-btn').addEventListener('click', () => {
    const cfg = loadGistConfig();
    tokenInput.value = cfg.token || '';
    gistIdInput.value = cfg.gistId || '';
    autoSyncInput.checked = cfg.autoSync !== false;
    updateSyncStatusUI();
    modal.classList.remove('hidden');
  });

  document.getElementById('sync-config-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const token = tokenInput.value.trim();
    const manualGistId = gistIdInput.value.trim();
    const autoSync = autoSyncInput.checked;
    if (!token) {
      showToast('请输入 GitHub Token');
      return;
    }

    updateSyncStatusUI('syncing', '连接中...');
    try {
      let gistId = manualGistId;
      let remotePayload = null;
      let created = false;
      if (!gistId) {
        const res = await findOrCreateSyncGist({
          token,
          initialPayload: buildCurrentSyncPayload(),
        });
        gistId = res.gistId;
        remotePayload = res.remotePayload;
        created = res.created;
      } else {
        remotePayload = await pullFromGist({ token, gistId });
      }

      const nowIso = new Date().toISOString();
      saveGistConfig({ token, gistId, autoSync, lastSyncAt: nowIso });
      gistIdInput.value = gistId;

      if (!created && remotePayload && remotePayload.updatedAt) {
        if (!state.localUpdatedAt || remotePayload.updatedAt > state.localUpdatedAt) {
          const merged = mergeSyncState(state.baseData, remotePayload);
          applyMergedState(merged, remotePayload.updatedAt);
          resetPracticeSession(state.practice.module, state.practice.mode);
          updateTopbar();
          renderCurrentView();
        }
      }
      updateSyncStatusUI('synced');
      showToast(created ? '已创建私有 Gist 云空间并完成同步' : '已连接已有云空间并同步进度');
    } catch (err) {
      updateSyncStatusUI('error', '连接失败');
      showToast(err.message);
    }
  });

  document.getElementById('sync-pull-btn').addEventListener('click', () => {
    syncPullFromGist({ forceApply: true, silent: false });
  });

  document.getElementById('sync-push-btn').addEventListener('click', () => {
    syncPushToGist({ silent: false });
  });

  document.getElementById('sync-disconnect-btn').addEventListener('click', () => {
    clearGistConfig();
    tokenInput.value = '';
    gistIdInput.value = '';
    updateSyncStatusUI('idle');
    showToast('已断开云同步（本地数据保留）');
  });

  document.getElementById('export-backup-btn').addEventListener('click', () => {
    const payload = buildCurrentSyncPayload();
    const blob = new Blob([JSON.stringify(payload, null, 2)], {
      type: 'application/json',
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `gongkao-backup-${getTodayStr()}.json`;
    a.click();
    URL.revokeObjectURL(url);
    showToast('学习数据已导出');
  });

  document.getElementById('clear-cache-reload-btn')?.addEventListener('click', async () => {
    try {
      if ('caches' in window) {
        const keys = await caches.keys();
        await Promise.all(keys.map((k) => caches.delete(k)));
      }
      if ('serviceWorker' in navigator) {
        const regs = await navigator.serviceWorker.getRegistrations();
        await Promise.all(regs.map((r) => r.unregister()));
      }
    } catch {
      // ignore
    }
    location.reload();
  });

  document.getElementById('import-backup-input').addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const parsed = JSON.parse(await file.text());
      const merged = mergeSyncState(state.baseData, parsed);
      applyMergedState(merged, parsed.updatedAt || new Date().toISOString());
      resetPracticeSession(state.practice.module, state.practice.mode);
      updateTopbar();
      renderCurrentView();
      showToast('已恢复备份学习数据');
    } catch {
      showToast('导入失败：JSON 文件格式无效');
    } finally {
      e.target.value = '';
    }
  });
}

async function fetchStaticJson(path) {
  const res = await fetch(path, { cache: 'no-cache' });
  if (!res.ok) throw new Error(`无法加载 ${path}`);
  return res.json();
}

function initTouchSwipe() {
  const container = document.getElementById('view-container');
  let startX = 0;
  let startY = 0;
  container.addEventListener(
    'touchstart',
    (e) => {
      if (e.touches.length !== 1) return;
      startX = e.touches[0].clientX;
      startY = e.touches[0].clientY;
    },
    { passive: true }
  );
  container.addEventListener(
    'touchend',
    (e) => {
      if (e.changedTouches.length !== 1) return;
      const dx = e.changedTouches[0].clientX - startX;
      const dy = e.changedTouches[0].clientY - startY;
      if (Math.abs(dx) > 60 && Math.abs(dx) > Math.abs(dy) * 1.5) {
        if (state.activeView === 'casual' && dx < 0) {
          pickNextCasualQuestion();
          renderCurrentView();
          return;
        }
        if (state.activeView !== 'practice' || state.practice.finishedSummary) return;
        const pr = state.practice;
        if (dx < 0 && pr.index < pr.pool.length - 1) {
          pr.index += 1;
          renderCurrentView();
        } else if (dx > 0 && pr.index > 0) {
          pr.index -= 1;
          renderCurrentView();
        }
      }
    },
    { passive: true }
  );
}

async function bootstrap() {
  if (
    'serviceWorker' in navigator &&
    (location.protocol === 'http:' || location.protocol === 'https:')
  ) {
    const hadController = Boolean(navigator.serviceWorker.controller);
    let reloaded = false;
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (hadController && !reloaded) {
        reloaded = true;
        location.reload();
      }
    });
    navigator.serviceWorker
      .register('./sw.js')
      .then((reg) => reg.update().catch(() => {}))
      .catch(() => {});
  }

  document.querySelectorAll('#sidebar-nav .nav-item').forEach((btn) => {
    btn.addEventListener('click', () => switchView(btn.dataset.view));
  });
  initUiPrefs();
  initPomodoro();
  initModals();
  initSyncModal();
  initKeyboardShortcuts();
  initTouchSwipe();

  try {
    let data = null;
    try {
      const res = await fetch('./api/bootstrap');
      const ct = res.headers.get('content-type') || '';
      if (res.ok && ct.includes('application/json')) {
        data = await res.json();
        state.runtimeMode = 'server';
      }
    } catch {
      // Fall back to static PWA mode
    }

    if (!data) {
      state.runtimeMode = 'static';
      const [progress, questions, mistakes, speedMath, essays, courses, notesList] =
        await Promise.all([
          fetchStaticJson('./data/progress.json'),
          fetchStaticJson('./data/questions.json'),
          fetchStaticJson('./data/mistakes.json'),
          fetchStaticJson('./data/speed_math.json'),
          fetchStaticJson('./data/essays.json'),
          fetchStaticJson('./data/courses.json').catch(() => []),
          fetchStaticJson('./notes/index.json'),
        ]);
      data = { progress, questions, mistakes, speedMath, essays, courses, notesList };
    }

    state.baseData = data;
    state.baseIds = {
      questions: new Set((data.questions || []).map((q) => q.id)),
      materials: new Set(((data.essays && data.essays.materials) || []).map((m) => m.id)),
    };
    state.speedMath = data.speedMath;
    state.courses = data.courses || [];

    const localSaved = state.runtimeMode === 'static' ? loadLocalUserState() : null;
    if (localSaved) {
      const merged = mergeSyncState(data, localSaved);
      applyMergedState(merged, localSaved.updatedAt);
    } else {
      state.progress = data.progress;
      state.questions = data.questions;
      state.mistakes = data.mistakes;
      state.essays = data.essays;
      state.notesList = data.notesList;
    }

    resetPracticeSession('全部', '逐题练习');
    updateTopbar();
    updateSyncStatusUI();
    renderCurrentView();

    const cfg = loadGistConfig();
    if (cfg.token && cfg.gistId) {
      syncPullFromGist({ forceApply: false, silent: true });
    }
  } catch (err) {
    document.getElementById('view-container').innerHTML =
      `<div class="card empty-state">加载失败：${escapeHtml(err.message)}</div>`;
  }
}

bootstrap();
