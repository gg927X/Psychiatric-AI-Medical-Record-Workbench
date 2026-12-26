' ============================================================
'  Hidden launcher for the background daemon (no console window).
'
'  Usage:
'    wscript scripts\launch-hidden.vbs            -> default port 3001
'    wscript scripts\launch-hidden.vbs 3031       -> custom port
'
'  Why VBS: a .bat/.cmd always allocates a console window (visible for at
'  least a flash). WScript.Shell.Run with window style 0 starts node.exe
'  with a hidden console, so the user never sees a window.
'  Keep this file ASCII-only (cscript/wscript reads it as ANSI).
' ============================================================
Option Explicit

Dim fso, sh, here, root, port, nodeExe, cmd, errLog

Set fso = CreateObject("Scripting.FileSystemObject")
Set sh = CreateObject("WScript.Shell")

here = fso.GetParentFolderName(WScript.ScriptFullName)
root = fso.GetParentFolderName(here)
errLog = root & "\logs\launch-error.log"

port = "3001"
If WScript.Arguments.Count > 0 Then
  If Len(Trim(WScript.Arguments(0))) > 0 Then port = Trim(WScript.Arguments(0))
End If

nodeExe = FindNode()
If nodeExe = "" Then
  WriteErr "node.exe not found (checked Program Files, LocalAppData and PATH)."
  WScript.Quit 1
End If

On Error Resume Next
sh.CurrentDirectory = root
cmd = """" & nodeExe & """ """ & here & "\daemon.mjs"" " & port
' 0 = hidden window, False = do not wait for exit
sh.Run cmd, 0, False
If Err.Number <> 0 Then
  WriteErr "Run failed: " & Err.Description
  WScript.Quit 1
End If
On Error Goto 0

WScript.Quit 0

' ------------------------------------------------------------
' Resolve node.exe without opening any window.
' ------------------------------------------------------------
Function FindNode()
  Dim env, cands, i, p
  FindNode = ""
  ' 1) Portable / offline bundle: a bundled runtime must win, otherwise a
  '    different system Node could be picked and the native SQLite binary
  '    (ABI-bound) would fail to load.
  p = root & "\runtime\node.exe"
  If fso.FileExists(p) Then
    FindNode = p
    Exit Function
  End If
  Set env = sh.Environment("PROCESS")
  cands = Array( _
    env("ProgramFiles") & "\nodejs\node.exe", _
    env("ProgramFiles(x86)") & "\nodejs\node.exe", _
    env("LOCALAPPDATA") & "\Programs\nodejs\node.exe", _
    "C:\Program Files\nodejs\node.exe" )
  For i = 0 To UBound(cands)
    p = cands(i)
    If Len(p) > 0 Then
      If fso.FileExists(p) Then
        FindNode = p
        Exit Function
      End If
    End If
  Next
  ' Last resort: let CreateProcess resolve "node.exe" from PATH.
  FindNode = "node.exe"
End Function

' ------------------------------------------------------------
' Record failures to a log file (a hidden process has no console
' to report to, and popping up a message box at boot would be rude).
' ------------------------------------------------------------
Sub WriteErr(msg)
  Dim f, dirPath
  On Error Resume Next
  dirPath = fso.GetParentFolderName(errLog)
  If Not fso.FolderExists(dirPath) Then fso.CreateFolder dirPath
  Set f = fso.OpenTextFile(errLog, 8, True)
  f.WriteLine Now & "  " & msg
  f.Close
End Sub
