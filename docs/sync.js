export const SYNC_FILENAME = 'gongkao-study-sync.json';
const CONFIG_STORAGE_KEY = 'gongkao_gist_config_v1';
const USER_STATE_STORAGE_KEY = 'gongkao_user_state_v1';

export function buildSyncPayload({
  progress,
  mistakes = [],
  customQuestions = [],
  drafts = [],
  customMaterials = [],
  customNotes = {},
  updatedAt,
} = {}) {
  return {
    schemaVersion: 1,
    updatedAt: updatedAt || new Date().toISOString(),
    progress: progress || null,
    mistakes: Array.isArray(mistakes) ? mistakes : [],
    customQuestions: Array.isArray(customQuestions) ? customQuestions : [],
    drafts: Array.isArray(drafts) ? drafts : [],
    customMaterials: Array.isArray(customMaterials) ? customMaterials : [],
    customNotes:
      customNotes && typeof customNotes === 'object' ? customNotes : {},
  };
}

function dedupeById(baseList = [], extraList = []) {
  const map = new Map();
  for (const item of baseList) {
    if (item && item.id) map.set(item.id, item);
  }
  for (const item of extraList) {
    if (item && item.id) map.set(item.id, item);
  }
  return [...map.values()];
}

export function mergeSyncState(baseData, syncedPayload) {
  const base = baseData || {};
  const synced = syncedPayload || {};

  const questions = dedupeById(
    base.questions || [],
    synced.customQuestions || []
  );

  const mistakes = Array.isArray(synced.mistakes)
    ? synced.mistakes
    : base.mistakes || [];

  const progress = synced.progress
    ? { ...(base.progress || {}), ...synced.progress }
    : base.progress || {};

  const baseEssays = base.essays || {
    normativeTerms: [],
    templates: [],
    materials: [],
    drafts: [],
  };

  const essays = {
    normativeTerms: baseEssays.normativeTerms || [],
    templates: baseEssays.templates || [],
    pastPapers: baseEssays.pastPapers || [],
    materials: dedupeById(
      baseEssays.materials || [],
      synced.customMaterials || []
    ),
    drafts: Array.isArray(synced.drafts)
      ? synced.drafts
      : baseEssays.drafts || [],
  };

  const customNotes =
    synced.customNotes && typeof synced.customNotes === 'object'
      ? { ...synced.customNotes }
      : {};

  const noteMap = new Map((base.notesList || []).map((n) => [n.filename, n]));
  for (const [filename, content] of Object.entries(customNotes)) {
    const headingMatch = String(content || '').match(/^#\s+(.+)$/m);
    const title = headingMatch
      ? headingMatch[1].trim()
      : filename.replace(/\.md$/i, '');
    noteMap.set(filename, {
      filename,
      title,
      updatedAt: synced.updatedAt || new Date().toISOString(),
    });
  }
  const notesList = [...noteMap.values()].sort((a, b) =>
    a.filename.localeCompare(b.filename, 'zh-CN')
  );

  return {
    progress,
    questions,
    mistakes,
    essays,
    notesList,
    customNotes,
  };
}

export function findSyncGistInList(gists) {
  if (!Array.isArray(gists)) return null;
  return (
    gists.find(
      (g) => g && g.files && Object.prototype.hasOwnProperty.call(g.files, SYNC_FILENAME)
    ) || null
  );
}

function gistHeaders(token) {
  return {
    Accept: 'application/vnd.github+json',
    Authorization: `Bearer ${token}`,
    'Content-Type': 'application/json',
  };
}

async function parseGistJsonResponse(res, fallbackMsg) {
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data.message || `${fallbackMsg} (HTTP ${res.status})`);
  }
  return data;
}

export async function pullFromGist({
  token,
  gistId,
  fetchImpl = globalThis.fetch,
}) {
  if (!token || !gistId) {
    throw new Error('缺少 GitHub Token 或 Gist ID');
  }
  const res = await fetchImpl(`https://api.github.com/gists/${encodeURIComponent(gistId)}`, {
    method: 'GET',
    headers: gistHeaders(token),
  });
  const data = await parseGistJsonResponse(res, '拉取云端 Gist 失败');
  const file = data.files && data.files[SYNC_FILENAME];
  if (!file || !file.content) {
    return null;
  }
  return JSON.parse(file.content);
}

export async function pushToGist({
  token,
  gistId,
  payload,
  fetchImpl = globalThis.fetch,
}) {
  if (!token || !gistId) {
    throw new Error('缺少 GitHub Token 或 Gist ID');
  }
  const res = await fetchImpl(`https://api.github.com/gists/${encodeURIComponent(gistId)}`, {
    method: 'PATCH',
    headers: gistHeaders(token),
    body: JSON.stringify({
      files: {
        [SYNC_FILENAME]: {
          content: JSON.stringify(payload, null, 2),
        },
      },
    }),
  });
  return parseGistJsonResponse(res, '推送云端 Gist 失败');
}

export async function findOrCreateSyncGist({
  token,
  initialPayload,
  fetchImpl = globalThis.fetch,
}) {
  if (!token) {
    throw new Error('请先输入 GitHub Personal Access Token');
  }
  const listRes = await fetchImpl('https://api.github.com/gists?per_page=100', {
    method: 'GET',
    headers: gistHeaders(token),
  });
  const gists = await parseGistJsonResponse(listRes, '验证 GitHub Token 失败');
  const existing = findSyncGistInList(gists);
  if (existing) {
    const remotePayload = await pullFromGist({
      token,
      gistId: existing.id,
      fetchImpl,
    });
    return {
      gistId: existing.id,
      created: false,
      remotePayload,
    };
  }

  const createRes = await fetchImpl('https://api.github.com/gists', {
    method: 'POST',
    headers: gistHeaders(token),
    body: JSON.stringify({
      description: 'gongkao-study 备考工作台私人同步数据',
      public: false,
      files: {
        [SYNC_FILENAME]: {
          content: JSON.stringify(
            initialPayload || buildSyncPayload({}),
            null,
            2
          ),
        },
      },
    }),
  });
  const created = await parseGistJsonResponse(createRes, '创建私有 Gist 失败');
  return {
    gistId: created.id,
    created: true,
    remotePayload: initialPayload || null,
  };
}

export function loadGistConfig(storage = globalThis.localStorage) {
  try {
    if (!storage) return { token: '', gistId: '', autoSync: true, lastSyncAt: null };
    const raw = storage.getItem(CONFIG_STORAGE_KEY);
    if (!raw) return { token: '', gistId: '', autoSync: true, lastSyncAt: null };
    return {
      token: '',
      gistId: '',
      autoSync: true,
      lastSyncAt: null,
      ...JSON.parse(raw),
    };
  } catch {
    return { token: '', gistId: '', autoSync: true, lastSyncAt: null };
  }
}

export function saveGistConfig(config, storage = globalThis.localStorage) {
  if (!storage) return;
  storage.setItem(CONFIG_STORAGE_KEY, JSON.stringify(config));
}

export function clearGistConfig(storage = globalThis.localStorage) {
  if (!storage) return;
  storage.removeItem(CONFIG_STORAGE_KEY);
}

export function loadLocalUserState(storage = globalThis.localStorage) {
  try {
    if (!storage) return null;
    const raw = storage.getItem(USER_STATE_STORAGE_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

export function saveLocalUserState(payload, storage = globalThis.localStorage) {
  if (!storage) return;
  storage.setItem(USER_STATE_STORAGE_KEY, JSON.stringify(payload));
}
