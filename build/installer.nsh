; ============================================================================
; Translation Center — custom NSIS installer logic
;
; Adds a "Setup Mode" page where the user picks one of:
;   Client only  — desktop UI only, will connect to a Server PC over LAN
;   Server only  — installs the Windows Service that hosts the backend (no UI)
;   Both         — installs the desktop UI AND the Windows Service on this PC
;
; The selection drives:
;   - Whether to register the Windows Service (post-install)
;   - Whether to add the firewall rule (post-install)
;   - Whether to remove the service (uninstall)
;
; The selection is also written to:
;     %ProgramData%\TranslationCenter\install-mode
; so the running app can read it later if needed.
; ============================================================================

!include "MUI2.nsh"
!include "nsDialogs.nsh"
!include "LogicLib.nsh"
!include "WinMessages.nsh"

; Suppress warning 6010: ModePageCreate/ModePageLeave are referenced by the
; `Page custom` directive emitted later via the customPageAfterChangeDir macro
; hook (see assistedInstaller.nsh in app-builder-lib). NSIS's static analyzer
; cannot follow references through macro expansion and incorrectly flags the
; functions as unused. The Page custom line IS emitted and the page DOES show.
!pragma warning disable 6010

Var Dialog
Var ModeClientRB
Var ModeServerRB
Var ModeBothRB
Var TcInstallMode          ; "client" | "server" | "both"
Var IsAdminUser          ; "1" if running elevated, else "0"

; Detect whether the installer process holds Administrator privileges.
; Sets $IsAdminUser to "1" or "0".
Function CheckAdmin
  ClearErrors
  UserInfo::GetAccountType
  Pop $0
  ${If} ${Errors}
    StrCpy $IsAdminUser "0"
    Return
  ${EndIf}
  ${If} $0 == "Admin"
    StrCpy $IsAdminUser "1"
  ${ElseIf} $0 == "Power"
    StrCpy $IsAdminUser "1"
  ${Else}
    StrCpy $IsAdminUser "0"
  ${EndIf}
FunctionEnd

; ---- Insert custom page right after the install-directory page -----------
!macro customPageAfterChangeDir
  Page custom ModePageCreate ModePageLeave
!macroend

; ---------------------------------------------------------------------------
Function ModePageCreate
  Call CheckAdmin
  !insertmacro MUI_HEADER_TEXT "Setup Mode" "Choose how this PC will run Translation Center."

  nsDialogs::Create 1018
  Pop $Dialog
  ${If} $Dialog == error
    Abort
  ${EndIf}

  ${NSD_CreateLabel} 0 0 100% 36u "Pick a setup mode for this computer.$\r$\nYou can re-run the installer later to change this."
  Pop $0

  ${NSD_CreateRadioButton} 8u 44u 95% 12u "Client only  —  Connect to an existing Translation Center server on the LAN."
  Pop $ModeClientRB

  ${NSD_CreateRadioButton} 8u 64u 95% 12u "Server only  —  Run the backend service on this PC (no desktop UI). For the office's main PC."
  Pop $ModeServerRB

  ${NSD_CreateRadioButton} 8u 84u 95% 12u "Both  —  Install the backend service AND the desktop UI on this PC (single-PC office)."
  Pop $ModeBothRB

  ${If} $IsAdminUser == "1"
    ${NSD_CreateLabel} 0 110u 100% 24u "The service will start automatically at boot and is reachable on TCP port 3001 (private + domain firewall profiles only)."
    Pop $0
  ${Else}
    ${NSD_CreateLabel} 0 110u 100% 36u "NOTE: You are NOT running this installer as Administrator. Server / Both modes require Admin rights to register the Windows Service. Choose Client, OR cancel and right-click the installer → Run as administrator."
    Pop $0
    SetCtlColors $0 "B00000" "transparent"
  ${EndIf}

  ; Default to "Client only" — safest, matches typical multi-PC office.
  ${NSD_SetState} $ModeClientRB ${BST_CHECKED}

  nsDialogs::Show
FunctionEnd

Function ModePageLeave
  ${NSD_GetState} $ModeBothRB $0
  ${If} $0 == ${BST_CHECKED}
    StrCpy $TcInstallMode "both"
    Goto checkAdmin
  ${EndIf}
  ${NSD_GetState} $ModeServerRB $0
  ${If} $0 == ${BST_CHECKED}
    StrCpy $TcInstallMode "server"
    Goto checkAdmin
  ${EndIf}
  StrCpy $TcInstallMode "client"
  Return

