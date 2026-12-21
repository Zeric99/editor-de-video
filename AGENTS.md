# Guía para IAs: editar vídeos con este editor

El editor tiene una **CLI** que permite a una IA analizar material, montar y exportar vídeos sin la interfaz. El resultado es un proyecto `.vproj` que la persona puede abrir y retocar en el editor.

- **Comando**: `editor.cmd <comando>` en la raíz de este repositorio, o `node out/cli/index.mjs <comando>` (cualquier sistema).
- **Instalación** (si aún no está): `Instalar.bat`, o `powershell -ExecutionPolicy Bypass -File scripts/instalar.ps1 -Si` sin preguntas.
- **Ayuda**: `editor help`. El formato de receta completo: `editor recipe-help` (= [docs/RECETAS.md](docs/RECETAS.md)).
- **Salida**: datos en stdout, progreso y avisos en stderr. `--json` da salida estructurada.
- Si la CLI no existe (`out/cli/index.mjs`), compila con `npm run build` en esta carpeta.

## Flujo recomendado (de menos a más caro)

1. **`editor doctor`**, una vez por sesión: FFmpeg, GPU, Whisper, DeepFilterNet (voz limpia) y Gyroflow (estabilización).
2. **Entender el material**, sin abrir los vídeos enteros:
   - `editor probe a.mp4 b.mp4 ...`: duración, resolución, fps, audio, si es 360.
   - `editor look a.mp4 --n 12`: hoja de contactos JPG con marcas de tiempo. **Lee la imagen** para "ver" el vídeo. `--from`/`--to` para mirar un tramo con más detalle.
   - `editor transcribe a.mp4`: qué se dice, con tiempos de la fuente (`[ini-fin] frase`). `--words` da tiempos palabra a palabra, para cortes finos.
   - `editor silences a.mp4`: silencios y tramos con voz, listos para `keep`.
   - `editor scenes a.mp4`: cambios de plano.
   - `editor beats musica.mp3`: tempo (BPM) y golpes de la música.
3. **Escribir una receta** (`receta.json`) junto al material, o en la carpeta que diga la persona. Así se corta: `keep: [[ini, fin], ...]` con los tiempos de `transcribe` o `silences`; o `cutSilences: true`.
4. **`editor describe receta.json`**: comprueba el montaje en texto (pistas, tiempos, transiciones). Es barato: no transcribe ni renderiza.
   Para revisar los subtítulos del montaje: `editor transcribe receta.vproj` (tiempos del vídeo final).
5. **`editor frames receta.json --n 8 --output vertical`**: fotogramas *exactos* del vídeo final y una hoja. Mira la hoja y comprueba encuadre, textos tapados, subtítulos y zonas seguras. Repite con `--output horizontal` si hay varias salidas. Usa `--t 2.5,7` para instantes concretos.
6. **`editor render receta.json`**: exporta todas las salidas a `./export/` junto a la receta. Puedes indicar `--outputs`, `--preset` y `--range 0-5` (para probar un trozo).
7. **Entregar**:
   - di las rutas de los archivos;
   - si la persona quiere retocar, `editor build receta.json` y luego `editor open receta.vproj`. Se abre en el editor; si ya estaba abierto, lo carga en la misma ventana.

## Reglas y consejos

- **No leas el `.vproj` entero.** Para entender un proyecto usa `editor describe proyecto.vproj`.
- **La receta es la fuente de verdad mientras edita la IA.** Si la persona ha retocado el `.vproj` a mano en el editor, **no lo sobrescribas** con `build`: compila a otro nombre (`--out v2.vproj`) o pregunta.
- **Recarga en vivo**: si el `.vproj` está abierto en el editor y lo reescribes, el editor se actualiza solo. Si había cambios sin guardar, pregunta antes; el cambio se puede deshacer con Ctrl+Z.
- **Tiempos**:
  - `in`/`out`/`keep` y `at.t` usan tiempos de la **fuente**;
  - `at` numérico usa tiempos del **vídeo final**;
  - para sincronizar un texto con una frase usa `"at": { "clip": i, "t": <segundo de la fuente> }`.
- **Vertical**: la parte de abajo (~20 %) y la derecha (~14 %) las tapa la interfaz de TikTok/Reels. Los subtítulos ya van en zona segura; los rótulos ponlos en `y` entre -0.35 y 0.25.
- **Vídeo horizontal en salida vertical**: o recortas (`fit: cover`, por defecto, con `x` para elegir la zona) o usas `fit: contain` con `effects.blurFill: true`.
- **Insta360**: mejor el MP4 equirectangular exportado de Insta360 Studio. Para reencuadrar, usa `view360.yaw/pitch/fov` con keyframes. Para un vídeo 360 nativo usa la salida `v360`.
- **Herramientas** (detalles en `recipe-help`):
  - **Vídeo hablado con cortes**: `cutSilences: true` y `autoZoom: true` para que los saltos parezcan intencionados.
  - **Viento, mar o motor** en la voz: `cleanVoice: true` en el clip.
  - **Imagen que tiembla** (acción, móvil, a mano): `effects.gyro: true`. No vale para 360.
  - **Montaje con música**: `cutToBeat: { "every": 2 }` (cada 2 golpes). Solo ajusta clips sin `keep`.
  - Voz limpia y giroscopio se procesan al exportar; la primera vez tardan más, luego quedan en caché. Si falta el programa, `render` lo avisa y usa una alternativa más simple.
- **Sin emojis** en textos: las fuentes no los tienen.
- **Velocidad**: `editor doctor` dice si la GPU codifica (NVENC). Si no, va por CPU, repartiendo el vídeo en tramos: 1080p suele ir más rápido que el tiempo real. Usa `frames` y `--range` para iterar rápido y exporta completo al final.
- **Errores de receta**: el mensaje lista cada campo malo y las opciones válidas. Corrige y repite.

## Ejemplo mínimo

```json
{
  "outputs": ["vertical"],
  "clips": [ { "src": "pesca.mp4", "cutSilences": true } ],
  "texts": [ { "text": "¡PRIMERA LUBINA!", "preset": "gancho", "at": 0.2, "dur": 2.5 } ],
  "subtitles": { "auto": true, "style": "tiktok" }
}
```

```powershell
editor render receta.json
```
