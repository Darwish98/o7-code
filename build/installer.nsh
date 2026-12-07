; Agent Ship's additions to the Windows installer (electron-builder includes this file: package.json, nsis.include).
;
; Uninstalling takes Agent Ship's hook back out of ~/.claude/settings.json, so Claude Code stops calling a program
; that is gone. The app does it itself (--remove-hooks: src/main/index.ts), leaving the rest of the file as it was.
; Not on an update: the old version is uninstalled then too, and the new one puts its hook back at start.
!macro customUnInstall
  ${ifNot} ${isUpdated}
    ExecWait '"$INSTDIR\${APP_EXECUTABLE_FILENAME}" --remove-hooks'
  ${endIf}
!macroend
