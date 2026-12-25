param(
    [switch]$NoDim,
    [ValidateRange(0, 100)]
    [int]$TargetBrightness = 0,
    [int]$ParentPid = 0,
    [string]$HintBase64 = '',
    [string]$StopFile = ''
)

$ErrorActionPreference = 'Stop'

$nativeSource = @'
using System;
using System.Runtime.InteropServices;

public static class YuyuLowPowerBlackoutNative {
    public const uint ES_SYSTEM_REQUIRED = 0x00000001;
    public const uint ES_DISPLAY_REQUIRED = 0x00000002;
    public const uint ES_CONTINUOUS = 0x80000000;

    [DllImport("kernel32.dll", SetLastError = true)]
    public static extern uint SetThreadExecutionState(uint esFlags);

    [DllImport("user32.dll", SetLastError = true)]
    private static extern bool SetProcessDpiAwarenessContext(IntPtr value);

    public static void EnablePerMonitorDpi() {
        try {
            SetProcessDpiAwarenessContext(new IntPtr(-4));
        } catch {
        }
    }
}
'@

Add-Type -TypeDefinition $nativeSource -Language CSharp
[YuyuLowPowerBlackoutNative]::EnablePerMonitorDpi()

Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
Add-Type -AssemblyName System.Threading

$createdNew = $false
$mutex = [System.Threading.Mutex]::new($true, 'Local\YuyuBlackoutKeepAwake', [ref]$createdNew)
if (-not $createdNew) {
    $mutex.Dispose()
    exit 0
}

$originalBrightness = $null
$forms = New-Object System.Collections.Generic.List[System.Windows.Forms.Form]
$timers = New-Object System.Collections.Generic.List[System.Windows.Forms.Timer]
$script:cursorHidden = $false
$script:exiting = $false

function Get-InternalBrightness {
    try {
        $item = Get-CimInstance -Namespace root/wmi -ClassName WmiMonitorBrightness -ErrorAction Stop | Select-Object -First 1
        if ($null -ne $item -and $null -ne $item.CurrentBrightness) {
            return [int]$item.CurrentBrightness
        }
    } catch {
    }
    return $null
}

function Set-InternalBrightness([int]$Level) {
    try {
        $methods = Get-CimInstance -Namespace root/wmi -ClassName WmiMonitorBrightnessMethods -ErrorAction Stop
        foreach ($m in $methods) {
            Invoke-CimMethod -InputObject $m -MethodName WmiSetBrightness -Arguments @{ Timeout = [uint32]0; Brightness = [byte]$Level } -ErrorAction Stop | Out-Null
        }
        return $true
    } catch {
        return $false
    }
}

function Request-Exit {
    if ($script:exiting) { return }
    $script:exiting = $true
    foreach ($t in $timers) {
        try { $t.Stop(); $t.Dispose() } catch {}
    }
    foreach ($f in $forms) {
        try { if (-not $f.IsDisposed) { $f.Close() } } catch {}
    }
    [System.Windows.Forms.Application]::ExitThread()
}

