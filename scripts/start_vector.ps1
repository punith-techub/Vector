param(
    [ValidateSet("docker", "guarded")]
    [string]$Mode = "docker",
    [switch]$Prod
)

$ErrorActionPreference = "Stop"
$RepoRoot = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
$BackendDir = Join-Path $RepoRoot "backend"
$FrontendDir = Join-Path $RepoRoot "frontend"

Write-Host "=== Vector Startup Preflight ($Mode mode) ==="

if (-not (Get-Command python -ErrorAction SilentlyContinue)) {
    throw "Python 3.11+ is required on PATH."
}
if (-not (Get-Command node -ErrorAction SilentlyContinue) -or -not (Get-Command npm.cmd -ErrorAction SilentlyContinue)) {
    throw "Node.js 22+/24+ and npm are required on PATH."
}

if ($Mode -eq "docker") {
    if (-not (Get-Command docker -ErrorAction SilentlyContinue)) {
        throw "Docker CLI is not installed. Run with -Mode guarded for analysis & C-VM demo, or install Docker Desktop + WSL2."
    }
    $null = docker info --format "{{.ServerVersion}}" 2>$null
    if ($LASTEXITCODE -ne 0) {
        throw "Docker daemon is not running. Start Docker Desktop or use -Mode guarded."
    }
    $null = docker image inspect vector-sandbox:phase1 2>$null
    if ($LASTEXITCODE -ne 0) {
        throw "Image 'vector-sandbox:phase1' is missing. Build it first: docker build -t vector-sandbox:phase1 -f docker/Dockerfile.sandbox ."
    }
    $probeOut = docker run --rm --network=none --cap-drop=ALL --security-opt=no-new-privileges:true --user 1001:1001 --memory=128m --memory-swap=128m --cpus=0.5 --pids-limit=64 --read-only --tmpfs /tmp:rw,noexec,nosuid,nodev,size=16m vector-sandbox:phase1 -I -c "import sys; sys.stdout.write('vector-ready')" 2>$null
    if ($LASTEXITCODE -ne 0 -or $probeOut -ne "vector-ready") {
        throw "Docker sandbox container startup check failed. Ensure Linux containers are enabled or run with -Mode guarded."
    }
    Write-Host "[OK] Docker daemon, vector-sandbox:phase1 image, and hardened container startup verified."
} else {
    Write-Host "[INFO] Guarded mode: Python sandbox remains fail-closed; static analysis, C VM, AI & exports active."
}

$env:NO_PROXY = "127.0.0.1,localhost"
$BackendCmd = "Set-Location '$BackendDir'; python -m uvicorn app.main:app --host 127.0.0.1 --port 8000"
if ($Prod) {
    $FrontendCmd = "Set-Location '$FrontendDir'; npm.cmd run build; npm.cmd run preview -- --host 127.0.0.1 --port 5173"
} else {
    $FrontendCmd = "Set-Location '$FrontendDir'; npm.cmd run dev"
}

Write-Host "Starting backend on http://127.0.0.1:8000 ..."
Start-Process powershell -ArgumentList "-NoExit", "-Command", $BackendCmd
Write-Host "Starting frontend on http://127.0.0.1:5173 ..."
Start-Process powershell -ArgumentList "-NoExit", "-Command", $FrontendCmd
Write-Host "Once both windows are up, verify health at http://127.0.0.1:8000/api/health and open http://127.0.0.1:5173"
