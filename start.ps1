$ErrorActionPreference = "Stop"
$Root = Split-Path -Parent $MyInvocation.MyCommand.Path

Write-Host "[1/2] Starting FastAPI backend on http://127.0.0.1:8000 ..." -ForegroundColor Cyan
$backend = Start-Process -FilePath "python" `
  -ArgumentList "-m", "uvicorn", "app.main:app", "--host", "127.0.0.1", "--port", "8000" `
  -WorkingDirectory (Join-Path $Root "backend") `
  -PassThru

try {
  Start-Sleep -Seconds 2
  Write-Host "[2/2] Starting Vite frontend on http://127.0.0.1:5173 ..." -ForegroundColor Green
  Set-Location (Join-Path $Root "frontend")
  npm run dev -- --port 5173
} finally {
  if ($backend -and !$backend.HasExited) {
    Stop-Process -Id $backend.Id -Force
  }
}
