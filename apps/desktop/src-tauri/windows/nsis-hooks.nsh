; Kairos NSIS hooks.
;
; Tauri's stock uninstaller ends with:
;
;     SetShellVarContext current
;     RmDir /r "$APPDATA\${BUNDLEID}"
;     RmDir /r "$LOCALAPPDATA\${BUNDLEID}"
;
; `${BUNDLEID}` is our identifier, `app.kairos.local` — so an uninstall wipes
; the whole user-data directory, taking the SQLite database with it. Uninstalling
; a program should not delete the user's data; reinstalling later must find the
; tasks still there. This hook runs *after* that block and restores the database
; from a copy taken *before* it, so the delete cannot win.
;
; The restore is deliberately narrow: only `kairos.db` and its `-wal`/`-shm`
; siblings come back. Backups, logs and anything else the directory held are
; left deleted — the user asked to remove the app, not to keep a junk drawer.
; (If they want the backups gone too, they are already gone.)

!macro NSIS_HOOK_PREUNINSTALL
  ; Snapshot the database beside the installer's temp dir before the stock
  ; block deletes it. `$PLUGINSDIR` is created and cleaned up by NSIS itself.
  ${If} ${FileExists} "$APPDATA\${BUNDLEID}\kairos.db"
    CreateDirectory "$PLUGINSDIR\kaiser-db-keep"
    CopyFiles /SILENT "$APPDATA\${BUNDLEID}\kairos.db" "$PLUGINSDIR\kaiser-db-keep\"
    ${If} ${FileExists} "$APPDATA\${BUNDLEID}\kairos.db-wal"
      CopyFiles /SILENT "$APPDATA\${BUNDLEID}\kairos.db-wal" "$PLUGINSDIR\kaiser-db-keep\"
    ${EndIf}
    ${If} ${FileExists} "$APPDATA\${BUNDLEID}\kairos.db-shm"
      CopyFiles /SILENT "$APPDATA\${BUNDLEID}\kairos.db-shm" "$PLUGINSDIR\kaiser-db-keep\"
    ${EndIf}
  ${EndIf}
!macroend

!macro NSIS_HOOK_POSTUNINSTALL
  ; The stock block has run; put the database back where the app expects it.
  ${If} ${FileExists} "$PLUGINSDIR\kaiser-db-keep\kairos.db"
    CreateDirectory "$APPDATA\${BUNDLEID}"
    CopyFiles /SILENT "$PLUGINSDIR\kaiser-db-keep\kairos.db" "$APPDATA\${BUNDLEID}\"
    ${If} ${FileExists} "$PLUGINSDIR\kaiser-db-keep\kairos.db-wal"
      CopyFiles /SILENT "$PLUGINSDIR\kaiser-db-keep\kairos.db-wal" "$APPDATA\${BUNDLEID}\"
    ${EndIf}
    ${If} ${FileExists} "$PLUGINSDIR\kaiser-db-keep\kairos.db-shm"
      CopyFiles /SILENT "$PLUGINSDIR\kaiser-db-keep\kairos.db-shm" "$APPDATA\${BUNDLEID}\"
    ${EndIf}
  ${EndIf}
  RMDir /r "$PLUGINSDIR\kaiser-db-keep"
!macroend
