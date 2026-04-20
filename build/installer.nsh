!macro customInit
  DetailPrint "Closing running Translation Center instances..."
  nsExec::ExecToLog 'taskkill /F /IM "TranslationCenterDesktop.exe"'
  nsExec::ExecToLog 'taskkill /F /IM "TranslationCenter.exe"'
  nsExec::ExecToLog 'taskkill /F /IM "Translation Center.exe"'
  Sleep 1500
!macroend

!macro customInstall
  DetailPrint "Ensuring no old Translation Center process is running..."
  nsExec::ExecToLog 'taskkill /F /IM "TranslationCenterDesktop.exe"'
  nsExec::ExecToLog 'taskkill /F /IM "TranslationCenter.exe"'
  nsExec::ExecToLog 'taskkill /F /IM "Translation Center.exe"'
  Sleep 1000
!macroend

!macro customUnInstall
  DetailPrint "Closing Translation Center before uninstall..."
  nsExec::ExecToLog 'taskkill /F /IM "TranslationCenterDesktop.exe"'
  nsExec::ExecToLog 'taskkill /F /IM "TranslationCenter.exe"'
  nsExec::ExecToLog 'taskkill /F /IM "Translation Center.exe"'
  Sleep 1000
!macroend
