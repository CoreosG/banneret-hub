    Write-Host "  Run ${bold}banneret$reset to get started in this window.`n"
    # Banneret Hub: new windows read the saved user PATH. It changes only on a yes, keeps its
    # registry kind so %VAR% entries stay as written, and gets the folder last.
    $key = [Microsoft.Win32.Registry]::CurrentUser.OpenSubKey('Environment')
    $saved = if ($key) { [string]$key.GetValue('Path', '', 'DoNotExpandEnvironmentNames') } else { '' }
    $present = ($saved -split ';' | ForEach-Object { [Environment]::ExpandEnvironmentVariables($_).TrimEnd('\', '/') }) -contains $binDir.TrimEnd('\', '/')
    if (-not $present) {
      # The line typed within 30 s, or nothing. Read-Host has no timeout, and an agent can run this
      # in a console nobody answers.
      function Read-BanneretAnswer {
        $typed = ''
        $deadline = [DateTime]::UtcNow.AddSeconds(30)
        while ([DateTime]::UtcNow -lt $deadline) {
          if (-not [Console]::KeyAvailable) { Start-Sleep -Milliseconds 50; continue }
          $key = [Console]::ReadKey($true)
          if ($key.Key -eq 'Enter') { Write-Host ''; return $typed }
          if ($key.Key -eq 'Backspace') {
            if ($typed) { $typed = $typed.Substring(0, $typed.Length - 1); Write-Host "`b `b" -NoNewline }
          } elseif (-not [char]::IsControl($key.KeyChar)) {
            $typed += $key.KeyChar
            Write-Host $key.KeyChar -NoNewline
          }
        }
        Write-Host ''
        return ''
      }
      $answer = ''
      $unattended = [bool]([Environment]::GetCommandLineArgs() -match '^-noni')
      if ([Environment]::UserInteractive -and -not $unattended -and -not [Console]::IsInputRedirected -and -not $env:CI) {
        # The command then does not ask again at its first run.
        try { Set-Content -LiteralPath (Join-Path $t3Home 'runtime\path-offer-asked') -Value '' } catch { }
        Write-Host "  Add $binDir to the end of your user PATH (HKCU\Environment\Path)? [y/N] " -NoNewline
        # A host without a console cannot read keys; that is a no.
        try { $answer = Read-BanneretAnswer } catch { $answer = '' }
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
$k = [Microsoft.Win32.Registry]::CurrentUser.CreateSubKey('Environment'); $d = '__DIR__'; $p = [string]$k.GetValue('Path', '', 'DoNotExpandEnvironmentNames'); if (@($p -split ';' | ForEach-Object { [Environment]::ExpandEnvironmentVariables($_).TrimEnd('\', '/') }) -notcontains $d.TrimEnd('\', '/')) { $t = if ($k.GetValueNames() -contains 'Path') { $k.GetValueKind('Path') } else { 'ExpandString' }; $k.SetValue('Path', ("$p".TrimEnd(';') + ";$d").TrimStart(';'), $t) }
'@.Replace('__DIR__', $binDir.Replace("'", "''"))
        Write-Host "  For new windows, add it to your user PATH with:`n`n    $addCommand`n"
      }
    }
