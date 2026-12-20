'use client';

import { useEffect, useRef, useState } from 'react';
import { useAuth } from '../contexts/AuthContext';
import { ImageAPI, BestNTheme, type ImageFormat } from '../lib/api/image';
import { useGenerationBusy, useGenerationManager } from '../contexts/GenerationContext';
import { StyledSelect } from './ui/Select';
import { LoadingPlaceholder, LoadingSpinner } from './LoadingIndicator';
import { describeRenderStage, useSvgToWatermarkedPng } from '../hooks/useSvgToWatermarkedPng';

const DEFAULT_N = 27;

type BnImageGeneratorProps = {
  showTitle?: boolean;
  showDescription?: boolean;
  /** 内部固定为 svg（从后端拉取），预览统一渲染为 PNG */
  format?: ImageFormat;
  /** 调试：展示渲染日志 */
  debugExport?: boolean;
};

/**
 * Best N 图片生成器（隐写水印版）
 * 
 * 与旧版的核心区别：
 * - 不再提供 SVG 预览或下载
 * - 后端返回 SVG → 客户端直接渲染为 PNG → 嵌入隐写水印 → 展示 PNG 预览
 * - 下载按钮只导出水印 PNG
 * - 隐写代码通过 build-time 混淆，增加逆向难度
 */
