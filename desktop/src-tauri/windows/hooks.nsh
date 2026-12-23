!macro NSIS_HOOK_PREUNINSTALL
  ${If} $UpdateMode <> 1
  ${AndIf} $PassiveMode <> 1
  ${AndIfNot} ${Silent}
    ${If} $DeleteAppDataCheckboxState = 1
      MessageBox MB_YESNO|MB_ICONEXCLAMATION|MB_DEFBUTTON2 \
        "Delete local listening history, saved locations, and settings? History already synced to your account will not be deleted.$\r$\n$\r$\nLocal data cannot be recovered unless you have a backup." \
        IDYES +2
      Abort
    ${Else}
      MessageBox MB_OKCANCEL|MB_ICONINFORMATION \
        "Your local listening history, saved locations, and settings will be kept on this computer at:$\r$\n$\r$\n$LOCALAPPDATA\${BUNDLEID}$\r$\n$\r$\nReinstall ErAudio under this Windows account to use them again. Sign in to the same ErAudio account for its history. This is not a separate backup." \
        IDOK +2
      Abort
    ${EndIf}
  ${EndIf}
!macroend
