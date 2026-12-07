[CmdletBinding()]
param([Parameter(Mandatory)][string]$ZipPath,[switch]$FrameworkChild)
$ErrorActionPreference = 'Stop'
$zip = (Resolve-Path -LiteralPath $ZipPath).Path
if (!$FrameworkChild) {
    # Exercise the same .NET Framework 4.8 runtime used by the packaged program.
    & "$env:SystemRoot\System32\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -NonInteractive -ExecutionPolicy Bypass -File $PSCommandPath -ZipPath $zip -FrameworkChild
    exit $LASTEXITCODE
}
if ([IO.Path]::GetFileName($zip) -notmatch '^InkLeaf-(\d+\.\d+\.\d+)-windows-x64\.zip$') {throw 'Expected a final three-part release version'}
$version=$Matches[1]
$scratch=Join-Path ([IO.Path]::GetTempPath()) ('InkLeaf-updater-'+[guid]::NewGuid().ToString('N'))
$installed=Join-Path $scratch '轻页 portable'
$sessionId=[guid]::NewGuid().ToString('N')
$cache=Join-Path ([Environment]::GetFolderPath('LocalApplicationData')) ("InkLeaf\Updates\" + $sessionId)
$inspect=Join-Path $scratch 'inspection'
$utf8=New-Object Text.UTF8Encoding($false)
[Console]::OutputEncoding=$utf8
function Hash([string]$path) { (Get-FileHash -LiteralPath $path -Algorithm SHA256).Hash.ToLowerInvariant() }
function Wait-Until([scriptblock]$check,[string]$message) {
    $deadline=[DateTime]::UtcNow.AddSeconds(45)
    while([DateTime]::UtcNow -lt $deadline) { $answer=& $check; if($answer){return $answer}; Start-Sleep -Milliseconds 250 }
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
    public static string LegacyArguments(Type helper, string[] files) {
        return (string)helper.GetMethod("RestartArguments",flags).Invoke(null,new object[]{files});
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

    $third=Join-Path $scratch '纸船 第三份.md'
    $missing=Join-Path $scratch '更新期间移走.md'
    [IO.File]::WriteAllText($third,'# Paper boat',$utf8)
    [IO.File]::WriteAllText($missing,'# Temporary',$utf8)
    Add-Type -Path (Join-Path $PSScriptRoot 'windows-update-session.cs') -ReferencedAssemblies System,System.Drawing,System.Windows.Forms
    $shell="$env:SystemRoot\System32\WindowsPowerShell\v1.0\powershell.exe"
    $savedDraft=Join-Path $scratch '更新中另存的 草稿.md'
    $responder=Start-Process -FilePath $shell -PassThru -ArgumentList @(
        '-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-File',('"'+(Join-Path $PSScriptRoot 'windows-save-dialog.ps1')+'"'),
        '-ProcessId',$PID,'-InitialName','未命名.md','-ChosenName',('"'+$savedDraft+'"'))
    [UpdateSessionProbe]::Run($app,$cache,$md,$other,$third,$missing)
    if(!$responder.WaitForExit(20000) -or $responder.ExitCode -ne 0 -or
        [IO.File]::ReadAllText($savedDraft) -ne '# Saved during update review') {throw 'Draft was not saved by native update review'}
    $snapshotPath=Join-Path $cache 'workspace.json'
    $state=Get-Content -Raw -Encoding UTF8 -LiteralPath $snapshotPath | ConvertFrom-Json
    if ($state.Windows.Count -ne 2 -or $state.Windows[0].Documents.Count -ne 2 -or
        $state.Windows[0].Documents[0] -ne $md -or $state.Windows[0].Documents[1] -ne $other -or
        $state.Windows[0].Selected -ne $md -or $state.Windows[1].Selected -ne $third -or
        $state.ActiveWindow -ne 0 -or $state.Windows[1].Documents[1] -ne $savedDraft) {throw 'Incorrect captured window groups or selection'}
    Remove-Item -LiteralPath $missing
    $signal=Join-Path $scratch 'quit.signal'
    $oldApp=Start-Process -FilePath $exe -ArgumentList ('"'+$signal+'"') -PassThru
    Copy-Item (Join-Path $installed 'InkLeaf.Update.exe') $cache
    Copy-Item $zip (Join-Path $cache 'update.zip')
    $request=@{Parent=$oldApp.Id;Directory=$installed;Digest=$sha;Version=$version;WorkspaceId=$sessionId} | ConvertTo-Json
    [IO.File]::WriteAllText((Join-Path $cache 'request.json'),$request,$utf8)
    $installer=Start-Process (Join-Path $cache 'InkLeaf.Update.exe') -PassThru
    Start-Sleep -Milliseconds 700
    if($installer.HasExited -or $oldApp.HasExited){throw 'The helper did not wait for the original process'}
    [IO.File]::WriteAllText($signal,'quit')
    if(!$installer.WaitForExit(45000) -or $installer.ExitCode -ne 0){throw 'The packaged update helper failed to finish'}
    if((Hash $md) -ne $personalHash -or (Test-Path $previous) -or (Test-Path (Join-Path $cache 'update.zip'))){throw 'User files, obsolete files, or download cleanup incorrect'}
    if([Diagnostics.FileVersionInfo]::GetVersionInfo($exe).ProductVersion -ne $version){throw 'Portable executable did not update in place'}
    $running=Wait-Until {
        $records=Get-CimInstance Win32_Process -Filter "Name='InkLeaf.exe'" | Where-Object {$_.ExecutablePath -eq $exe}
        foreach($p in $records){if((Get-Process -Id $p.ProcessId -ErrorAction SilentlyContinue).MainWindowHandle -ne 0){return $p.ProcessId}}
    } 'Updated editor did not start'
    $probe=Join-Path $PSScriptRoot 'windows-workspace.ps1'
    $groups=Wait-Until {
        $data=& $shell -NoProfile -NonInteractive -ExecutionPolicy Bypass -File $probe -ProcessId $running -Action tabs
        if($LASTEXITCODE -eq 0 -and $data){
            $parsed=ConvertFrom-Json -InputObject $data
            $tabs=@($parsed)
            if ($script:lastTabReport -ne $data) { Write-Host "Native tabs [$($tabs.Length)]: $data"; $script:lastTabReport=$data }
            if ($tabs.Count -eq 2 -and @($tabs | Where-Object {$_.title.StartsWith([IO.Path]::GetFileName($md)) -and $_.count -eq 2 -and $_.selected -eq 0 -and $_.active}).Count -eq 1 -and
                @($tabs | Where-Object {$_.title.StartsWith([IO.Path]::GetFileName($third)) -and $_.count -eq 2 -and $_.selected -eq 1}).Count -eq 1){return $tabs}
        }
    } 'Native windows, selected documents or tab counts did not match the pre-update workspace'
    if (Test-Path $snapshotPath) {throw 'Consumed update workspace was retained'}
    Write-Host "PASS captured native windows, replaced the portable installation and reopened four documents in their original windows, including the draft saved during review. Original active window and tabs restored, missing file skipped"

    Stop-Process -Id $running -Force
    Wait-Until {!(Get-Process -Id $running -ErrorAction SilentlyContinue)} 'Updated editor did not exit'
    $ordinary=Start-Process -FilePath $exe -PassThru
    $null=Wait-Until {
        if ($ordinary.HasExited) {throw 'Ordinary launch exited early'}
        $data=& $shell -NoProfile -NonInteractive -ExecutionPolicy Bypass -File $probe -ProcessId $ordinary.Id -Action tabs
        if($LASTEXITCODE -eq 0 -and $data){
            $parsed=ConvertFrom-Json -InputObject $data
            $tabs=@($parsed)
            if ($script:lastTabReport -ne $data) { Write-Host "Native tabs [$($tabs.Length)]: $data"; $script:lastTabReport=$data }
            return ($tabs.Count -eq 1 -and $tabs[0].count -eq 1 -and $tabs[0].title.StartsWith('未命名'))
        }
    } 'Ordinary launch unexpectedly restored the last update session'
    Write-Host 'PASS normal startup does not repeat update restoration'

    Stop-Process -Id $ordinary.Id -Force
    $ordinary.WaitForExit(15000) | Out-Null
    $legacyArgs=[InkLeafUpdateQA]::LegacyArguments($helper,[string[]]@($md,$missing,$other))
    $legacy=Start-Process -FilePath $exe -ArgumentList $legacyArgs -PassThru
    $null=Wait-Until {
        if ($legacy.HasExited) {throw 'Legacy restart exited early'}
        $data=& $shell -NoProfile -NonInteractive -ExecutionPolicy Bypass -File $probe -ProcessId $legacy.Id -Action tabs
        if($LASTEXITCODE -eq 0 -and $data){
            $parsed=ConvertFrom-Json -InputObject $data
            $tabs=@($parsed)
            if ($script:lastTabReport -ne $data) { Write-Host "Native tabs [$($tabs.Length)]: $data"; $script:lastTabReport=$data }
            return ($tabs.Count -eq 1 -and $tabs[0].count -eq 2 -and $tabs[0].title.StartsWith([IO.Path]::GetFileName($other)))
        }
    } 'Editor did not accept a previous release restart arguments'
    Write-Host 'PASS 1.1.7-style restart opens both original named files in one window'

} finally {
    if($responder -and !$responder.HasExited){$responder.Kill()}
    if($installer -and !$installer.HasExited){$installer.Kill()}
    if($oldApp -and !$oldApp.HasExited){$oldApp.Kill()}
    if($installed -and (Test-Path $installed)){
        Get-CimInstance Win32_Process -Filter "Name='InkLeaf.exe'" | Where-Object {$_.ExecutablePath -eq (Join-Path $installed 'InkLeaf.exe')} | ForEach-Object {Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue}
    }
    # Assemblies loaded for reflection stay locked until this verification process exits.
    foreach($directory in @($installed,$cache)){if(Test-Path $directory){Remove-Item -LiteralPath $directory -Recurse -Force -ErrorAction SilentlyContinue}}
}
