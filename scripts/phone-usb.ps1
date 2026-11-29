param([Parameter(Mandatory)][ValidateSet('list', 'send')][string]$Action)

$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)
try {
    $source = Get-Content -LiteralPath (Join-Path $PSScriptRoot 'phone-usb.cs') -Encoding UTF8 -Raw
    Add-Type -TypeDefinition $source
    $result = if ($Action -eq 'list') {
        @{ devices = @([PhomaxUsb]::List()) }
    } else {
        @{ path = [PhomaxUsb]::Send($env:PHOMAX_USB_DEVICE, $env:PHOMAX_USB_FILE) }
    }
} catch {
    $failure = $_.Exception
    if ($failure -is [System.Management.Automation.MethodInvocationException] -and $failure.InnerException) {
        $failure = $failure.InnerException
    }
    $result = @{ error = $failure.Message }
}
ConvertTo-Json -InputObject $result -Depth 4 -Compress