try {
    [void][YuyuLowPowerBlackoutNative]::SetThreadExecutionState(
        [YuyuLowPowerBlackoutNative]::ES_CONTINUOUS -bor
        [YuyuLowPowerBlackoutNative]::ES_SYSTEM_REQUIRED -bor
        [YuyuLowPowerBlackoutNative]::ES_DISPLAY_REQUIRED
    )

    if (-not $NoDim) {
        $originalBrightness = Get-InternalBrightness
        if ($null -ne $originalBrightness) {
            [void](Set-InternalBrightness $TargetBrightness)
        }
    }

    $screens = [System.Windows.Forms.Screen]::AllScreens
    $first = $true
    foreach ($scr in $screens) {
        $form = New-Object System.Windows.Forms.Form
        $form.FormBorderStyle = [System.Windows.Forms.FormBorderStyle]::None
        $form.StartPosition = [System.Windows.Forms.FormStartPosition]::Manual
        $form.Bounds = $scr.Bounds
        $form.BackColor = [System.Drawing.Color]::Black
        $form.TopMost = $true
        $form.ShowInTaskbar = $false
        $form.KeyPreview = $true

        if ($first) {
            $first = $false
            $hintText = 'Yuyu Blackout Active - Press Esc / Space / Double-Click to wake'
            if ($HintBase64) {
                try {
                    $hintText = [System.Text.Encoding]::UTF8.GetString([System.Convert]::FromBase64String($HintBase64))
                } catch {}
            }
            $hint = New-Object System.Windows.Forms.Label
            $hint.Text = $hintText
            $hint.ForeColor = [System.Drawing.Color]::FromArgb(72, 72, 78)
            $hint.BackColor = [System.Drawing.Color]::Black
            $hint.Font = New-Object System.Drawing.Font("Microsoft YaHei UI", 11)
            $hint.AutoSize = $true
            $hint.Location = New-Object System.Drawing.Point(24, 20)
            $form.Controls.Add($hint)

            $fadeTimer = New-Object System.Windows.Forms.Timer
            $fadeTimer.Interval = 5000
            $fadeTimer.Add_Tick({
                try { $hint.Visible = $false } catch {}
                try { $fadeTimer.Stop() } catch {}
            }.GetNewClosure())
            $timers.Add($fadeTimer)
            $fadeTimer.Start()
        }

        $form.Add_KeyDown({
            param($s, $e)
            if ($e.KeyCode -eq [System.Windows.Forms.Keys]::Escape -or
                $e.KeyCode -eq [System.Windows.Forms.Keys]::Space -or
                $e.KeyCode -eq [System.Windows.Forms.Keys]::Enter) {
                Request-Exit
            }
        })
        $form.Add_DoubleClick({ Request-Exit })
        $form.Add_FormClosed({ Request-Exit })
        $forms.Add($form)
    }

    $keepAliveTimer = New-Object System.Windows.Forms.Timer
    $keepAliveTimer.Interval = 500
    $keepAliveTimer.Add_Tick({
        [void][YuyuLowPowerBlackoutNative]::SetThreadExecutionState(
            [YuyuLowPowerBlackoutNative]::ES_CONTINUOUS -bor
            [YuyuLowPowerBlackoutNative]::ES_SYSTEM_REQUIRED -bor
            [YuyuLowPowerBlackoutNative]::ES_DISPLAY_REQUIRED
        )
        if ($StopFile -and (Test-Path -LiteralPath $StopFile)) {
            Request-Exit
            return
        }
        if ($ParentPid -gt 0) {
            try {
                [void][System.Diagnostics.Process]::GetProcessById($ParentPid)
            } catch {
                Request-Exit
            }
        }
    })
    $timers.Add($keepAliveTimer)
    $keepAliveTimer.Start()

    try {
        [System.Windows.Forms.Cursor]::Hide()
        $script:cursorHidden = $true
    } catch {}

    foreach ($f in $forms) {
        $f.Show()
    }
    if ($forms.Count -gt 0) {
        $forms[0].Activate()
        [System.Windows.Forms.Application]::Run($forms[0])
    }
} finally {
    if ($script:cursorHidden) {
        try { [System.Windows.Forms.Cursor]::Show() } catch {}
    }
    if ($null -ne $originalBrightness) {
        [void](Set-InternalBrightness $originalBrightness)
    }
    try {
        [void][YuyuLowPowerBlackoutNative]::SetThreadExecutionState([YuyuLowPowerBlackoutNative]::ES_CONTINUOUS)
    } catch {}
    foreach ($t in $timers) {
        try { $t.Stop(); $t.Dispose() } catch {}
    }
    foreach ($f in $forms) {
        try { if (-not $f.IsDisposed) { $f.Dispose() } } catch {}
    }
    try {
        $mutex.ReleaseMutex()
    } catch {}
    $mutex.Dispose()
}
