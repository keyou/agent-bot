# The interactive shell starts before electron-builder acquires the installer mutex.
# It invokes this same signed package with /S, so updater and uninstall semantics stay in NSIS.
!macro preInit
  !ifndef BUILD_UNINSTALLER
    ${IfNot} ${Silent}
    ${AndIfNot} ${isUpdated}
    ${AndIfNot} ${isForAllUsers}
    ${AndIfNot} ${UAC_IsInnerInstance}
      !insertmacro check64BitAndSetRegView
      ReadRegStr $R0 HKLM "${INSTALL_REGISTRY_KEY}" InstallLocation
      ${If} $R0 == ""
        !insertmacro setInstallModePerUser
        InitPluginsDir
        !define SETUP_FILES "${PROJECT_DIR}\out\setup"
        File /oname=$PLUGINSDIR\WorkspaceSetup.exe "${SETUP_FILES}\WorkspaceSetup.exe"
        File /oname=$PLUGINSDIR\Microsoft.Web.WebView2.Core.dll "${SETUP_FILES}\Microsoft.Web.WebView2.Core.dll"
        File /oname=$PLUGINSDIR\Microsoft.Web.WebView2.Wpf.dll "${SETUP_FILES}\Microsoft.Web.WebView2.Wpf.dll"
        File /oname=$PLUGINSDIR\WebView2Loader.dll "${SETUP_FILES}\WebView2Loader.dll"
        File /oname=$PLUGINSDIR\WebView2-LICENSE.txt "${SETUP_FILES}\LICENSE.txt"
        ClearErrors
        ExecWait '"$PLUGINSDIR\WorkspaceSetup.exe" "$EXEPATH" "${APP_GUID}" "${APP_ID}" "${PRODUCT_FILENAME}" "${VERSION}" "${APP_64_UNPACKED_SIZE}" "$INSTDIR"' $R0
        # 50 means that the system cannot host WebView2. Use the built-in offline wizard.
        ${IfNot} ${Errors}
        ${AndIf} $R0 != 50
          SetErrorLevel $R0
          Quit
        ${EndIf}
        ClearErrors
      ${EndIf}
    ${EndIf}
  !endif
!macroend

!macro customInstall
  # Signal completion only after files, registry entries and shortcuts have been installed.
  ReadEnvStr $0 "AGENTBOT_SETUP_EVENT"
  ${If} $0 != ""
    System::Call 'kernel32::OpenEventW(i 2, i 0, w r0) p.r1'
    ${If} $1 != 0
      System::Call 'kernel32::SetEvent(p r1)'
      System::Call 'kernel32::CloseHandle(p r1)'
    ${EndIf}
  ${EndIf}
!macroend

!macro customUnInstall
  ${IfNot} ${isUpdated}
    ReadRegStr $R0 HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "${APP_ID}"
    ${If} $R0 == '"$INSTDIR\${APP_EXECUTABLE_FILENAME}"'
      DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "${APP_ID}"
    ${EndIf}
  ${EndIf}
!macroend
