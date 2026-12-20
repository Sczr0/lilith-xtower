import { registerHooks } from 'node:module';
import { existsSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import path from 'node:path';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const stub = pathToFileURL(path.join(root, 'bench/server-only-stub.mjs')).href;
const nextServer = pathToFileURL(path.join(root, 'node_modules/next/server.js')).href;

function resolveTs(basePath) {
  const candidates = [
    basePath,
    `${basePath}.ts`,
    `${basePath}.tsx`,
    `${basePath}.js`,
    `${basePath}.mjs`,
    path.join(basePath, 'index.ts'),
    path.join(basePath, 'index.tsx'),
  ];
  for (const candidate of candidates) {
    if (existsSync(candidate)) return pathToFileURL(candidate).href;
  }
  return null;
}

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === 'server-only') return { url: stub, shortCircuit: true };
    if (specifier === 'next/server') return { url: nextServer, shortCircuit: true };
    if (specifier.startsWith('@/')) {
      const resolved = resolveTs(path.join(root, 'src', specifier.slice(2)));
      if (resolved) return { url: resolved, shortCircuit: true };
    }
    if ((specifier.startsWith('./') || specifier.startsWith('../')) && context.parentURL?.startsWith('file:')) {
      const parent = path.dirname(fileURLToPath(context.parentURL));
      const resolved = resolveTs(path.resolve(parent, specifier));
      if (resolved) return { url: resolved, shortCircuit: true };
    }
    return nextResolve(specifier, context);
  },
});
