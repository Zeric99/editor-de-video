---
name: editar-video
description: Edita, corta, subtitula y exporta vídeos (TikTok vertical, YouTube horizontal, 360 Insta360) con la CLI de este editor. Úsala cuando el usuario pida montar, cortar, quitar silencios, subtitular, reencuadrar o exportar un vídeo.
---

# Editar vídeos con el editor

Herramienta: `editor.cmd <comando>` en la raíz del repositorio (ayuda: `help`; recetas: `recipe-help`).
Guía completa: `AGENTS.md`. Léela antes de la primera edición de la sesión.

Flujo:
1. `doctor` una vez.
2. Mira el material sin gastar: `probe`, `look <vídeo> --n 12` (lee la hoja JPG), `transcribe <vídeo>`, `silences`, `scenes`, `beats <música>`.
3. Escribe `receta.json` junto al material. Corta con `keep` (tiempos de la fuente) o `cutSilences`; textos con `preset`; `subtitles.auto`. Herramientas: `autoZoom`, `cleanVoice` (viento/mar/motor), `effects.gyro` (estabilizar), `cutToBeat` (cortes al ritmo).
4. `describe receta.json` (texto) y luego `frames receta.json --n 8 --output <salida>`. Mira la hoja y corrige.
5. `render receta.json`: archivos en `./export/`. Para que el usuario retoque: `build` y luego `open receta.vproj`.

No leas `.vproj` enteros (usa `describe`). No sobrescribas un `.vproj` que el usuario haya retocado a mano.
