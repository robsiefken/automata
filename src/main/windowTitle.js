'use strict';

// Active window title for the screen being recorded.
// Windows only, and only the title of the foreground window. No keyboard or
// mouse hooks. Uses one PowerShell helper that reports the title as text.

const { spawn } = require('node:child_process');

const PS_SCRIPT = [
  '[Console]::OutputEncoding = [System.Text.Encoding]::UTF8',
  'Add-Type -TypeDefinition @"',
  'using System;',
  'using System.Runtime.InteropServices;',
  'using System.Text;',
  'public static class DeskFgWin {',
  '  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();',
  '  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetWindowText(IntPtr hWnd, StringBuilder text, int count);',
  '}',
  '"@',
  'while ($true) {',
  '  $h = [DeskFgWin]::GetForegroundWindow()',
  '  $sb = New-Object System.Text.StringBuilder 512',
  '  [void][DeskFgWin]::GetWindowText($h, $sb, 512)',
  '  $t = $sb.ToString() -replace "[\\r\\n]+", " "',
  '  if ($t) { [Console]::Out.WriteLine($t) } else { [Console]::Out.WriteLine("-") }',
  '  Start-Sleep -Milliseconds 400',
  '}',
].join('\n');

/**
 * Create a watcher. getTitle() returns the title of the active window, or ''.
 * stop() stops the helper process.
 */
function createWindowTitleWatcher({ platform = process.platform, spawnImpl = spawn } = {}) {
  let title = '';
  let child = null;
  let buffer = '';

  if (platform === 'win32') {
    try {
      child = spawnImpl(
        'powershell.exe',
        ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', PS_SCRIPT],
        { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] }
      );
      if (child.stdout && typeof child.stdout.setEncoding === 'function') {
        child.stdout.setEncoding('utf8');
        child.stdout.on('data', (chunk) => {
          buffer += chunk;
          const lines = buffer.split(/\r?\n/);
          buffer = lines.pop();
          const line = lines.map((item) => item.trim()).filter(Boolean).pop();
          if (line !== undefined) title = line === '-' ? '' : line.slice(0, 200);
        });
      }
      if (typeof child.on === 'function') {
        child.on('error', () => {
          title = '';
        });
        child.on('exit', () => {
          // The helper is gone, so its last title is old news.
          child = null;
          title = '';
          buffer = '';
        });
      }
    } catch {
      child = null;
    }
  }

  return {
    getTitle() {
      return title;
    },
    stop() {
      title = '';
      buffer = '';
      try {
        if (child && typeof child.kill === 'function') child.kill();
      } catch {
        // The helper may already be gone.
      }
      child = null;
    },
  };
}

module.exports = { createWindowTitleWatcher, PS_SCRIPT };
