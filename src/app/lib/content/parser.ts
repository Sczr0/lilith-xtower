/**
 * 内容解析器 - 读取和解析Markdown文件
 */

import fs from 'fs';
import path from 'path';
import matter from 'gray-matter';
import { Announcement, SongUpdate } from '../types/content';

const CONTENT_DIR = path.join(process.cwd(), 'src/app/content');
const ENABLE_PROD_CACHE = process.env.NODE_ENV === 'production';
// 仅用于消除同一 ISR 周期内的重复文件 I/O；ISR(revalidate=600) 才是内容版本控制的唯一机制，
// 因此这里必须远短于 ISR，避免内存层架空上层刷新（详见 docs/cache-strategy-remediation.md 问题 1/4）。
const CONTENT_CACHE_TTL_MS = 60 * 1000;

type CacheEntry<T> = { data: T; ts: number };

let cachedAnnouncements: CacheEntry<Announcement[]> | null = null;
let cachedSongUpdates: CacheEntry<SongUpdate[]> | null = null;
let inflightAnnouncements: Promise<Announcement[]> | null = null;
let inflightSongUpdates: Promise<SongUpdate[]> | null = null;

function isCacheFresh<T>(entry: CacheEntry<T> | null): entry is CacheEntry<T> {
  if (!entry) return false;
  return Date.now() - entry.ts < CONTENT_CACHE_TTL_MS;
}

function parseAnnouncementContent(fileContent: string): Announcement {
  const { data, content } = matter(fileContent);
  return {
    id: data.id,
    title: data.title,
    type: data.type,
    publishDate: data.publishDate,
    enabled: data.enabled ?? true,
    dismissible: data.dismissible ?? true,
    priority: data.priority ?? 'medium',
    content: content.trim(),
  } as Announcement;
}

function finalizeAnnouncements(items: Announcement[]): Announcement[] {
  return items
    .filter((a) => a.enabled)
    .sort((a, b) => new Date(b.publishDate).getTime() - new Date(a.publishDate).getTime());
}

function parseSongUpdateContent(fileContent: string): SongUpdate {
  const { data, content } = matter(fileContent);
  return {
    updateId: data.updateId,
    updateDate: data.updateDate,
    version: data.version,
    enabled: data.enabled ?? true,
    content: content.trim(),
  } as SongUpdate;
}

function finalizeSongUpdates(items: SongUpdate[]): SongUpdate[] {
  return items
    .filter((u) => u.enabled)
    .sort((a, b) => new Date(b.updateDate).getTime() - new Date(a.updateDate).getTime());
}

/**
 * 获取所有启用的公告
 * @returns 公告列表，按发布时间降序排列
 */
export function getAnnouncements(): Announcement[] {
  if (ENABLE_PROD_CACHE && isCacheFresh(cachedAnnouncements)) return cachedAnnouncements.data;

  const dir = path.join(CONTENT_DIR, 'announcements');

  if (!fs.existsSync(dir)) {
    console.warn('公告目录不存在:', dir);
    if (ENABLE_PROD_CACHE) cachedAnnouncements = { data: [], ts: Date.now() };
    return [];
  }

  const files = fs.readdirSync(dir).filter((f) => f.endsWith('.md'));
  const announcements = finalizeAnnouncements(
    files.map((filename) => parseAnnouncementContent(fs.readFileSync(path.join(dir, filename), 'utf-8'))),
  );

  if (ENABLE_PROD_CACHE) cachedAnnouncements = { data: announcements, ts: Date.now() };
  return announcements;
}

/**
 * 异步获取所有启用的公告（避免缓存失效时同步磁盘 I/O 阻塞事件循环）。
 */
