import { describe, expect, it, vi } from 'vitest';

const { loggerCtorMock, flushMock } = vi.hoisted(() => {
  const flushMock = vi.fn().mockResolvedValue(undefined);
  const loggerCtorMock = vi.fn(function () { return { flush: flushMock }; });
  return { loggerCtorMock, flushMock };
});

vi.mock('next-axiom', () => ({
  Logger: loggerCtorMock,
}));

describe('getAxiomLogger', () => {
  it('reuses one Logger and flushes it before process exit', async () => {
    vi.resetModules();
    loggerCtorMock.mockClear();
    flushMock.mockClear();
    const onceSpy = vi.spyOn(process, 'once').mockImplementation((() => process) as typeof process.once);
    try {
      // 需在 resetModules 后重新加载，验证模块级单例与 beforeExit 注册
      const { getAxiomLogger } = await import('../axiomLogger');
      const first = getAxiomLogger();
      const second = getAxiomLogger();

      expect(second).toBe(first);
      expect(loggerCtorMock).toHaveBeenCalledTimes(1);
      expect(onceSpy).toHaveBeenCalledWith('beforeExit', expect.any(Function));

      const handler = onceSpy.mock.calls[0]?.[1] as () => void;
      handler();
      expect(flushMock).toHaveBeenCalledTimes(1);
    } finally {
      onceSpy.mockRestore();
    }
  });
});
