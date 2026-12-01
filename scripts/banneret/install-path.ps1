    Write-Host "  Run ${bold}banneret$reset to get started in this window.`n"
    # Banneret Hub: new windows read the saved user PATH. It changes only on a yes, keeps its
    # registry kind so %VAR% entries stay as written, and gets the folder last.
    $key = [Microsoft.Win32.Registry]::CurrentUser.OpenSubKey('Environment')
    $saved = if ($key) { [string]$key.GetValue('Path', '', 'DoNotExpandEnvironmentNames') } else { '' }
    $present = ($saved -split ';' | ForEach-Object { [Environment]::ExpandEnvironmentVariables($_).TrimEnd('\', '/') }) -contains $binDir.TrimEnd('\', '/')
    if (-not $present) {
      $answer = ''
      if ([Environment]::UserInteractive -and -not [Console]::IsInputRedirected -and -not $env:CI) {
        # Under -NonInteractive, Read-Host throws; that is a no.
        try { $answer = Read-Host "  Add $binDir to the end of your user PATH (HKCU\Environment\Path)? [y/N]" } catch { $answer = '' }
      }
      if ($answer -match '^(y|yes)$') {
        $key = [Microsoft.Win32.Registry]::CurrentUser.CreateSubKey('Environment')
        $kind = [Microsoft.Win32.RegistryValueKind]::ExpandString
        if ($key.GetValueNames() -contains 'Path' -and $key.GetValueKind('Path') -eq 'String') {
          $kind = [Microsoft.Win32.RegistryValueKind]::String
        }
        $value = if ($saved -eq '') { $binDir } elseif ($saved.EndsWith(';')) { "$saved$binDir" } else { "$saved;$binDir" }
        $key.SetValue('Path', $value, $kind)
        Add-Type -Namespace Banneret -Name Env -MemberDefinition '[DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern System.IntPtr SendMessageTimeout(System.IntPtr hWnd, uint Msg, System.UIntPtr wParam, string lParam, uint fuFlags, uint uTimeout, out System.UIntPtr lpdwResult);'
        $result = [System.UIntPtr]::Zero
        [void][Banneret.Env]::SendMessageTimeout([System.IntPtr]0xffff, 0x1A, [System.UIntPtr]::Zero, 'Environment', 2, 5000, [ref]$result)
        Write-Host "  Added $binDir to your user PATH. New windows can run ${bold}banneret$reset.`n"
      } else {
        $addCommand = @'
$k = [Microsoft.Win32.Registry]::CurrentUser.CreateSubKey('Environment'); $p = [string]$k.GetValue('Path', '', 'DoNotExpandEnvironmentNames'); $k.SetValue('Path', ("$p".TrimEnd(';') + ';__DIR__').TrimStart(';'), 'ExpandString')
'@.Replace('__DIR__', $binDir.Replace("'", "''"))
        Write-Host "  For new windows, add it to your user PATH with:`n`n    $addCommand`n"
      }
    }
