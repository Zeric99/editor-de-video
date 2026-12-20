# Editor de vídeo

Editor (Electron + React + FFmpeg nativo) para vídeos de redes: vertical, horizontal y 360 (Insta360). Escribe en español.

- **Editar vídeos para el usuario**: usa la CLI, no la interfaz. Sigue [AGENTS.md](AGENTS.md); la referencia de recetas está en [docs/RECETAS.md](docs/RECETAS.md).
- **Uso para personas e instalación**: [README.md](README.md). Especificación original: [docs/PROMPT_MAESTRO.md](docs/PROMPT_MAESTRO.md).

## Desarrollo
- `npm run build` compila la app y la CLI (`out/cli/index.mjs`). `npm run typecheck`.
- `npm test`: motor de exportación, proyección 360 y recetas contra FFmpeg real. Genera los clips de prueba en `%TEMP%\editor-video-tests`.
- `npm run e2e`: abre la app y hace un recorrido completo con capturas en `%TEMP%\editor-video-tests\e2e`. Revisa las PNG: un cambio de UI no está comprobado hasta verlo.
- Código compartido app/CLI en `src/shared` (modelo, builder FFmpeg, recetas, ops). `src/main` no debe importar `electron` fuera de `index.ts`: la CLI lo reutiliza.
