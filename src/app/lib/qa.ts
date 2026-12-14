import fs from 'fs';
import path from 'path';
import matter from 'gray-matter';

export interface QAItem {
  id: string;
  question: string;
  answer: string;
  category: 'login' | 'usage' | 'technical' | 'security';
  priority: number;
  enabled: boolean;
  createdAt: string;
}

const QA_DIR = path.join(process.cwd(), 'src/app/content/qa');
const ENABLE_PROD_CACHE = process.env.NODE_ENV === 'production';
// 同 parser.ts：仅防同 ISR 周期内的重复 I/O，刷新节奏由 ISR(revalidate=600) 主导
const QA_CACHE_TTL_MS = 60 * 1000;

type CacheEntry<T> = { data: T; ts: number };

let cachedAllQA: CacheEntry<QAItem[]> | null = null;
let inflightAllQA: Promise<QAItem[]> | null = null;

function isCacheFresh<T>(entry: CacheEntry<T> | null): entry is CacheEntry<T> {
  if (!entry) return false;
  return Date.now() - entry.ts < QA_CACHE_TTL_MS;
}

function parseQAFile(filename: string, fileContent: string): QAItem {
  const { data, content } = matter(fileContent);
  return {
    id: data.id || filename.replace('.md', ''),
    question: data.question || '',
    answer: content.trim(),
    category: data.category || 'usage',
    priority: data.priority || 999,
    enabled: data.enabled !== false,
    createdAt: data.createdAt || new Date().toISOString(),
  };
}

function finalizeQAItems(items: QAItem[]): QAItem[] {
  // 只返回启用的问题，按优先级和创建时间排序
  return items
    .filter((item) => item.enabled)
    .sort((a, b) => {
      if (a.priority !== b.priority) {
        return a.priority - b.priority;
      }
      return new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime();
    });
}

export function getAllQA(): QAItem[] {
  if (ENABLE_PROD_CACHE && isCacheFresh(cachedAllQA)) return cachedAllQA.data;

  try {
    if (!fs.existsSync(QA_DIR)) {
      if (ENABLE_PROD_CACHE) cachedAllQA = { data: [], ts: Date.now() };
      return [];
    }

    const files = fs.readdirSync(QA_DIR).filter((file) => file.endsWith('.md'));
    const qaItems = files.map((filename) =>
      parseQAFile(filename, fs.readFileSync(path.join(QA_DIR, filename), 'utf-8')),
    );
    const result = finalizeQAItems(qaItems);

    if (ENABLE_PROD_CACHE) cachedAllQA = { data: result, ts: Date.now() };
    return result;
  } catch (error) {
    console.error('Error reading QA files:', error);
    return [];
  }
}

/** 异步读取 QA 文档，避免缓存失效时同步磁盘 I/O 阻塞事件循环。 */
export async function getAllQAAsync(): Promise<QAItem[]> {
  if (ENABLE_PROD_CACHE && isCacheFresh(cachedAllQA)) return cachedAllQA.data;
  if (inflightAllQA) return inflightAllQA;

  inflightAllQA = (async () => {
    try {
      let entries: string[];
      try {
        entries = await fs.promises.readdir(QA_DIR);
      } catch (err) {
        if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') {
          if (ENABLE_PROD_CACHE) cachedAllQA = { data: [], ts: Date.now() };
          return [];
        }
        throw err;
      }

      const files = entries.filter((file) => file.endsWith('.md'));
      const contents = await Promise.all(
        files.map((filename) => fs.promises.readFile(path.join(QA_DIR, filename), 'utf-8')),
      );
      const result = finalizeQAItems(contents.map((content, idx) => parseQAFile(files[idx]!, content)));
      if (ENABLE_PROD_CACHE) cachedAllQA = { data: result, ts: Date.now() };
      return result;
    } catch (error) {
      console.error('Error reading QA files:', error);
      return [];
    }
  })().finally(() => {
    inflightAllQA = null;
  });

  return inflightAllQA;
}

/** 主动失效 QA 缓存 */
export function invalidateQACache(): void {
  cachedAllQA = null;
}

export function getQAByCategory(category: QAItem['category']): QAItem[] {
  return getAllQA().filter(item => item.category === category);
}
