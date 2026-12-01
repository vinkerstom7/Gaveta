!macro customInit
  nsExec::Exec 'taskkill /IM Gaveta.exe /F'
  Sleep 1500
!macroend

!macro customUnInstallCheck
  ClearErrors
  ${if} $R0 != 0
    DetailPrint "A desinstalação da versão anterior retornou $R0; os arquivos serão sobrescritos."
  ${endif}
!macroend

!macro customUnInstallCheckCurrentUser
  ClearErrors
  ${if} $R0 != 0
    DetailPrint "A desinstalação da versão anterior retornou $R0; os arquivos serão sobrescritos."
  ${endif}
!macroend

!macro customInstall
  DeleteRegKey HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\Gaveta"
  Delete "$INSTDIR\Desinstalar Gaveta.exe"
  RMDir /r "$INSTDIR\resources\app"
!macroend