checkAdmin:
  ${If} $IsAdminUser != "1"
    MessageBox MB_OK|MB_ICONEXCLAMATION "Server and Both modes require Administrator privileges.$\r$\n$\r$\nPlease cancel this installer, then right-click it and choose 'Run as administrator'.$\r$\n$\r$\nOr select 'Client only' to continue without admin rights."
    Abort   ; keeps the user on the mode page
  ${EndIf}
FunctionEnd

; ---------------------------------------------------------------------------
!macro customInit
  StrCpy $TcInstallMode "client"
  DetailPrint "Closing running Translation Center instances..."
  nsExec::ExecToLog 'taskkill /F /IM "TranslationCenterDesktop.exe"'
  nsExec::ExecToLog 'taskkill /F /IM "TranslationCenter.exe"'
  nsExec::ExecToLog 'taskkill /F /IM "Translation Center.exe"'
  Sleep 1500
!macroend

; ---------------------------------------------------------------------------
!macro customInstall
  DetailPrint "Ensuring no old Translation Center process is running..."
  nsExec::ExecToLog 'taskkill /F /IM "TranslationCenterDesktop.exe"'
  nsExec::ExecToLog 'taskkill /F /IM "TranslationCenter.exe"'
  nsExec::ExecToLog 'taskkill /F /IM "Translation Center.exe"'
  Sleep 1000

  ; Persist selected mode under ProgramData (machine-wide, survives reinstall)
  ReadEnvStr $1 "PROGRAMDATA"
  ${If} $1 == ""
    StrCpy $1 "C:\ProgramData"
  ${EndIf}
  CreateDirectory "$1\TranslationCenter"
  FileOpen $0 "$1\TranslationCenter\install-mode" w
  ${If} $0 != ""
    FileWrite $0 "$TcInstallMode"
    FileClose $0
  ${EndIf}

  ; If the user chose Server or Both, register the Windows Service.
  ${If} $TcInstallMode == "server"
  ${OrIf} $TcInstallMode == "both"
    DetailPrint "Installing Translation Center Windows Service ($TcInstallMode)..."
    ; Run install-service.js with the bundled Electron exe in node mode.
    ; node-windows resolves from resources/node_modules.
    nsExec::ExecToLog 'cmd /c set ELECTRON_RUN_AS_NODE=1&& "$INSTDIR\TranslationCenterDesktop.exe" "$INSTDIR\resources\service\install-service.js"'
    Pop $0
    ${If} $0 != 0
      MessageBox MB_OK|MB_ICONEXCLAMATION "The Translation Center Windows Service could not be installed (exit code $0).$\r$\n$\r$\nThe desktop application is installed, but the backend service is NOT running. Open an Administrator Command Prompt and run:$\r$\n$\r$\n  set ELECTRON_RUN_AS_NODE=1$\r$\n  $\"$INSTDIR\TranslationCenterDesktop.exe$\" $\"$INSTDIR\resources\service\install-service.js$\"$\r$\n$\r$\nto retry, or check the installer log."
    ${EndIf}
  ${EndIf}
!macroend

; ---------------------------------------------------------------------------
!macro customUnInstall
  DetailPrint "Closing Translation Center before uninstall..."
  nsExec::ExecToLog 'taskkill /F /IM "TranslationCenterDesktop.exe"'
  nsExec::ExecToLog 'taskkill /F /IM "TranslationCenter.exe"'
  nsExec::ExecToLog 'taskkill /F /IM "Translation Center.exe"'
  Sleep 1000

  ; Best-effort: stop and remove the service if it exists. We don't know the
  ; original install mode here (the marker file may already be gone), so we
  ; just try and ignore failures.
  ${If} ${FileExists} "$INSTDIR\resources\service\uninstall-service.js"
    DetailPrint "Removing Translation Center Windows Service (if present)..."
    nsExec::ExecToLog 'cmd /c set ELECTRON_RUN_AS_NODE=1&& "$INSTDIR\TranslationCenterDesktop.exe" "$INSTDIR\resources\service\uninstall-service.js"'
  ${EndIf}
!macroend