export async function getAnnouncementsAsync(): Promise<Announcement[]> {
  if (ENABLE_PROD_CACHE && isCacheFresh(cachedAnnouncements)) return cachedAnnouncements.data;
  if (inflightAnnouncements) return inflightAnnouncements;

  inflightAnnouncements = (async () => {
    const dir = path.join(CONTENT_DIR, 'announcements');
    let entries: string[];
    try {
      entries = await fs.promises.readdir(dir);
    } catch {
      console.warn('公告目录不存在:', dir);
      if (ENABLE_PROD_CACHE) cachedAnnouncements = { data: [], ts: Date.now() };
      return [];
    }

    const files = entries.filter((f) => f.endsWith('.md'));
    const contents = await Promise.all(
      files.map((filename) => fs.promises.readFile(path.join(dir, filename), 'utf-8')),
    );
    const announcements = finalizeAnnouncements(contents.map(parseAnnouncementContent));
    if (ENABLE_PROD_CACHE) cachedAnnouncements = { data: announcements, ts: Date.now() };
    return announcements;
  })().finally(() => {
    inflightAnnouncements = null;
  });

  return inflightAnnouncements;
}

/**
 * 根据ID获取单个公告
 */
export function getAnnouncementById(id: string): Announcement | null {
  const announcements = getAnnouncements();
  return announcements.find(a => a.id === id) || null;
}

/**
 * 获取所有启用的新曲速递
 * @returns 新曲速递列表，按更新时间降序排列
 */
export function getSongUpdates(): SongUpdate[] {
  if (ENABLE_PROD_CACHE && isCacheFresh(cachedSongUpdates)) return cachedSongUpdates.data;

  const dir = path.join(CONTENT_DIR, 'song-updates');

  if (!fs.existsSync(dir)) {
    console.warn('新曲速递目录不存在:', dir);
    if (ENABLE_PROD_CACHE) cachedSongUpdates = { data: [], ts: Date.now() };
    return [];
  }

  const files = fs.readdirSync(dir).filter((f) => f.endsWith('.md'));
  const updates = finalizeSongUpdates(
    files.map((filename) => parseSongUpdateContent(fs.readFileSync(path.join(dir, filename), 'utf-8'))),
  );

  if (ENABLE_PROD_CACHE) cachedSongUpdates = { data: updates, ts: Date.now() };
  return updates;
}

/**
 * 异步获取所有启用的新曲速递（避免缓存失效时同步磁盘 I/O 阻塞事件循环）。
 */
export async function getSongUpdatesAsync(): Promise<SongUpdate[]> {
  if (ENABLE_PROD_CACHE && isCacheFresh(cachedSongUpdates)) return cachedSongUpdates.data;
  if (inflightSongUpdates) return inflightSongUpdates;

  inflightSongUpdates = (async () => {
    const dir = path.join(CONTENT_DIR, 'song-updates');
    let entries: string[];
    try {
      entries = await fs.promises.readdir(dir);
    } catch {
      console.warn('新曲速递目录不存在:', dir);
      if (ENABLE_PROD_CACHE) cachedSongUpdates = { data: [], ts: Date.now() };
      return [];
    }

    const files = entries.filter((f) => f.endsWith('.md'));
    const contents = await Promise.all(
      files.map((filename) => fs.promises.readFile(path.join(dir, filename), 'utf-8')),
    );
    const updates = finalizeSongUpdates(contents.map(parseSongUpdateContent));
    if (ENABLE_PROD_CACHE) cachedSongUpdates = { data: updates, ts: Date.now() };
    return updates;
  })().finally(() => {
    inflightSongUpdates = null;
  });

  return inflightSongUpdates;
}

/**
 * 主动失效内容缓存（供管理端点或 revalidate 回调使用）
 */
export function invalidateContentCache(): void {
  cachedAnnouncements = null;
  cachedSongUpdates = null;
}

/**
 * 根据ID获取单个新曲速递
 */
export function getSongUpdateById(id: string): SongUpdate | null {
  const updates = getSongUpdates();
  return updates.find(u => u.updateId === id) || null;
}

/**
 * 获取最新的新曲速递
 */
export function getLatestSongUpdate(): SongUpdate | null {
  const updates = getSongUpdates();
  return updates.length > 0 ? updates[0] : null;
}

/**
 * 获取未读公告（基于用户上次查看时间）
 */
export function getUnreadAnnouncements(lastViewTime?: string): Announcement[] {
  const announcements = getAnnouncements();
  
  if (!lastViewTime) {
    return announcements;
  }
  
  const lastView = new Date(lastViewTime);
  return announcements.filter(a => 
    new Date(a.publishDate) > lastView
  );
}
