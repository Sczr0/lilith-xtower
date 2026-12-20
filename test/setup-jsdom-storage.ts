class MemoryStorage implements Storage {
  private readonly store = new Map<string, string>();

  get length(): number {
    return this.store.size;
  }

  clear(): void {
    this.store.clear();
  }

  getItem(key: string): string | null {
    return this.store.get(key) ?? null;
  }

  key(index: number): string | null {
    return Array.from(this.store.keys())[index] ?? null;
  }

  removeItem(key: string): void {
    this.store.delete(key);
  }

  setItem(key: string, value: string): void {
    this.store.set(key, String(value));
  }
}

function ensureMemoryStorage(name: 'localStorage' | 'sessionStorage'): void {
  if (typeof window === 'undefined') return;
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, name);
  if (descriptor && 'value' in descriptor && descriptor.value) return;
  Object.defineProperty(globalThis, name, {
    value: new MemoryStorage(),
    configurable: true,
    writable: true,
  });
}

// Node 26 自带同名全局 getter（无 --localstorage-file 时返回 undefined），会遮蔽 jsdom 实现
ensureMemoryStorage('localStorage');
ensureMemoryStorage('sessionStorage');
