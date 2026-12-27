$ErrorActionPreference = 'Stop'
$root = Split-Path $PSScriptRoot
Push-Location -LiteralPath $root
try {
    # Resolve the installed Windows GUI executable without starting Electron.
    node -e "require('electron')"
    if ($LASTEXITCODE -ne 0) { throw 'Electron runtime is unavailable.' }
    $exe = Join-Path $root 'node_modules\electron\dist\electron.exe'
    $icon = Join-Path $root 'build\icon.ico'
    foreach ($file in $exe, $icon, 'dist-desktop\main.js', 'dist-desktop\preload.js') {
        if (!(Test-Path -LiteralPath $file -PathType Leaf)) { throw "Missing file: $file" }
    }
    $desktop = [Environment]::GetFolderPath('DesktopDirectory')
    $link = Join-Path $desktop 'CircuitGuard Studio.lnk'
    $shell = New-Object -ComObject WScript.Shell
    $shortcut = $shell.CreateShortcut($link)
    if ((Test-Path -LiteralPath $link) -and $shortcut.TargetPath -ne $exe) {
        throw "A shortcut for another program already exists: $link"
    }
    $shortcut.TargetPath = $exe
    $shortcut.Arguments = '"' + $root + '"'
    $shortcut.WorkingDirectory = $root
    $shortcut.IconLocation = $icon + ',0'
    $shortcut.Description = 'CircuitGuard Studio'
    $shortcut.Save()
    Write-Output $link
} finally { Pop-Location }
