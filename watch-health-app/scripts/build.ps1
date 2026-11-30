param([string]$Compiler = $env:BLUEOS_PACK)
$ErrorActionPreference = 'Stop'
$project = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))
if (!$Compiler) {
    $Compiler = @('D:/BlueOSStudio/_/resources/app/extensions/blueos-debugger/node_modules/blueos-pack/bin/index.js',
        'E:/BlueOSStudioAAAAAA/resources/app/extensions/blueos-debugger/node_modules/blueos-pack/bin/index.js') | Where-Object { Test-Path -LiteralPath $_ } | Select-Object -First 1
}
if (!(Test-Path -LiteralPath $Compiler)) { throw 'Pass -Compiler with blueos-pack/bin/index.js.' }
Push-Location $project
try {
    & node --test tests/health.test.cjs
    if ($LASTEXITCODE -ne 0) { throw 'Health tests failed.' }
    $manifest = Get-Content 'src/manifest.json' -Raw | ConvertFrom-Json
    $output = Join-Path $project ('artifacts/' + (Get-Date -Format 'yyyyMMdd-HHmmss'))
    $release = Join-Path $project 'releases'
    New-Item -ItemType Directory -Path $output -Force | Out-Null
    New-Item -ItemType Directory -Path $release -Force | Out-Null
    Add-Type -AssemblyName System.IO.Compression.FileSystem
    foreach ($targetDevice in @('watch-square', 'watch-round')) {
        $buildOutput = & cmd.exe /d /c "node `"$Compiler`" release --device-type $targetDevice --force 2>&1"
        $buildOutput | ForEach-Object { Write-Output $_ }
        if ($LASTEXITCODE -ne 0 -or ($buildOutput -match '\[ERROR\]')) { throw "BlueOS compilation failed for $targetDevice." }
        $file = Join-Path $project "dist/$targetDevice/release/$($manifest.package).release.$($manifest.versionName).rpk"
        $zip = [IO.Compression.ZipFile]::OpenRead($file)
        try {
            if (!$zip.GetEntry("$($manifest.package).vru") -or !$zip.GetEntry('META-INF/CERT')) { throw 'Missing VRU or certificate.' }
            $reader = [IO.StreamReader]::new($zip.GetEntry('manifest.json').Open())
            try { $packed = $reader.ReadToEnd() | ConvertFrom-Json } finally { $reader.Dispose() }
            if ($packed.package -ne 'com.zcode.gymhealth' -or $packed.versionCode -ne $manifest.versionCode -or $packed.deviceTypeList -notcontains $targetDevice) { throw 'Wrong packaged identity/version/device.' }
        } finally { $zip.Dispose() }
        $destination = Join-Path $output "opengym-health-$targetDevice-$($manifest.versionName).rpk"
        $releaseDest = Join-Path $release "opengym-health-$targetDevice-$($manifest.versionName).rpk"
        Copy-Item -LiteralPath $file -Destination $destination -Force
        Copy-Item -LiteralPath $file -Destination $releaseDest -Force
        $digest = (Get-FileHash -LiteralPath $destination -Algorithm SHA256).Hash.ToLowerInvariant()
        [IO.File]::WriteAllText("$destination.sha256", "$digest`n", [Text.UTF8Encoding]::new($false))
        [IO.File]::WriteAllText("$releaseDest.sha256", "$digest`n", [Text.UTF8Encoding]::new($false))
        Write-Output "Artifact: $destination SHA256: $digest"
    }
} finally { Pop-Location }
