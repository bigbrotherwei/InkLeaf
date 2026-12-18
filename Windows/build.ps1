[CmdletBinding()]
param(
    [Parameter(Mandatory)][ValidatePattern('^\d+\.\d+(\.\d+)?$')][string]$Version,
    [Parameter(Mandatory)][ValidateRange(1,65535)][int]$Build,
    [Parameter(Mandatory)][string]$OutputDir,
    [switch]$TestBuild
)
$ErrorActionPreference = 'Stop'
$repository = Split-Path -Parent $PSScriptRoot
$output = [IO.Path]::GetFullPath($OutputDir)
New-Item -ItemType Directory -Force $output | Out-Null
$numericVersion = [Version]$Version
$assetVersion = $Version
$fileVersion = $Version
if ($numericVersion.Build -lt 0) {
    $assetVersion = "$Version-$Build"
    $fileVersion = "$Version.0.$Build"
}
$name = "InkLeaf-$assetVersion-windows-x64.zip"
$destination = Join-Path $output $name
if (Test-Path $destination) { throw "Output already exists: $destination" }
$temporary = Join-Path $output ('.pack-' + [guid]::NewGuid().ToString('N'))
$stage = if ($TestBuild) { $output } else { Join-Path $temporary 'portable' }
if ($TestBuild -and (Get-ChildItem -LiteralPath $stage -Force | Select-Object -First 1)) {
    throw "Choose an empty directory for the native test build: $stage"
}
New-Item -ItemType Directory -Force $stage | Out-Null
try {
    $configuration = if ($TestBuild) { 'Debug' } else { 'Release' }
    & dotnet build (Join-Path $PSScriptRoot 'InkLeaf.csproj') --configuration $configuration --output $stage "-p:Version=$Version" "-p:FileVersion=$fileVersion" "-p:InformationalVersion=$assetVersion" "-p:IncludeSourceRevisionInInformationalVersion=false"
    if ($LASTEXITCODE -ne 0) { throw "dotnet build failed: $LASTEXITCODE" }
    $assets = Join-Path $stage 'assets'
    New-Item -ItemType Directory -Force (Join-Path $assets 'Windows') | Out-Null
    & python -B (Join-Path $repository 'Scripts/runtime_assets.py') --copy $assets
    if ($LASTEXITCODE -ne 0) { throw "Staging editor assets failed: $LASTEXITCODE" }
    # Only the runtime assemblies and license are needed in the portable ZIP.
    Get-ChildItem -LiteralPath $stage -Filter 'Microsoft.Web.WebView2.*.xml' -File | Remove-Item
    Copy-Item (Join-Path $PSScriptRoot 'bridge.js') (Join-Path $assets 'Windows')
    Copy-Item (Join-Path $PSScriptRoot '快速上手.md') (Join-Path $assets 'Windows')
    Copy-Item (Join-Path $PSScriptRoot '使用说明.txt') $stage
    foreach ($notice in @('LICENSE','NOTICE')) { Copy-Item (Join-Path $repository $notice) $stage }
    # Keep the editor on its own origin; the read-only assets host is the sole source of scripts.
    $utf8 = [Text.UTF8Encoding]::new($false)
    Get-ChildItem (Join-Path $assets 'Web') -File -Recurse | Where-Object { $_.Extension -in @('.html','.js','.css') } | ForEach-Object {
        $source = [IO.File]::ReadAllText($_.FullName)
        $source = $source.Replace('inkui://bundle','https://assets.inkleaf.invalid')
        if ($_.Name -eq 'index.html') {
            $source = $source.Replace('inkui:','https://assets.inkleaf.invalid').Replace('inkdoc:',"'self'")
            $source = $source.Replace('<title>','<script src="https://assets.inkleaf.invalid/Windows/bridge.js"></script><title>')
        }
        $source = $source.Replace('⌘O','Ctrl+O').Replace('⌘ 增减','Ctrl 增减')
        [IO.File]::WriteAllText($_.FullName,$source,$utf8)
    }
    foreach ($relative in @('InkLeaf.exe','InkLeaf.Update.exe','LICENSE','NOTICE','WebView2Loader.dll','Microsoft.Web.WebView2.Core.dll','Microsoft.Web.WebView2.WinForms.dll','assets/Web/index.html','assets/Vendor/vditor/dist/index.min.js')) {
        if (!(Test-Path (Join-Path $stage $relative))) { throw "Missing artifact: $relative" }
    }
    if ($TestBuild) { return }
    # The updater replaces only files listed in the installed package manifest.
    $manifest = @(Get-ChildItem $stage -File -Recurse | Sort-Object FullName | ForEach-Object {
        $relative = $_.FullName.Substring($stage.Length + 1).Replace('\','/')
        (Get-FileHash -LiteralPath $_.FullName -Algorithm SHA256).Hash.ToLowerInvariant() + '  ' + $relative
    })
    [IO.File]::WriteAllLines((Join-Path $stage 'InkLeaf.files'), [string[]]$manifest, $utf8)
    Add-Type -AssemblyName System.IO.Compression.FileSystem
    $zip = Join-Path $temporary $name
    [IO.Compression.ZipFile]::CreateFromDirectory($stage,$zip,[IO.Compression.CompressionLevel]::Optimal,$false,[Text.Encoding]::UTF8)
    [IO.File]::Move($zip,$destination)
    Get-FileHash $destination -Algorithm SHA256
} finally {
    if (Test-Path $temporary) { Remove-Item -Recurse -Force $temporary }
}
