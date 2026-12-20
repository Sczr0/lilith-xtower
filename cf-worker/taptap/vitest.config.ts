import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

/**
 * 纯单元测试（node 环境）：仅入口层的路由/限流测试用 stub 替代 cloudflare:workers。
 * Durable Object 与 `cf` 配置的集成验证放到 `cf deploy --dry-run` 与联调阶段。
 */
export default defineConfig({
  resolve: {
    alias: {
      'cloudflare:workers': fileURLToPath(new URL('./test/cloudflare-workers-stub.ts', import.meta.url)),
    },
  },
  test: {
    environment: 'node',
    include: ['test/**/*.test.ts'],
  },
});
