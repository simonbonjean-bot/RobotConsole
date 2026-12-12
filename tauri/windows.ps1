# Aide de verify.js : fenêtres visibles d'un processus (liste, fermeture, déplacement), comme le ferait l'utilisateur.
param([int]$ProcessId, [string]$Action = 'list', [long]$Handle = 0, [int]$X = 0, [int]$Y = 0)
Add-Type -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Text;
public static class Win {
  delegate bool Each(IntPtr window, IntPtr data);
  [DllImport("user32.dll")] static extern bool EnumWindows(Each each, IntPtr data);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr window);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr window, out uint process);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr window, StringBuilder text, int size);
  [DllImport("user32.dll")] public static extern bool PostMessage(IntPtr window, uint message, IntPtr w, IntPtr l);
  [DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr window, IntPtr after, int x, int y, int cx, int cy, uint flags);
  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
  public static List<string> List(uint id) {
    var found = new List<string>();
    EnumWindows((window, data) => {
      uint process; GetWindowThreadProcessId(window, out process);
      var text = new StringBuilder(512); GetWindowText(window, text, text.Capacity);
      if (process == id && IsWindowVisible(window) && text.Length > 0) found.Add(window.ToInt64() + "\t" + text);
      return true;
    }, IntPtr.Zero);
    return found;
  }
}
'@
[Console]::OutputEncoding = [Text.Encoding]::UTF8
[Win]::SetProcessDPIAware() | Out-Null
switch ($Action) {
  'list' { [Win]::List($ProcessId) }
  'close' { [Win]::PostMessage([IntPtr]$Handle, 0x10, [IntPtr]::Zero, [IntPtr]::Zero) | Out-Null }  # WM_CLOSE
  'move' { [Win]::SetWindowPos([IntPtr]$Handle, [IntPtr]::Zero, $X, $Y, 0, 0, 0x15) | Out-Null }    # sans taille, ordre ni activation
}
