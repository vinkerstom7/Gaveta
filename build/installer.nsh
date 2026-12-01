!macro customInstall
  DeleteRegKey HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\Gaveta"
  Delete "$INSTDIR\Desinstalar Gaveta.exe"
  RMDir /r "$INSTDIR\resources\app"
!macroend
