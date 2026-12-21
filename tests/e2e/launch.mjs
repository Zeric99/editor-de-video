// npm run e2e  → lanza la app compilada en modo prueba automática: recorrido completo (run.mjs) e interfaz con ratón y teclado (ui.mjs).
// `npm run e2e -- ui` lanza solo uno de los dos.
// Requiere haber pasado antes `npm test` (genera los clips de prueba). E2E_NOEXPORT=1 para saltar la exportación.
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

const here = dirname(fileURLToPath(import.meta.url))
const only = process.argv[2]
let code = 0
for (const name of only ? [only] : ['run', 'ui']) {
  const r = spawnSync('npx', ['electron-vite', 'preview'], {
    stdio: 'inherit',
    shell: true,
    cwd: join(here, '..', '..'),
    env: { ...process.env, EDITOR_E2E: join(here, `${name}.mjs`) }
  })
  code ||= r.status ?? 1
}
process.exit(code)
