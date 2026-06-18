# Create desktop shortcut for VaultGraph4D
# Run from the project root directory
$exe = Join-Path $PSScriptRoot "dist\win-unpacked\VaultGraph4D.exe"
if (-not (Test-Path $exe)) {
    Write-Host "Exe not found at $exe" -ForegroundColor Red
    Write-Host "Run 'npm run build' first." -ForegroundColor Yellow
    exit 1
}
$desktopPath = [System.IO.Path]::Combine($env:USERPROFILE, 'Desktop', 'VaultGraph4D.lnk')
$shell = New-Object -ComObject WScript.Shell
$lnk = $shell.CreateShortcut($desktopPath)
$lnk.TargetPath = $exe
$lnk.WorkingDirectory = Split-Path $exe
$lnk.Description = '3D Knowledge Graph for Obsidian Vaults'
$lnk.Save()
Write-Host "Shortcut created: $desktopPath" -ForegroundColor Green
