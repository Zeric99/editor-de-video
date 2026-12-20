// npm run e2e  → compila y lanza la app en modo prueba automática (tests/e2e/run.mjs).
// Requiere haber pasado antes `npm test` (genera los clips de prueba). E2E_NOEXPORT=1 para saltar la exportación.
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

const here = dirname(fileURLToPath(import.meta.url))
const r = spawnSync('npx', ['electron-vite', 'preview'], {
  stdio: 'inherit',
  shell: true,
  cwd: join(here, '..', '..'),
  env: { ...process.env, EDITOR_E2E: join(here, 'run.mjs') }
})
process.exit(r.status ?? 1)
