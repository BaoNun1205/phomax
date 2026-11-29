param(
    [switch]$Restart
)
$ErrorActionPreference = 'Stop'
$projectDirectory = $PSScriptRoot
$nodeExecutable = Join-Path $projectDirectory '..\tools\node-v24.22.1-win-x64\node.exe'
if (-not (Test-Path -LiteralPath $nodeExecutable)) {
    $nodeExecutable = (Get-Command node.exe -ErrorAction Stop).Source
}
$runtimeDirectory = Join-Path $projectDirectory '.data'
$temporaryDirectory = Join-Path $runtimeDirectory 'temp'
New-Item -ItemType Directory -Path $temporaryDirectory -Force | Out-Null
$env:TEMP = $temporaryDirectory
$env:TMP = $temporaryDirectory
$localAddress = 'http://127.0.0.1:3210'
$pidFile = Join-Path $runtimeDirectory 'server.pid'

$needsRestart = $Restart
if (-not $needsRestart -and (Test-Path -LiteralPath $pidFile)) {
    try {
        $pidTime = (Get-Item -LiteralPath $pidFile).LastWriteTime
        $srcFiles = Get-ChildItem -Path (Join-Path $projectDirectory 'src') -Filter *.js
        if ($srcFiles | Where-Object { $_.LastWriteTime -gt $pidTime }) {
            $needsRestart = $true
        }
    } catch {}
}
if ($needsRestart -and (Test-Path -LiteralPath $pidFile)) {
    try {
        $oldPid = (Get-Content -LiteralPath $pidFile -Raw).Trim()
        if ($oldPid) { Stop-Process -Id ([int]$oldPid) -Force -ErrorAction SilentlyContinue }
        Start-Sleep -Milliseconds 600
    } catch {}
}

$ready = $false
try {
    $response = Invoke-WebRequest -Uri $localAddress -UseBasicParsing -TimeoutSec 2
    $ready = $response.StatusCode -eq 200 -and ($response.Content.Contains('Phomax') -or $response.Content.Contains('studio-session') -or $response.Content.Contains('GPT Studio'))
} catch {}
if (-not $ready) {
    $entryPoint = Join-Path $projectDirectory 'src\server.js'
    $serverProcess = Start-Process -FilePath $nodeExecutable -ArgumentList @("`"$entryPoint`"") -WorkingDirectory $projectDirectory -WindowStyle Hidden -PassThru -RedirectStandardOutput (Join-Path $runtimeDirectory 'server.log') -RedirectStandardError (Join-Path $runtimeDirectory 'server-error.log')
    Set-Content -LiteralPath (Join-Path $runtimeDirectory 'server.pid') -Value $serverProcess.Id
    for ($attempt = 0; $attempt -lt 30; $attempt++) {
        Start-Sleep -Milliseconds 300
        try {
            $response = Invoke-WebRequest -Uri $localAddress -UseBasicParsing -TimeoutSec 2
            if ($response.StatusCode -eq 200 -and ($response.Content.Contains('Phomax') -or $response.Content.Contains('studio-session') -or $response.Content.Contains('GPT Studio'))) { $ready = $true; break }
        } catch {}
        if ($serverProcess.HasExited) { break }
    }
}
if (-not $ready) { throw "Khong khoi dong duoc Phomax. Xem .data\server-error.log; kiem tra cong 3210." }
Start-Process $localAddress
Write-Host "Phomax: $localAddress"
