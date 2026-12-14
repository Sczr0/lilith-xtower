'use client';

import Link from 'next/link';
import { useEffect, useMemo, useState } from 'react';

import { BANNED_DETAIL_KEY, BANNED_USER_ID_KEY } from '../lib/constants/storageKeys';
import { PageShell } from '../components/PageShell';
import { SiteHeader } from '../components/SiteHeader';
import { buttonStyles } from '../components/ui/styles';
import { copyText } from '../utils/copyText';

const DEFAULT_DETAIL = '用户已被全局封禁';
const APPEAL_EMAIL = 'lilith@xtower.site';
const ROSE_OUTLINE =
  'border-rose-300 text-rose-700 dark:border-rose-700 dark:text-rose-200 dark:hover:bg-rose-900/30 hover:bg-rose-50';

export default function BannedPage() {
  const [detail, setDetail] = useState(DEFAULT_DETAIL);
  const [userId, setUserId] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    const stored = sessionStorage.getItem(BANNED_DETAIL_KEY);
    if (stored?.trim()) {
      // 会话级详情初始化：SSR 阶段不可读 sessionStorage，只能在 effect 中同步回填
      // eslint-disable-next-line react-hooks/set-state-in-effect -- 客户端专属存储的一次性初始化
      setDetail(stored.trim());
    }

    const storedUserId = sessionStorage.getItem(BANNED_USER_ID_KEY);
    if (storedUserId?.trim()) {
      // 封禁时由 AuthContext 在清除会话前取回
      setUserId(storedUserId.trim());
    }
  }, []);

  const appealMailto = useMemo(() => {
    const body = [
      `用户ID：${userId ?? '（未能自动获取，请在此填写）'}`,
      '游戏昵称：',
      '最后一次提交时间：',
      '',
      '申诉说明：',
    ].join('\n');
    return `mailto:${APPEAL_EMAIL}?subject=${encodeURIComponent('排行榜封禁申诉')}&body=${encodeURIComponent(body)}`;
  }, [userId]);

  const handleCopy = async () => {
    if (!userId) return;
    const ok = await copyText(userId);
    setCopied(ok);
    if (ok) {
      window.setTimeout(() => setCopied(false), 2000);
    }
  };

  return (
    <PageShell
      variant="gradient"
      header={<SiteHeader />}
      footerVariant="none"
      mainClassName="flex min-h-[calc(100vh-8rem)] items-center justify-center p-6"
      containerClassName="mx-auto w-full max-w-lg"
    >
      <section className="w-full rounded-2xl border border-rose-200/70 dark:border-rose-900/50 bg-white/90 dark:bg-gray-900/80 shadow-xl p-8 text-center space-y-5">
        <h1 className="text-2xl md:text-3xl font-bold text-rose-700 dark:text-rose-300">账号已被封禁</h1>
        <p className="text-sm md:text-base text-gray-700 dark:text-gray-200 whitespace-pre-line">{detail}</p>

        {userId ? (
          <div className="space-y-2 rounded-xl border border-rose-200/70 bg-rose-50/60 p-4 text-left dark:border-rose-900/50 dark:bg-rose-950/20">
            <div className="text-xs font-medium text-rose-700 dark:text-rose-300">你的用户ID（申诉时请附上）</div>
            <div className="flex items-center gap-2">
              <code className="min-w-0 flex-1 break-all rounded-lg bg-white/80 px-3 py-2 font-mono text-xs text-gray-800 dark:bg-neutral-950/60 dark:text-gray-100">
                {userId}
              </code>
              <button
                type="button"
                className={buttonStyles({ variant: 'outline', size: 'sm', className: ROSE_OUTLINE })}
                onClick={() => void handleCopy()}
              >
                {copied ? '已复制' : '复制'}
              </button>
            </div>
          </div>
        ) : (
          <p className="text-xs md:text-sm text-gray-500 dark:text-gray-400">
            未能自动获取用户ID。申诉时请提供游戏昵称、最后一次提交时间和大致 RKS，管理员可据此定位。
          </p>
        )}

        <div className="flex flex-wrap justify-center gap-3 pt-2">
          <a href={appealMailto} className={buttonStyles({ variant: 'outline', className: ROSE_OUTLINE })}>
            发送申诉邮件
          </a>
          <Link href="/" className={buttonStyles({ variant: 'outline', className: ROSE_OUTLINE })}>
            返回首页
          </Link>
        </div>
      </section>
    </PageShell>
  );
}
