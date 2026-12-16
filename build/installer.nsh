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
  ${ifNot} ${isUpdated}
    Push $0
    Push $1
    System::Call 'kernel32::GetTickCount()i.r1'
    FileOpen $0 "$INSTDIR\fresh-install" w
    FileWrite $0 "$1"
    FileClose $0
    Pop $1
    Pop $0
  ${endIf}
!macroend

!macro customUnInstall
  ${ifNot} ${isUpdated}
    ReadRegStr $0 HKCU "Software\Classes\Directory\shell" ""
    ${if} $0 == "gaveta"
      DeleteRegValue HKCU "Software\Classes\Directory\shell" ""
    ${endIf}
    ReadRegStr $0 HKCU "Software\Classes\Drive\shell" ""
    ${if} $0 == "gaveta"
      DeleteRegValue HKCU "Software\Classes\Drive\shell" ""
    ${endIf}
    DeleteRegKey HKCU "Software\Classes\Directory\shell\gaveta"
    DeleteRegKey HKCU "Software\Classes\Drive\shell\gaveta"
  ${endIf}
!macroend
