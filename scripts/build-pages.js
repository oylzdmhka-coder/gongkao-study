import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const DEFAULT_ROOT = path.resolve(__dirname, '..');

export async function buildPages({
  rootDir = DEFAULT_ROOT,
  outDir = path.join(rootDir, 'docs'),
} = {}) {
  const publicDir = path.join(rootDir, 'public');
  const dataDir = path.join(rootDir, 'data');
  const notesDir = path.join(rootDir, 'notes');

  await fs.rm(outDir, { recursive: true, force: true });
  await fs.mkdir(outDir, { recursive: true });

  // 1. Copy public/ files and stamp cache-busting build version
  await fs.cp(publicDir, outDir, { recursive: true });
  const buildVersion = Date.now().toString(36);
  const indexPath = path.join(outDir, 'index.html');
  const rawIndex = await fs.readFile(indexPath, 'utf-8');
  await fs.writeFile(
    indexPath,
    rawIndex
      .replace('./styles.css', `./styles.css?v=${buildVersion}`)
      .replace('./app.js', `./app.js?v=${buildVersion}`),
    'utf-8'
  );
  const swPath = path.join(outDir, 'sw.js');
  const rawSw = await fs.readFile(swPath, 'utf-8');
  await fs.writeFile(
    swPath,
    rawSw.replace("'gongkao-study-v4'", `'gongkao-study-${buildVersion}'`),
    'utf-8'
  );

  // 2. Copy data/*.json
  const outDataDir = path.join(outDir, 'data');
  await fs.mkdir(outDataDir, { recursive: true });
  const dataEntries = await fs.readdir(dataDir, { withFileTypes: true });
  for (const entry of dataEntries) {
    if (entry.isFile() && entry.name.endsWith('.json')) {
      const srcFile = path.join(dataDir, entry.name);
      const destFile = path.join(outDataDir, entry.name);
      if (entry.name === 'questions.json') {
        const parsed = JSON.parse(await fs.readFile(srcFile, 'utf-8'));
        await fs.writeFile(destFile, JSON.stringify(parsed), 'utf-8');
      } else {
        await fs.copyFile(srcFile, destFile);
      }
    }
  }

  // 3. Copy notes/*.md and generate notes/index.json
  const outNotesDir = path.join(outDir, 'notes');
  await fs.mkdir(outNotesDir, { recursive: true });
  const noteEntries = await fs.readdir(notesDir, { withFileTypes: true });
  const mdFiles = noteEntries
    .filter((e) => e.isFile() && e.name.endsWith('.md'))
    .map((e) => e.name)
    .sort((a, b) => a.localeCompare(b, 'zh-CN'));

  const notesList = [];
  for (const filename of mdFiles) {
    const srcPath = path.join(notesDir, filename);
    const destPath = path.join(outNotesDir, filename);
    await fs.copyFile(srcPath, destPath);
    const [stat, content] = await Promise.all([
      fs.stat(srcPath),
      fs.readFile(srcPath, 'utf-8'),
    ]);
    const headingMatch = content.match(/^#\s+(.+)$/m);
    const title = headingMatch
      ? headingMatch[1].trim()
      : filename.replace(/\.md$/i, '');
    notesList.push({
      filename,
      title,
      updatedAt: stat.mtime.toISOString(),
    });
  }

  await fs.writeFile(
    path.join(outNotesDir, 'index.json'),
    JSON.stringify(notesList, null, 2) + '\n',
    'utf-8'
  );

  // 4. Disable Jekyll processing on GitHub Pages
  await fs.writeFile(path.join(outDir, '.nojekyll'), '', 'utf-8');

  return {
    outDir,
    notesCount: notesList.length,
  };
}

if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
  const result = await buildPages();
  console.log(`已生成 GitHub Pages 静态站点: ${result.outDir}（含 ${result.notesCount} 篇笔记）`);
}
