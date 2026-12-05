[CmdletBinding()]
param([Parameter(Mandatory)][string]$ZipPath)
$ErrorActionPreference = 'Stop'
$zip = (Resolve-Path -LiteralPath $ZipPath).Path
if ($PSVersionTable.PSEdition -eq 'Core') {
    # Exercise the same .NET Framework 4.8 runtime used by the packaged program.
    & "$env:SystemRoot\System32\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -NonInteractive -ExecutionPolicy Bypass -File $PSCommandPath -ZipPath $zip
    exit $LASTEXITCODE
}
if ([IO.Path]::GetFileName($zip) -notmatch '^InkLeaf-(\d+\.\d+\.\d+)-windows-x64\.zip$') {throw 'Expected a final three-part release version'}
$version=$Matches[1]
$scratch=Join-Path ([IO.Path]::GetTempPath()) ('InkLeaf-updater-'+[guid]::NewGuid().ToString('N'))
$installed=Join-Path $scratch '轻页 portable'
$cache=Join-Path $scratch 'download'
$inspect=Join-Path $scratch 'inspection'
$utf8=New-Object Text.UTF8Encoding($false)
function Hash([string]$path) { (Get-FileHash -LiteralPath $path -Algorithm SHA256).Hash.ToLowerInvariant() }
function Wait-Until([scriptblock]$check,[string]$message) {
    for($i=0;$i -lt 160;$i++) { $answer=& $check; if($answer){return $answer}; Start-Sleep -Milliseconds 250 }
    throw $message
}
function Manifest([string]$directory) {
    $lines=@(Get-ChildItem -LiteralPath $directory -File -Recurse | Where-Object { $_.Name -ne 'InkLeaf.files' } | ForEach-Object {
        (Hash $_.FullName) + '  ' + $_.FullName.Substring($directory.Length+1).Replace('\','/')
    })
    [IO.File]::WriteAllLines((Join-Path $directory 'InkLeaf.files'),[string[]]$lines,$utf8)
}
function FakeEntry([string]$n) {
    $name="InkLeaf-$n-windows-x64.zip"
    @{tag_name="v$n";draft=$false;prerelease=$true;body="## 功能更新`n`n- 标签`n`n## 问题修复`n`n- 关闭`n`n## 首次安装`n- ignore";assets=@(
        @{name=$name;state='uploaded';size=42;digest=('sha256:'+('a'*64));browser_download_url="https://github.com/bigbrotherwei/InkLeaf/releases/download/v$n/$name"})}
}
try {
    Add-Type -AssemblyName System.IO.Compression.FileSystem
    New-Item -ItemType Directory -Path $installed,$cache,$inspect | Out-Null
    [IO.Compression.ZipFile]::ExtractToDirectory($zip,$installed)
    # Run inspection against separate assemblies, keeping the installation files unlocked.
    foreach($n in @('InkLeaf.Update.exe','InkLeaf.exe','Microsoft.Web.WebView2.Core.dll','Microsoft.Web.WebView2.WinForms.dll')) {
        Copy-Item (Join-Path $installed $n) $inspect
    }
    $helper=[Reflection.Assembly]::LoadFrom((Join-Path $inspect 'InkLeaf.Update.exe')).GetType('InkLeaf.Update.Install')
    $app=[Reflection.Assembly]::LoadFrom((Join-Path $inspect 'InkLeaf.exe')).GetType('InkLeaf.Windows.DesktopUpdater')
    # Windows PowerShell wraps pipeline strings in PSObject during reflection binding.
    # A typed harness also ensures each negative test fails for the intended reason.
    Add-Type -TypeDefinition @'
using System;
using System.IO;
using System.Reflection;
public static class InkLeafUpdateQA {
    const BindingFlags flags = BindingFlags.Static | BindingFlags.NonPublic;
    public static string[] Discover(Type app, string json, string version) {
        var offer=app.GetMethod("Newest",flags).Invoke(null,new object[]{json,Version.Parse(version)});
        if(offer==null) return new string[0];
        var fields=BindingFlags.Instance | BindingFlags.NonPublic;
        return new []{offer.GetType().GetField("Version",fields).GetValue(offer).ToString(),
                      (string)offer.GetType().GetField("Notes",fields).GetValue(offer)};
    }
    public static bool Reject(Type helper, string root, string zip, string digest, string version, bool restartFailure) {
        Action launch=delegate { throw new IOException("InjectedRestartFailure"); };
        try { helper.GetMethod("ReplaceFiles",flags).Invoke(null,new object[]{root,zip,digest,version,launch}); }
        catch(TargetInvocationException e) {
            return restartFailure ? e.InnerException.Message=="InjectedRestartFailure" : e.InnerException.Message.Contains("SHA-256");
        }
        return false;
    }
}
'@
    $draft=FakeEntry '3.0.0'; $draft.draft=$true
    $wrong=FakeEntry '4.0.0'; $wrong.assets[0].browser_download_url='https://example.org/other.zip'
    $corrupt=FakeEntry '5.0.0'; $corrupt.assets[0].digest='sha256:invalid'
    $entries=@((FakeEntry '1.10.0'),(FakeEntry '1.9.2'),$draft,$wrong,$corrupt)
    $catalog=ConvertTo-Json -InputObject $entries -Depth 6
    $offer=[InkLeafUpdateQA]::Discover($app,$catalog,'1.9.10')
    if ($offer.Count -ne 2 -or $offer[0] -ne '1.10.0') {throw 'Release selection or semantic version order failed'}
    $notes=$offer[1]
    if ($notes -notmatch '功能更新' -or $notes -notmatch '问题修复' -or $notes -match 'ignore') {throw 'Grouped update notes missing'}
    if ([InkLeafUpdateQA]::Discover($app,$catalog,'1.10.0').Length -ne 0) {throw 'Offered same version or an unofficial download'}
    Write-Host 'PASS official release discovery, prerelease, version comparison and grouped notes'

    $exe=Join-Path $installed 'InkLeaf.exe'
    Remove-Item -LiteralPath $exe
    $oldSource=Join-Path $scratch 'old.cs'
    [IO.File]::WriteAllText($oldSource,@'
using System.Reflection;
using System.Threading;
using System.IO;
[assembly: AssemblyVersion("0.0.1.0")]
[assembly: AssemblyInformationalVersion("0.0.1")]
internal class Old {
    static void Main(string[] args) { while (!File.Exists(args[0])) Thread.Sleep(50); }
}
'@,$utf8)
    & "$env:SystemRoot\Microsoft.NET\Framework64\v4.0.30319\csc.exe" /nologo /target:winexe "/out:$exe" $oldSource
    if($LASTEXITCODE -ne 0){throw 'Failed to build old host fixture'}
    $previous=Join-Path $installed 'obsolete-distribution.txt'
    [IO.File]::WriteAllText($previous,'shipped only in old version')
    Manifest $installed
    $md=Join-Path $installed '海岸 路线.md'
    $other=Join-Path $scratch '第二份 记录.md'
    [IO.File]::WriteAllText($md,'# personal note',$utf8)
    [IO.File]::WriteAllText($other,'# second note',$utf8)
    $personalHash=Hash $md; $oldHash=Hash $exe; $manifestHash=Hash (Join-Path $installed 'InkLeaf.files')
    $sha=Hash $zip
    foreach($attempt in @('bad digest','launch failure')) {
        $digest=if($attempt -eq 'bad digest'){'0'*64}else{$sha}
        $caught=[InkLeafUpdateQA]::Reject($helper,$installed,$zip,$digest,$version,($attempt -eq 'launch failure'))
        if (!$caught -or (Hash $md) -ne $personalHash -or (Hash $exe) -ne $oldHash -or (Hash (Join-Path $installed 'InkLeaf.files')) -ne $manifestHash -or !(Test-Path $previous)) {throw "Failed rollback or digest protection: $attempt"}
    }
    Write-Host 'PASS bad downloads and failed installs preserve the previous program, manifest and personal notes'

    $signal=Join-Path $scratch 'quit.signal'
    $oldApp=Start-Process -FilePath $exe -ArgumentList ('"'+$signal+'"') -PassThru
    Copy-Item (Join-Path $installed 'InkLeaf.Update.exe') $cache
    Copy-Item $zip (Join-Path $cache 'update.zip')
    $request=@{Parent=$oldApp.Id;Directory=$installed;Digest=$sha;Version=$version;Documents=@($md,$other)} | ConvertTo-Json
    [IO.File]::WriteAllText((Join-Path $cache 'request.json'),$request,$utf8)
    $installer=Start-Process (Join-Path $cache 'InkLeaf.Update.exe') -PassThru
    Start-Sleep -Milliseconds 700
    if($installer.HasExited -or $oldApp.HasExited){throw 'The helper did not wait for the original process'}
    [IO.File]::WriteAllText($signal,'quit')
    if(!$installer.WaitForExit(45000) -or $installer.ExitCode -ne 0){throw 'The packaged update helper failed to finish'}
    if((Hash $md) -ne $personalHash -or (Test-Path $previous) -or (Test-Path (Join-Path $cache 'update.zip'))){throw 'User files, obsolete files, or download cleanup incorrect'}
    if([Diagnostics.FileVersionInfo]::GetVersionInfo($exe).ProductVersion -ne $version){throw 'Portable executable did not update in place'}
    $running=Wait-Until {
        $records=Get-CimInstance Win32_Process -Filter "Name='InkLeaf.exe'" | Where-Object {$_.ExecutablePath -eq $exe -and $_.CommandLine.Contains($md) -and $_.CommandLine.Contains($other)}
        foreach($p in $records){if((Get-Process -Id $p.ProcessId -ErrorAction SilentlyContinue).MainWindowHandle -ne 0){return $p.ProcessId}}
    } 'New editor did not open the original document paths'
    Write-Host "PASS replaced the portable installation in place, preserved personal Markdown and restarted $version with two documents"
} finally {
    if($installer -and !$installer.HasExited){$installer.Kill()}
    if($oldApp -and !$oldApp.HasExited){$oldApp.Kill()}
    if($installed -and (Test-Path $installed)){
        Get-CimInstance Win32_Process -Filter "Name='InkLeaf.exe'" | Where-Object {$_.ExecutablePath -eq (Join-Path $installed 'InkLeaf.exe')} | ForEach-Object {Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue}
    }
    # Assemblies loaded for reflection stay locked until this verification process exits.
    foreach($directory in @($installed,$cache)){if(Test-Path $directory){Remove-Item -LiteralPath $directory -Recurse -Force -ErrorAction SilentlyContinue}}
}
