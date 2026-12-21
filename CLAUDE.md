# Editor de vídeo

Editor (Electron + React + FFmpeg nativo) para vídeos de redes: vertical, horizontal y 360 (Insta360). Escribe en español.

- **Editar vídeos para el usuario**: usa la CLI, no la interfaz. Sigue [AGENTS.md](AGENTS.md); la referencia de recetas está en [docs/RECETAS.md](docs/RECETAS.md).
- **Uso para personas e instalación**: [README.md](README.md). Especificación original: [docs/PROMPT_MAESTRO.md](docs/PROMPT_MAESTRO.md).

## Desarrollo
- `npm run build` compila la app y la CLI (`out/cli/index.mjs`). `npm run typecheck`.
- `npm test`: motor de exportación, proyección 360 y recetas contra FFmpeg real. Genera los clips de prueba en `%TEMP%\editor-video-tests`.
- `npm run e2e`: abre la app ya compilada (`npm run build` antes) y hace un recorrido completo, más una prueba con ratón y teclado reales (`npm run e2e -- ui`), con capturas en `%TEMP%\editor-video-tests\e2e`. Revisa las PNG: un cambio de UI no está comprobado hasta verlo.
- Código compartido app/CLI en `src/shared` (modelo, builder FFmpeg, recetas, ops). `src/main` no debe importar `electron` fuera de `index.ts`: la CLI lo reutiliza.

## Publicar cada cambio
El repositorio es público (https://github.com/Zeric99/editor-de-video) y otras personas lo instalan desde `main`. Todo cambio terminado se publica ahí. No hace falta preguntar.
1. Comprueba: `npm run typecheck`, `npm test` y, si toca la interfaz, `npm run e2e` (y mira las capturas).
2. Si añade algo para el usuario: actualiza README.md y, si afecta a la CLI o a las recetas, también AGENTS.md y docs/RECETAS.md.
3. Si añade un paso de instalación (dependencia, descarga), ponlo en `scripts/instalar.ps1`.
4. Commit en español y `git push` a `main`.

Nunca subas rutas personales, datos del usuario, secretos, el modelo de Whisper (`resources/models/*.bin`), `tools/ffmpeg/`, exportaciones ni proyectos `.vproj`.
