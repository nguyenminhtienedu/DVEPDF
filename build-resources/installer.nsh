!macro customInstall
  CreateDirectory "$APPDATA\dve-pdf\update-cache"
  CopyFiles /SILENT "$EXEPATH" "$APPDATA\dve-pdf\update-cache\current-installer.exe"
!macroend

!macro customUnInstall
  RMDir /r "$APPDATA\dve-pdf\update-cache"
!macroend
