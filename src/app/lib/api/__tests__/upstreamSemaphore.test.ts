import { describe, expect, it, vi } from 'vitest';

import { createSemaphore, SemaphoreQueueFullError } from '../upstreamSemaphore';

describe('createSemaphore', () => {
  it('rejects invalid maxConcurrent', () => {
    expect(() => createSemaphore(0)).toThrow();
    expect(() => createSemaphore(-1)).toThrow();
    expect(() => createSemaphore(1.5)).toThrow();
  });

  it('never exceeds maxConcurrent in-flight tasks', async () => {
    const gate = createSemaphore(2);
    let active = 0;
    let peak = 0;

    const makeTask = () => async () => {
      active += 1;
      peak = Math.max(peak, active);
      await new Promise((resolve) => setTimeout(resolve, 5));
      active -= 1;
      return 'ok';
    };

    await Promise.all(Array.from({ length: 8 }, () => gate.run(makeTask())));
    expect(peak).toBe(2);
    expect(active).toBe(0);
  });

  it('releases the slot when the task throws', async () => {
    const gate = createSemaphore(1);

    await expect(
      gate.run(async () => {
        throw new Error('boom');
      }),
    ).rejects.toThrow('boom');

    // 名额已释放：后续任务不应被永久阻塞
    await expect(gate.run(async () => 'after')).resolves.toBe('after');
  });

  it('runs queued tasks in FIFO order after release', async () => {
    const gate = createSemaphore(1);
    const order: number[] = [];

    await Promise.all(
      [0, 1, 2, 3].map((index) =>
        gate.run(async () => {
          await new Promise((resolve) => setTimeout(resolve, 2));
          order.push(index);
        }),
      ),
    );

    expect(order).toEqual([0, 1, 2, 3]);
  });

  it('rejects with SemaphoreQueueFullError when queue is full', async () => {
    const gate = createSemaphore(1, { maxQueue: 1 });
    let releaseFirst!: () => void;
    const first = gate.run(() => new Promise<void>((resolve) => { releaseFirst = resolve; }));
    const second = gate.run(async () => 'queued');

    await expect(gate.run(async () => 'overflow')).rejects.toBeInstanceOf(SemaphoreQueueFullError);

    releaseFirst();
    await expect(first).resolves.toBeUndefined();
    await expect(second).resolves.toBe('queued');
  });

  it('cancels queued waiter on AbortSignal without consuming a slot', async () => {
    const gate = createSemaphore(1, { maxQueue: 2 });
    let releaseFirst!: () => void;
    const first = gate.run(() => new Promise<void>((resolve) => { releaseFirst = resolve; }));

    const ac = new AbortController();
    const abortedTask = vi.fn(async () => 'should-not-run');
    const abortedPromise = gate.run(abortedTask, { signal: ac.signal });
    ac.abort(new Error('client disconnected'));

    await expect(abortedPromise).rejects.toThrow('client disconnected');
    expect(abortedTask).not.toHaveBeenCalled();

    const third = gate.run(async () => 'ok');
    releaseFirst();
    await expect(first).resolves.toBeUndefined();
    await expect(third).resolves.toBe('ok');
  });

  it('keeps capacity intact when all queued waiters abort before release', async () => {
    const gate = createSemaphore(1, { maxQueue: 2 });
    let releaseFirst!: () => void;
    const first = gate.run(() => new Promise<void>((resolve) => { releaseFirst = resolve; }));
    const ac1 = new AbortController();
    const ac2 = new AbortController();
    const second = gate.run(async () => 'never-1', { signal: ac1.signal });
    const third = gate.run(async () => 'never-2', { signal: ac2.signal });

    ac1.abort(new Error('a1'));
    ac2.abort(new Error('a2'));
    await expect(second).rejects.toThrow('a1');
    await expect(third).rejects.toThrow('a2');

    releaseFirst();
    await expect(first).resolves.toBeUndefined();

    let active = 0;
    let peak = 0;
    const releaseTask = Promise.withResolvers<void>();
    const trackTask = async (wait: Promise<void>) => {
      active += 1;
      peak = Math.max(peak, active);
      await wait;
      active -= 1;
    };
    const fourth = gate.run(() => trackTask(releaseTask.promise));
    const fifth = gate.run(() => trackTask(Promise.resolve()));
    await Promise.resolve();
    expect(active).toBe(1);
    releaseTask.resolve();
    await Promise.all([fourth, fifth]);
    expect(peak).toBe(1);
  });
});
