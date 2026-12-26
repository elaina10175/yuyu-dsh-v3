<#
.SYNOPSIS
  在完全隔离的 DSH_HOME 沙盒目录中安装并启动羽羽（@yvyv/dsh-plugin-yuyu）做实机测试，绝不触碰现役 ~/.dsh。
.EXAMPLE
  .\scripts\launch-dsh-sandbox.ps1
  .\scripts\launch-dsh-sandbox.ps1 -Reset
  .\scripts\launch-dsh-sandbox.ps1 -Tarball .\artifacts\yvyv-dsh-plugin-yuyu-5.0.0.tgz -SkipLaunch
#>
[CmdletBinding()]
param(
  [string]$SandboxHome = (Join-Path $env:LOCALAPPDATA 'yuyu-dsh-sandbox'),
  [string]$Tarball = '',
  [switch]$Reset,
  [switch]$SkipPack,
  [switch]$SkipLaunch
)

$ErrorActionPreference = 'Stop'
$projectRoot = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$liveHomePath = [System.IO.Path]::GetFullPath((Join-Path $env:USERPROFILE '.dsh')).TrimEnd('\')
$resolvedSandbox = [System.IO.Path]::GetFullPath($SandboxHome).TrimEnd('\')
$sandboxRoot = [System.IO.Path]::GetPathRoot($resolvedSandbox).TrimEnd('\')

# 硬红线：禁止把沙盒指向磁盘根目录、现役 .dsh 目录、其子目录或其父目录
if (-not $resolvedSandbox -or $resolvedSandbox.Equals($sandboxRoot, [System.StringComparison]::OrdinalIgnoreCase)) {
  throw "安全拦截：SandboxHome 不能指向磁盘根目录：$SandboxHome"
}
if ($resolvedSandbox.Equals($liveHomePath, [System.StringComparison]::OrdinalIgnoreCase) -or
    $resolvedSandbox.StartsWith($liveHomePath + '\', [System.StringComparison]::OrdinalIgnoreCase) -or
    $liveHomePath.StartsWith($resolvedSandbox + '\', [System.StringComparison]::OrdinalIgnoreCase)) {
  throw "安全拦截：SandboxHome 不能指向现役 DSH 目录（$liveHomePath）或其父/子目录：$resolvedSandbox"
}
if ($resolvedSandbox.ToLowerInvariant().EndsWith('\.dsh')) {
  throw "安全拦截：请使用独立沙盒路径，不能以 .dsh 结尾：$resolvedSandbox"
}

$dshAppDir = Join-Path $env:LOCALAPPDATA 'Programs\DeepSeek Harness'
$dshExe = Join-Path $dshAppDir 'DeepSeek Harness.exe'
$dshCli = Join-Path $dshAppDir 'resources\runtime\cli\bin\dsh.cmd'
$pnpmCjs = Join-Path $dshAppDir 'resources\runtime\primary-runtime\dependencies\pnpm\bin\pnpm.cjs'

if (-not (Test-Path -LiteralPath $dshExe) -or -not (Test-Path -LiteralPath $dshCli)) {
  throw "未找到本机 DeepSeek Harness 客户端或 CLI：$dshAppDir"
}

$markerFile = Join-Path $resolvedSandbox '.yuyu-sandbox-marker'
if ($Reset -and (Test-Path -LiteralPath $resolvedSandbox)) {
  $hasMarker = (Test-Path -LiteralPath $markerFile) -or (Test-Path -LiteralPath (Join-Path $resolvedSandbox '.install-cache'))
  $isEmpty = -not (Get-ChildItem -LiteralPath $resolvedSandbox -Force -ErrorAction SilentlyContinue | Select-Object -First 1)
  if (-not $hasMarker -and -not $isEmpty) {
    throw "安全拦截：目标目录不包含沙盒标记（.yuyu-sandbox-marker）且非空，拒绝执行 -Reset 递归删除：$resolvedSandbox"
  }
  Write-Host "[sandbox] 清理旧沙盒目录：$resolvedSandbox" -ForegroundColor Yellow
  Remove-Item -LiteralPath $resolvedSandbox -Recurse -Force
}
New-Item -ItemType Directory -Force -Path $resolvedSandbox | Out-Null
[System.IO.File]::WriteAllText($markerFile, "yuyu-dsh-sandbox`n", (New-Object System.Text.UTF8Encoding($false)))

# 1. 定位或打包当前工作区 tarball
$pkg = Get-Content (Join-Path $projectRoot 'package.json') -Raw -Encoding UTF8 | ConvertFrom-Json
if (-not $Tarball) {
  $Tarball = Join-Path $projectRoot ("artifacts\yvyv-dsh-plugin-yuyu-{0}.tgz" -f $pkg.version)
}
if (-not $SkipPack) {
  Write-Host "[sandbox] 正在打包 @yvyv/dsh-plugin-yuyu@$($pkg.version)..." -ForegroundColor Cyan
  Push-Location $projectRoot
  try {
    if (Test-Path $pnpmCjs) {
      node $pnpmCjs pack --pack-destination artifacts | Out-Host
    } else {
      npm pack --pack-destination artifacts --no-update-notifier | Out-Host
    }
    if ($LASTEXITCODE -ne 0) { throw "打包失败（exit=$LASTEXITCODE）" }
  } finally {
    Pop-Location
  }
}
$resolvedTarball = (Resolve-Path $Tarball).Path
$tarballHash = (Get-FileHash $resolvedTarball -Algorithm SHA256).Hash.Substring(0, 8).ToLowerInvariant()

# 1.5 如果旧沙盒 DSH 仍在运行（仅匹配当前沙盒路径，绝不触碰现役 ~/.dsh），先优雅退出以释放文件锁
$sandboxProcs = Get-CimInstance Win32_Process -ErrorAction SilentlyContinue | Where-Object {
  $_.Name -ieq 'DeepSeek Harness.exe' -and $_.CommandLine -and
  $_.CommandLine.IndexOf($resolvedSandbox, [System.StringComparison]::OrdinalIgnoreCase) -ge 0
}
if ($sandboxProcs) {
  Write-Host "[sandbox] 检测到旧沙盒 DSH 仍在运行（$($sandboxProcs.Count) 个进程），正在关闭以刷新插件..." -ForegroundColor Yellow
  foreach ($p in $sandboxProcs) {
    Stop-Process -Id $p.ProcessId -Force -ErrorAction SilentlyContinue
  }
  Start-Sleep -Seconds 2
}

# 用带内容哈希的缓存副本作为 file: 安装源，彻底避开 pnpm 对同名同版本 .tgz 的锁文件缓存复用
$cacheDir = Join-Path $resolvedSandbox '.install-cache'
New-Item -ItemType Directory -Force -Path $cacheDir | Out-Null
$cachedTarball = Join-Path $cacheDir ("yuyu-{0}-{1}.tgz" -f $pkg.version, $tarballHash)
Copy-Item -LiteralPath $resolvedTarball -Destination $cachedTarball -Force
$tarballUrl = 'file:' + ($cachedTarball -replace '\\', '/')
Write-Host "[sandbox] 使用安装包：$resolvedTarball (sha256:$tarballHash)" -ForegroundColor Green

# 2. 首次初始化隔离沙盒的 desktop profile（与 DSH Desktop 首次启动生成的 3 个文件完全一致）
$desktopProfileDir = Join-Path $resolvedSandbox 'profiles\desktop'
New-Item -ItemType Directory -Force -Path $desktopProfileDir | Out-Null
$profilePkgPath = Join-Path $desktopProfileDir 'package.json'
if (-not (Test-Path $profilePkgPath)) {
  Write-Host "[sandbox] 首次初始化沙盒 desktop profile：$desktopProfileDir" -ForegroundColor Cyan
  $profilePkg = @'
{
  "name": "dsh-profile-desktop",
  "private": true,
  "dependencies": {},
  "dsh": {
    "profile": {
      "bundles": [
        "@deepseek-ai/dsh-base",
        "@deepseek-ai/dsh-web-app",
        "@deepseek-ai/dsh-desktop-host"
      ]
    }
  }
}
'@
  [System.IO.File]::WriteAllText($profilePkgPath, $profilePkg + "`n", (New-Object System.Text.UTF8Encoding($false)))
}
$profilePatchPath = Join-Path $desktopProfileDir 'cordis.patch.yml'
if (-not (Test-Path $profilePatchPath)) {
  $profilePatch = @'
# Your patch layer for this dsh profile, applied after every bundle layer:
# a top-level YAML array of loader patch entries (id-targeted config
# overrides, disables, and insert lists; `!!js` expressions allowed).
[]
'@
  [System.IO.File]::WriteAllText($profilePatchPath, $profilePatch + "`n", (New-Object System.Text.UTF8Encoding($false)))
}
$profileWsPath = Join-Path $desktopProfileDir 'pnpm-workspace.yaml'
if (-not (Test-Path $profileWsPath)) {
  $profileWs = @'
packages:
  - .

nodeLinker: hoisted
autoInstallPeers: false
'@
  [System.IO.File]::WriteAllText($profileWsPath, $profileWs + "`n", (New-Object System.Text.UTF8Encoding($false)))
}

# 清理沙盒 profile 的 pnpm 锁文件与已解包模块，并先重置 package.json 中的旧本地 tarball 引用（保留 yuyu-v3 数据、venv 与 DSH 模型配置），确保同版本号新构建 100% 生效
$profileLock = Join-Path $desktopProfileDir 'pnpm-lock.yaml'
$profileModules = Join-Path $desktopProfileDir 'node_modules'
if (Test-Path $profileLock) { Remove-Item -Force $profileLock -ErrorAction SilentlyContinue }
if (Test-Path $profileModules) { Remove-Item -Recurse -Force $profileModules -ErrorAction SilentlyContinue }
if (Test-Path $profilePkgPath) {
  try {
    $pp = Get-Content $profilePkgPath -Raw -Encoding UTF8 | ConvertFrom-Json
    if ($pp.dependencies -and ($pp.dependencies.PSObject.Properties.Name -contains '@yvyv/dsh-plugin-yuyu')) {
      $pp.dependencies.PSObject.Properties.Remove('@yvyv/dsh-plugin-yuyu')
      [System.IO.File]::WriteAllText($profilePkgPath, ($pp | ConvertTo-Json -Depth 10) + "`n", (New-Object System.Text.UTF8Encoding($false)))
    }
  } catch {}
}

# 3. 在隔离 DSH_HOME 下安装插件（绝不触碰全局 $env:USERPROFILE\.dsh）
$prevDshHome = $env:DSH_HOME
$env:DSH_HOME = $resolvedSandbox
try {
  Write-Host "[sandbox] 在隔离 DSH_HOME=$resolvedSandbox 中安装插件..." -ForegroundColor Cyan
  & $dshCli plugin --profile desktop install $tarballUrl
  if ($LASTEXITCODE -ne 0) { throw "沙盒安装插件失败（exit=$LASTEXITCODE）" }
  Get-ChildItem $cacheDir -Filter 'yuyu-*.tgz' -ErrorAction SilentlyContinue | Where-Object { $_.FullName -ne $cachedTarball } | Remove-Item -Force -ErrorAction SilentlyContinue
  $installedClient = Join-Path $desktopProfileDir 'node_modules\@yvyv\dsh-plugin-yuyu\src\client\index.js'
  if (Test-Path $installedClient) {
    $installedSha = (Get-FileHash $installedClient -Algorithm SHA256).Hash.Substring(0, 8).ToLowerInvariant()
    Write-Host "[sandbox] ✓ 插件已更新到位（client sha256:$installedSha）" -ForegroundColor Green
  }

  if (-not $SkipLaunch) {
    $electronUserData = Join-Path $resolvedSandbox 'electron-user-data'
    New-Item -ItemType Directory -Force -Path $electronUserData | Out-Null
    Write-Host "[sandbox] 正在以独立 DSH_HOME 与独立 Electron userData 启动 DeepSeek Harness（不影响现役 .dsh）..." -ForegroundColor Green
    $psi = New-Object System.Diagnostics.ProcessStartInfo
    $psi.FileName = $dshExe
    $psi.Arguments = ('--user-data-dir="{0}"' -f $electronUserData)
    $psi.UseShellExecute = $false
    $psi.EnvironmentVariables['DSH_HOME'] = $resolvedSandbox
    [System.Diagnostics.Process]::Start($psi) | Out-Null
  } else {
    Write-Host "[sandbox] 已跳过启动（-SkipLaunch）。沙盒已准备就绪：$resolvedSandbox" -ForegroundColor Green
  }
} finally {
  $env:DSH_HOME = $prevDshHome
}
