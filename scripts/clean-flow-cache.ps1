param(
    [switch]$Preview,
    [switch]$FromApp,
    [string]$StudioRoot = (Split-Path -Parent $PSScriptRoot)
)
$ErrorActionPreference = 'Stop'

try {
    $flowRoot = (Resolve-Path -LiteralPath (Join-Path $StudioRoot '.data\flow')).Path
    $profileDirectory = Join-Path $flowRoot 'profiles'
    if (-not (Test-Path -LiteralPath $profileDirectory)) {
        if ($FromApp) { Write-Output '{"bytes":0,"profiles":0}' }
        else { Write-Host 'Chua co cache ho so de don.' }
        exit 0
    }
    $profilesRoot = (Resolve-Path -LiteralPath (Join-Path $flowRoot 'profiles')).Path
    if ((Get-Item -LiteralPath $profilesRoot -Force).Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'Thu muc ho so la lien ket. Dung don de kiem tra.' }
    $accounts = Get-Content -LiteralPath (Join-Path $flowRoot 'accounts.json') -Raw -Encoding UTF8 | ConvertFrom-Json
    $cachePaths = @(
        'Cache', 'Code Cache', 'GPUCache', 'GrShaderCache', 'ShaderCache',
        'DawnGraphiteCache', 'DawnWebGPUCache',
        'Default\Cache', 'Default\Code Cache', 'Default\GPUCache',
        'Default\DawnGraphiteCache', 'Default\DawnWebGPUCache',
        'GPUPersistentCache\DawnGraphiteCache'
    )

    if (-not $Preview) {
        $chromeProcesses = @(Get-CimInstance Win32_Process -Filter "Name='chrome.exe'")
        if ($chromeProcesses | Where-Object { $_.CommandLine -and $_.CommandLine.IndexOf($flowRoot, [StringComparison]::OrdinalIgnoreCase) -ge 0 }) {
            throw 'Hay dong cac cua so Google Flow va cho tac vu hoan tat truoc khi don.'
        }
        $studioPage = $null
        try { $studioPage = Invoke-WebRequest -Uri 'http://127.0.0.1:3210' -UseBasicParsing -TimeoutSec 3 }
        catch { if ($_.Exception.Response) { throw } }
        if ($studioPage -and -not $FromApp) {
            $token = [regex]::Match($studioPage.Content, 'name="studio-session" content="([a-f0-9]{64})"').Groups[1].Value
            $status = Invoke-RestMethod -Uri 'http://127.0.0.1:3210/api/status' -Headers @{'X-Studio-Session' = $token} -TimeoutSec 5
            if ($status.busy -ne $false) { throw 'Phomax dang co tac vu. Hay cho hoan tat truoc khi don.' }
        }
    }

    $targets = @()
    $totalBytes = [long]0
    foreach ($account in $accounts) {
        if ($account.id -notmatch '^[0-9a-f-]{36}$') { throw 'Ma ho so khong hop le.' }
        $profile = Join-Path $profilesRoot $account.id
        if (-not (Test-Path -LiteralPath $profile)) { continue }
        foreach ($parent in @($profile, (Join-Path $profile 'Default'), (Join-Path $profile 'GPUPersistentCache'))) {
            if ((Test-Path -LiteralPath $parent) -and ((Get-Item -LiteralPath $parent -Force).Attributes -band [IO.FileAttributes]::ReparsePoint)) { throw 'Ho so la lien ket. Dung don de kiem tra.' }
        }
        foreach ($relative in $cachePaths) {
            $target = Join-Path $profile $relative
            if (-not (Test-Path -LiteralPath $target)) { continue }
            $targetItem = Get-Item -LiteralPath $target -Force
            if (-not $targetItem.PSIsContainer -or ($targetItem.Attributes -band [IO.FileAttributes]::ReparsePoint)) { throw 'Duong dan cache khong hop le.' }
            if (-not $targetItem.FullName.StartsWith($profilesRoot + '\', [StringComparison]::OrdinalIgnoreCase)) { throw 'Cache nam ngoai thu muc ho so.' }
            $entries = @(Get-ChildItem -LiteralPath $target -Force -Recurse)
            if ($entries | Where-Object { $_.Attributes -band [IO.FileAttributes]::ReparsePoint }) { throw 'Cache chua lien ket. Dung don de kiem tra.' }
            $totalBytes += [long](($entries | Where-Object { -not $_.PSIsContainer } | Measure-Object Length -Sum).Sum)
            $targets += $targetItem.FullName
        }
    }
    if ($Preview) {
        Write-Host ('Co the don {0:N2} GiB cache trong {1} ho so.' -f ($totalBytes / 1GB), @($accounts).Count)
        exit 0
    }
    foreach ($target in $targets) { Remove-Item -LiteralPath $target -Recurse -Force }
    if ($FromApp) { Write-Output (@{ bytes = $totalBytes; profiles = @($accounts).Count } | ConvertTo-Json -Compress) }
    else { Write-Host ('Da don {0:N2} GiB cache trong {1} ho so.' -f ($totalBytes / 1GB), @($accounts).Count) }
    exit 0
} catch {
    Write-Host $_.Exception.Message -ForegroundColor Red
    exit 1
}
