'use client';

import { useEffect, useState } from 'react';
import { useAuth } from '../contexts/AuthContext';
import { ImageAPI } from '../lib/api/image';
import { useGenerationBusy, useGenerationManager, useGenerationResult } from '../contexts/GenerationContext';
import { searchSong, type SongCandidate } from '../lib/api/song';
import { SongCandidateList } from './SongCandidateList';
import { LoadingPlaceholder, LoadingSpinner } from './LoadingIndicator';
import { useClientValue } from '../hooks/useClientValue';
import { describeRenderStage, useSvgToWatermarkedPng } from '../hooks/useSvgToWatermarkedPng';

// 支持通过 showDescription 隐藏组件内的描述，避免与外层重复
export function SongSearchGenerator({ showTitle = true, showDescription = true }: { showTitle?: boolean; showDescription?: boolean }) {
  const { isAuthenticated } = useAuth();
  const urlPrefill = useClientValue(() => {
    try {
      const params = new URLSearchParams(window.location.search);
      const value = params.get('song') || params.get('q');
      return value?.trim() ?? '';
    } catch {
      return '';
    }
  }, '');

  // 说明：支持 URL 预填（song/q），但一旦用户开始输入，以用户输入为准（允许清空）。
  const [songQueryOverride, setSongQueryOverride] = useState<string | null>(null);
  const songQuery = songQueryOverride ?? urlPrefill;
  const { startTask, clearResult } = useGenerationManager();
  const isLoading = useGenerationBusy('song');
  const resultBlob = useGenerationResult<Blob>('song');
  const [imageUrl, setImageUrl] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [candidates, setCandidates] = useState<SongCandidate[] | null>(null);
  const [candidateTotal, setCandidateTotal] = useState(0);
  const [candidateHint, setCandidateHint] = useState<string | null>(null);
  const [selectedCandidate, setSelectedCandidate] = useState<SongCandidate | null>(null);

  // ── 渲染管线（后端 SVG → 客户端带水印 PNG）──
  const { renderSvgToPng, startLoading, renderState, renderProgress } = useSvgToWatermarkedPng({
    debugTag: 'SongExport',
  });

  useEffect(() => {
    if (!resultBlob) {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- resultBlob 清空时同步清除派生 ObjectURL
      setImageUrl(null);
      return;
    }
    const url = URL.createObjectURL(resultBlob);
    setImageUrl(url);
    return () => {
      URL.revokeObjectURL(url);
    };
  }, [resultBlob]);

  const generateImage = async (id: string) => {
    try {
      // 获取 SVG 模板 → 客户端渲染为带水印 PNG（渲染失败回退后端 PNG，保证功能可用）
      await startTask('song', async () => {
        startLoading();
        const svgText = await ImageAPI.generateSongSVG(id);
        return renderSvgToPng(svgText, () => ImageAPI.generateSongImage(id, 'png'));
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : '查询失败';
      setError(message);
    }
  };

  const handleSearch = async () => {
    if (!isAuthenticated) {
      setError('请先登录后再查询。');
      return;
    }

    const query = songQuery.trim();
    if (!query) {
      setError('请输入歌曲名称或关键词。');
      return;
    }

    setError(null);
    setCandidates(null);
    setCandidateHint(null);

    // 先通过搜索接口解析歌曲：唯一命中直接出图，多命中则展示候选供用户选择。
    let songId: string | null =
      selectedCandidate && (selectedCandidate.id === query || selectedCandidate.name === query)
        ? selectedCandidate.id
        : null;
    try {
      if (!songId) {
        const outcome = await searchSong(query);
        if (outcome.kind === 'multiple') {
          setCandidates(outcome.candidates);
          setCandidateTotal(outcome.total);
          setCandidateHint(outcome.message);
          setSelectedCandidate(null);
          return;
        }
        if (outcome.kind === 'none') {
          setError('未找到匹配的歌曲，请检查输入的歌曲名称或尝试使用歌曲ID。');
          return;
        }
        songId = outcome.songId;
      }
    } catch (searchError) {
      const message = searchError instanceof Error ? searchError.message : '搜索歌曲失败';
      setError(message);
      return;
    }

    await generateImage(songId!);
  };

  const handleCandidateClick = (candidate: SongCandidate) => {
    setError(null);
    setCandidates(null);
    // 更新输入框内容为选中的歌曲名（提升体验）
    setSongQueryOverride(candidate.id);
    setSelectedCandidate(candidate);
    // 直接使用 ID 生成图片
    generateImage(candidate.id);
  };

  const handleKeyPress = (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Enter') {
      handleSearch();
    }
  };

  return (
    <section className="bg-white/70 dark:bg-gray-800/70 backdrop-blur-md border border-gray-200/60 dark:border-gray-700/60 rounded-2xl p-6 shadow-lg w-full max-w-4xl mx-auto">
      <div className="mb-6">
        {showTitle && (
          <h2 className="text-2xl font-semibold mb-2 text-gray-900 dark:text-gray-100">
            单曲成绩查询
          </h2>
        )}
        {showDescription && (
          <p className="text-sm text-gray-600 dark:text-gray-400">
            输入歌曲名称、ID 或别名来查询您的成绩记录。
          </p>
        )}
      </div>

      {/* 自适应输入区：移动端纵向排列，避免按钮在小屏溢出 */}
      <div className="flex flex-col sm:flex-row gap-3 mb-2">
        <input
          type="text"
          value={songQuery}
          onChange={(e) => {
            setSongQueryOverride(e.target.value);
            setSelectedCandidate(null);
          }}
          onKeyPress={handleKeyPress}
          placeholder="例如：Spasmodic、雪降 A39、三只狗"
          className="flex-1 min-w-0 w-full rounded-lg border border-gray-300 dark:border-gray-700 bg-white dark:bg-gray-900 px-4 py-2 focus:outline-none focus:ring-2 focus:ring-blue-500"
        />
        <button
          disabled={isLoading}
          onClick={handleSearch}
          className="inline-flex w-full sm:w-auto items-center justify-center rounded-lg bg-blue-600 hover:bg-blue-700 disabled:bg-blue-300 text-white font-medium px-6 py-2 transition-colors"
        >
          {isLoading ? (
            // 查询与图片请求等待动画（按钮内小尺寸旋转圈）
            <LoadingSpinner size="sm" text="查询中..." />
          ) : (
            '查询'
          )}
        </button>
      </div>

      {/* 检索能力提示：支持黑话/缩写别名，以及「曲名 + 曲师」组合查询 */}
      <p className="mb-6 text-xs text-gray-500 dark:text-gray-400">
        支持黑话/缩写别名（如「三只狗」「bq」）；多个关键词按空格分隔可组合曲名与曲师（如「雪降 A39」），
        用 <span className="font-mono">-</span> 可排除词条。
      </p>

      {error && (
        <div className="mb-4 rounded-lg border border-red-300 bg-red-50 dark:bg-red-900/20 dark:border-red-800 px-4 py-3 text-sm text-red-700 dark:text-red-300">
          <p>{error}</p>
        </div>
      )}

      {candidates && candidates.length > 0 && (
        <SongCandidateList
          className="mb-4"
          candidates={candidates}
          total={candidateTotal}
          title={candidateHint ?? undefined}
          disabled={isLoading}
          onSelect={handleCandidateClick}
        />
      )}

      {imageUrl ? (
        <div className="space-y-4">
          <div className="relative w-full overflow-hidden rounded-xl border border-gray-200 dark:border-gray-700 bg-gray-50 dark:bg-gray-900">
            {/* eslint-disable-next-line @next/next/no-img-element -- 说明：生成结果为 blob: URL（本地对象 URL），不适合 next/image 的远程优化链路 */}
            <img
              src={imageUrl}
              alt={`${songQuery} 成绩图片`}
              className="w-full h-auto"
              loading="lazy"
              decoding="async"
            />
          </div>
          <div className="flex flex-wrap gap-3">
            <a
              href={imageUrl}
              download={`${songQuery || 'song'}.png`}
              className="inline-flex items-center justify-center rounded-lg border border-blue-500 px-4 py-2 text-blue-600 hover:bg-blue-50 dark:hover:bg-blue-900/30"
            >
              下载图片
            </a>
            <button
              onClick={() => {
                clearResult('song');
              }}
              className="inline-flex items-center justify-center rounded-lg border border-gray-400 px-4 py-2 text-gray-600 hover:bg-gray-100 dark:text-gray-300 dark:hover:bg-gray-800"
            >
              清除结果
            </button>
          </div>
        </div>
      ) : isLoading ? (
        // 查询请求等候阶段的加载动画占位
        <LoadingPlaceholder text={describeRenderStage(renderState, renderProgress) ?? '正在查询并生成图片...'} />
      ) : (
        <div className="rounded-xl border border-dashed border-gray-300 dark:border-gray-700 p-8 text-center text-sm text-gray-500 dark:text-gray-400">
          输入歌曲关键词后点击查询，图片将显示在这里。
        </div>
      )}
    </section>
  );
}