export function BnImageGenerator({
  showTitle = true,
  showDescription = true,
  debugExport = false,
}: BnImageGeneratorProps) {
  const { isAuthenticated } = useAuth();
  const [nInput, setNInput] = useState(`${DEFAULT_N}`);
  const [generatedN, setGeneratedN] = useState(DEFAULT_N);
  const [theme, setTheme] = useState<BestNTheme>('dark');

  const { startTask, clearResult } = useGenerationManager();
  const isLoading = useGenerationBusy('best-n');

  // ── 渲染状态（公共管线）──
  const { renderSvgToPng, startLoading, clear: clearRender, renderState, renderProgress, watermarkStatus } =
    useSvgToWatermarkedPng({ debug: debugExport, debugTag: 'BestNExport' });
  const isRendering = renderState === 'loading-svg' || renderState === 'rendering';
  const isBusy = isLoading || isRendering;
  const [pngUrl, setPngUrl] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  // 保存 PNG Blob 用于下载
  const pngBlobRef = useRef<Blob | null>(null);
  const mountedRef = useRef(true);
  const renderSeqRef = useRef(0);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  // 清理 blob URL
  useEffect(() => {
    return () => {
      if (pngUrl) URL.revokeObjectURL(pngUrl);
    };
  }, [pngUrl]);

  const handleGenerate = async () => {
    if (isBusy) return;
    if (!isAuthenticated) {
      setError('请先登录后再生成图片。');
      return;
    }

    const parsed = Number.parseInt(nInput, 10);
    if (!Number.isInteger(parsed) || parsed <= 0) {
      setError('请输入有效的 N 值。');
      return;
    }

    const seq = ++renderSeqRef.current;
    setError(null);
    // 释放旧预览 URL
    if (pngUrl) URL.revokeObjectURL(pngUrl);
    setPngUrl(null);
    pngBlobRef.current = null;
    startLoading();

    try {
      // ── 1. 从后端拉取 SVG（始终请求 SVG，即使最终要 PNG）──
      const svgBlob = await startTask('best-n', async () => {
        return ImageAPI.generateBestNImage(parsed, theme, 'svg');
      });

      const svgText = await svgBlob.text();

      // ── 2. 渲染 SVG → 带水印的 PNG（公共管线）──
      const pngBlob = await renderSvgToPng(svgText);
      if (!mountedRef.current || seq !== renderSeqRef.current) return;
      pngBlobRef.current = pngBlob;
      setGeneratedN(parsed);

      // ── 3. 生成预览 URL ──
      const url = URL.createObjectURL(pngBlob);
      setPngUrl(url);
    } catch (err) {
      if (!mountedRef.current || seq !== renderSeqRef.current) return;
      clearRender();
      const message = err instanceof Error ? err.message : '生成失败';
      setError(message);
    }
  };

  const handleDownload = () => {
    if (!pngBlobRef.current) return;
    const url = URL.createObjectURL(pngBlobRef.current);
    const a = document.createElement('a');
    a.href = url;
    a.download = `best-${generatedN}.png`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  const handleClear = () => {
    if (pngUrl) URL.revokeObjectURL(pngUrl);
    setPngUrl(null);
    pngBlobRef.current = null;
    clearRender();
    clearResult('best-n');
  };

  // ── UI ──

  const renderStageText = () => {
    return describeRenderStage(renderState, renderProgress) ?? '正在生成图片...';
  };

  return (
    <section className="bg-white/70 dark:bg-gray-800/70 backdrop-blur-md border border-gray-200/60 dark:border-gray-700/60 rounded-2xl p-6 shadow-lg w-full max-w-4xl mx-auto">
      <div className="mb-6">
        {showTitle && (
          <h2 className="text-2xl font-semibold mb-2 text-gray-900 dark:text-gray-100">
            Best N 图片生成
          </h2>
        )}
        {showDescription && (
          <p className="text-sm text-gray-600 dark:text-gray-400">
            选择生成的歌曲数量和主题，点击生成即可获取带保护标识的图片。
          </p>
        )}
      </div>

      {/* 参数区 */}
      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4 mb-6">
        <div className="space-y-2">
          <label className="block text-sm font-medium text-gray-700 dark:text-gray-300">N 值</label>
          <input
            type="number"
            min={1}
            value={nInput}
            onChange={(e) => setNInput(e.target.value)}
            className="w-full h-10 rounded-lg border border-gray-300 dark:border-gray-700 bg-white dark:bg-gray-900 px-3 focus:outline-none focus:ring-2 focus:ring-blue-500"
          />
        </div>
        <div className="space-y-2">
          <label className="block text-sm font-medium text-gray-700 dark:text-gray-300">主题</label>
          <StyledSelect
            options={[
              { label: '深色主题', value: 'dark' },
              { label: '白色主题', value: 'white' },
            ]}
            value={theme}
            onValueChange={(v) => setTheme(v === 'white' ? 'white' : 'dark')}
            placeholder="选择主题"
          />
        </div>
        <div className="flex items-end">
          <button
            disabled={isBusy}
            onClick={handleGenerate}
            className="w-full inline-flex items-center justify-center rounded-lg bg-blue-600 hover:bg-blue-700 disabled:bg-blue-300 text-white font-medium px-4 py-2 transition-colors"
          >
            {isBusy ? <LoadingSpinner size="sm" text="生成中..." /> : '生成图片'}
          </button>
        </div>
      </div>

      {error && (
        <div className="mb-4 rounded-lg border border-red-300 bg-red-50 dark:bg-red-900/20 dark:border-red-800 px-4 py-3 text-sm text-red-700 dark:text-red-300">
          {error}
        </div>
      )}

      {/* 预览区 */}
      {pngUrl ? (
        <div className="space-y-4">
          <div className="relative w-full overflow-hidden rounded-xl border border-gray-200 dark:border-gray-700 bg-gray-50 dark:bg-gray-900">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={pngUrl}
              alt={`Best ${generatedN} 成绩图片`}
              className="w-full h-auto"
              loading="lazy"
              decoding="async"
            />
          </div>

          {/* 操作按钮 */}
          <div className="flex flex-wrap gap-3">
            <button
              onClick={handleDownload}
              className="inline-flex items-center justify-center rounded-lg bg-blue-600 hover:bg-blue-700 text-white font-medium px-4 py-2 transition-colors"
            >
              下载 PNG
            </button>
            <button
              onClick={handleClear}
              className="inline-flex items-center justify-center rounded-lg border border-gray-400 px-4 py-2 text-gray-600 hover:bg-gray-100 dark:text-gray-300 dark:hover:bg-gray-800"
            >
              清除结果
            </button>
          </div>

          {/* 水印状态 */}
          {watermarkStatus === 'embedded' && (
            <div className="rounded-lg border border-green-300 bg-green-50 dark:bg-green-900/20 dark:border-green-800 px-4 py-3">
              <div className="flex items-center gap-2">
                <svg className="w-4 h-4 text-green-600 dark:text-green-400" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                  <path strokeLinecap="round" strokeLinejoin="round" d="M9 12l2 2 4-4m6 2a9 9 0 11-18 0 9 9 0 0118 0z" />
                </svg>
                <span className="text-sm font-medium text-green-700 dark:text-green-300">
                  图片已嵌入溯源保护标识
                </span>
              </div>
              <p className="mt-1 text-xs text-green-600 dark:text-green-400">
                此 PNG 包含不可见的数字签名，用于验证图片来源于本服务。
              </p>
            </div>
          )}
        </div>
      ) : renderState !== 'idle' && renderState !== 'error' ? (
        <LoadingPlaceholder text={renderStageText()} />
      ) : (
        <div className="rounded-xl border border-dashed border-gray-300 dark:border-gray-700 p-8 text-center text-sm text-gray-500 dark:text-gray-400">
          生成后的图片将显示在这里
        </div>
      )}

      {/* 提示信息 */}
      {renderState === 'done' && (
        <div className="mt-4 rounded-lg bg-blue-50 dark:bg-blue-900/20 border border-blue-200 dark:border-blue-800 p-4">
          <h3 className="text-sm font-medium text-blue-900 dark:text-blue-100 mb-2">关于图片保护</h3>
          <ul className="text-xs text-blue-700 dark:text-blue-300 space-y-1">
            <li>• 图片包含隐写溯源标识，可在需要时验证来源</li>
            <li>• 如需验证他人分享的 BestN 图片真伪，请使用图片验证工具</li>
          </ul>
        </div>
      )}
    </section>
  );
}
