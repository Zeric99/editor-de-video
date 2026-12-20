# Instala el editor en este ordenador (Windows 10/11).
# Uso: doble clic en Instalar.bat, o:
#   powershell -ExecutionPolicy Bypass -File scripts\instalar.ps1        (pregunta antes de instalar programas)
#   powershell -ExecutionPolicy Bypass -File scripts\instalar.ps1 -Si    (sin preguntas: para IAs y scripts)
param([switch]$Si, [switch]$SinModelo)

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
Set-Location $root
$ProgressPreference = 'SilentlyContinue'

function Paso($t) { Write-Host "`n== $t" -ForegroundColor Cyan }
function Ok($t) { Write-Host "   OK  $t" -ForegroundColor Green }
function Aviso($t) { Write-Host "   !!  $t" -ForegroundColor Yellow }
function Preguntar($t) {
  if ($Si) { return $true }
  $r = Read-Host "   $t [S/n]"
  return ($r -eq '' -or $r -match '^[sSyY]')
}
function Refrescar-Path {
  $env:Path = [Environment]::GetEnvironmentVariable('Path', 'Machine') + ';' + [Environment]::GetEnvironmentVariable('Path', 'User')
}
function Tiene($cmd) { return [bool](Get-Command $cmd -ErrorAction SilentlyContinue) }
function Winget($id, $nombre) {
  if (-not (Tiene winget)) { throw "No hay winget. Instala $nombre a mano y vuelve a ejecutar este instalador." }
  if (-not (Preguntar "Falta $nombre. ¿Lo instalo con winget ($id)?")) { throw "Sin $nombre no se puede seguir." }
  winget install --id $id -e --accept-source-agreements --accept-package-agreements
  Refrescar-Path
}

Write-Host "Instalador del Editor de vídeo" -ForegroundColor White
Write-Host "Carpeta: $root"

# 1. Node.js
Paso 'Node.js (20 o más nuevo)'
if (-not (Tiene node)) { Winget 'OpenJS.NodeJS.LTS' 'Node.js' }
$nodeVer = [int]((node -v) -replace '^v(\d+).*', '$1')
if ($nodeVer -lt 20) { throw "Tienes Node $(node -v); hace falta 20 o más nuevo (https://nodejs.org)." }
Ok "Node $(node -v)"

# 2. FFmpeg (con el filtro whisper para los subtítulos: FFmpeg 8 o más nuevo, compilación 'full')
Paso 'FFmpeg'
if (-not (Tiene ffmpeg)) { Winget 'Gyan.FFmpeg' 'FFmpeg' }
if (-not (Tiene ffmpeg)) { throw 'FFmpeg instalado, pero esta ventana aún no lo ve. Cierra y vuelve a abrir Instalar.bat.' }
$ffv = (ffmpeg -hide_banner -version | Select-Object -First 1)
$filtros = (ffmpeg -hide_banner -filters 2>$null) -join "`n"
$faltan = @('whisper', 'v360', 'xfade', 'subtitles', 'arnndn', 'loudnorm') | Where-Object { $filtros -notmatch "\s$_\s" }
if ($faltan) {
  Aviso "A tu FFmpeg le faltan filtros: $($faltan -join ', ')."
  Aviso "Usa la compilación 'full' de gyan.dev (winget install Gyan.FFmpeg) o ponla en tools\ffmpeg\bin."
} else { Ok $ffv }

# 3. Dependencias
Paso 'Dependencias (npm, unos 600 MB, tarda un par de minutos)'
npm ci --no-audit --no-fund
if ($LASTEXITCODE -ne 0) { throw 'npm ci ha fallado' }
Ok 'node_modules'

# 4. Modelo de Whisper (subtítulos automáticos, en local)
Paso 'Modelo de transcripción Whisper large-v3-turbo (550 MB)'
$model = Join-Path $root 'resources\models\ggml-large-v3-turbo-q5_0.bin'
if (Test-Path $model) { Ok 'ya descargado' }
elseif ($SinModelo) { Aviso 'omitido (-SinModelo): los subtítulos automáticos no funcionarán' }
else {
  $url = 'https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-large-v3-turbo-q5_0.bin'
  curl.exe -L --fail --progress-bar -o "$model.part" $url
  if ($LASTEXITCODE -ne 0) { throw "No se pudo descargar $url" }
  Move-Item -Force "$model.part" $model
  Ok 'descargado'
}

# 5. Compilar
Paso 'Compilando'
npm run build --silent
if ($LASTEXITCODE -ne 0) { throw 'La compilación ha fallado' }
Ok 'app y CLI compiladas'

# 6. Comprobación final
Paso 'Comprobación'
node out/cli/index.mjs doctor
if (-not (Tiene python) -and -not (Tiene py)) { Aviso 'Python no está: solo hace falta para los metadatos de vídeo 360 nativo (YouTube 360).' }

Write-Host "`nListo. Abre el editor con 'Abrir Editor.bat'." -ForegroundColor Green
