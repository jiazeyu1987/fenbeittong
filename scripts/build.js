import { mkdirSync, copyFileSync, cpSync, rmSync, writeFileSync } from 'node:fs';

rmSync('dist', { recursive: true, force: true });
mkdirSync('dist', { recursive: true });
cpSync('frontend/src', 'dist/frontend', { recursive: true });
cpSync('backend/src', 'dist/backend', { recursive: true });
writeFileSync('dist/package.json', JSON.stringify({
  type: 'module',
  imports: { '#offline-amounts': './frontend/expense-display-amounts.js' }
}, null, 2));
copyFileSync('README.md', 'dist/README.md');
console.log('build ok: dist created');
