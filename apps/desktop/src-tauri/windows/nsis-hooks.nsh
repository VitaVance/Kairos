; Kairos NSIS hooks.
;
; Three jobs, in the order they matter to the user's data:
;
; 1. PREINSTALL — evict a previous *per-user* install when this one is
;    per-machine (and vice versa). Without it an upgrade leaves two copies of
;    the app, two entries in "Apps & features", and two Start-menu shortcuts,
;    because NSIS only ever touches the install mode it is currently running in.
; 2. PREUNINSTALL — keep the SQLite database across an uninstall.
; 3. POSTUNINSTALL — put the database back.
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
; tasks still there. The hooks below snapshot `kairos.db` before that block runs
; and restore it after, so the delete cannot win.
;
; The restore is deliberately narrow: only `kairos.db` and its `-wal`/`-shm`
; siblings come back. Backups, logs and anything else the directory held are
; left deleted — the user asked to remove the app, not to keep a junk drawer.

; ---------------------------------------------------------------------------
; 1. Evict the other install mode's copy
; ---------------------------------------------------------------------------

/*
 * 为什么要做这一步：
 *
 * v0.1.x–v0.3.x 用 `installMode: currentUser`，装到 `%LOCALAPPDATA%`，卸载项写
 * HKCU。v0.4.0 起改成 `perMachine`，装到 `C:\Program Files`，卸载项写 HKLM。
 * 两种模式的卸载项**同名**（`Uninstall\Kairos`），只差 hive，而 NSIS 升级时
 * 只找自己那一种。结果：老用户升级后同时存在两份程序、两条「应用和功能」。
 *
 * 这里在安装前主动找另一种模式留下的项，跑它自己的卸载器。调用的是官方
 * `uninstall.exe`（带 `/S /KEEP_DATA`），所以快捷方式、注册表、开始菜单都由
 * NSIS 自己收拾干净，不是我们手动删文件。
 *
 * `/KEEP_DATA` 是我们自己定义的开关，见下面的 PREUNINSTALL：它跳过「删掉整个
 * 数据目录」那一步。数据在两个模式之间是同一份（都在 %APPDATA%），所以既不能
 * 删也不能搬 —— 只要别动它。
 *
 * 模式判断放在**运行期**而不是 `!if`：这个文件在第 32 行被 include，
 * 而 `${INSTALLMODE}` 到第 41 行才 define。编译期求值会永远走 else 分支 ——
 * 这正是第一版钩子悄悄失效的原因。
 */
!macro KairosEvictOtherMode

  ; `$INSTDIR` 的父路径就是本次的安装根（Program Files 或 LOCALAPPDATA）。
  ; 用它反推本次是哪种模式，避免依赖一个还没定义的编译期宏。
  ; 更直接的办法：两种 hive 都查，谁有就清谁 —— 本次模式的那条是「自己」，
  ; 由主安装流程覆盖，不用我们管；另一条才是残留。
  ;
  ; 判断「是不是自己」：UninstallString 里的路径和我们即将安装的目录相同
  ; 就是自己。不同就是另一种模式的残留。
  ReadRegStr $R7 HKCU "${UNINSTKEY}" "UninstallString"
  ReadRegStr $R8 HKLM "${UNINSTKEY}" "UninstallString"

  ; 先处理 HKCU 那条（旧版 currentUser 遗留）。
  ${If} $R7 != ""
    StrCpy $R6 "$INSTDIR\uninstall.exe"
    ; 如果 HKCU 指向的就是我们马上要写的目录，跳过（那是自己）。
    ${If} $R7 != '"$R6"'
    ${AndIf} $R7 != '$R6'
      DetailPrint "清理旧的按用户安装…"
      ; 必须在删键**之前**读走 InstallLocation：`DeleteRegKey` 之后
      ; `ReadRegStr` 只能拿到空串，后面的 RMDir 就会对着空路径空转。
      ; 这正是第一版「注册表清了、目录还在」的原因。
      ReadRegStr $R5 HKCU "${UNINSTKEY}" "InstallLocation"
      ${If} $R5 == ""
        StrCpy $R5 "$LOCALAPPDATA\${PRODUCTNAME}"
      ${EndIf}
      Exec '"$R7" /S /KEEP_DATA'
      Sleep 4000
      DeleteRegKey HKCU "${UNINSTKEY}"
      ; 卸载器删的是它自己记录的 $INSTDIR。我们伪造/复制出来的残留里，
      ; 那个 uninstall.exe 可能指向另一处，于是原目录会留下来。按刚读到的
      ; InstallLocation 再删一次，路径来自注册表而不是猜。
      ;
      ; 分三次重试而不是删一次就算：卸载器刚退出时它的 exe 可能还被占用，
      ; 第一次 RMDir 会留下空壳目录，再试一次就干净了。
      RMDir /r "$R5"
      Sleep 1000
      RMDir /r "$R5"
      Sleep 1000
      RMDir /r "$R5"
    ${EndIf}
  ${EndIf}

  ; 再处理 HKLM 那条（可能是另一种模式的残留）。
  ${If} $R8 != ""
    StrCpy $R6 "$INSTDIR\uninstall.exe"
    ${If} $R8 != '"$R6"'
    ${AndIf} $R8 != '$R6'
      DetailPrint "清理旧的按机器安装…"
      Exec '"$R8" /S /KEEP_DATA'
      Sleep 4000
      DeleteRegKey HKLM "${UNINSTKEY}"
    ${EndIf}
  ${EndIf}

  ; 两条路径共用的收尾：Run 键属于「程序装在哪」，旧路径的那条必须清掉，
  ; 否则登录时会拉起一个已经不存在的 exe。
  DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "${PRODUCTNAME}"
  DeleteRegValue HKLM "Software\Microsoft\Windows\CurrentVersion\Run" "${PRODUCTNAME}"

!macroend

!macro NSIS_HOOK_PREINSTALL
  !insertmacro KairosEvictOtherMode
!macroend

; ---------------------------------------------------------------------------
; 2–3. Keep the database across uninstall
; ---------------------------------------------------------------------------

!macro NSIS_HOOK_PREUNINSTALL
  ; `/KEEP_DATA`（由上面的 evict 步骤传入）：数据目录是共享的，另一个模式的
  ; 安装还要用它，什么都不做。快照留空，POSTUNINSTALL 也就不会还原。
  ;
  ; 用 `$CMDLINE` 而不是 `GetParameters`：Tauri 自己的模板全程用 `$CMDLINE`
  ; + `GetOptions`，跟着它写可以少一个依赖（`GetParameters` 来自
  ; FileFunc 的另一个宏族，混用容易在旧 NSIS 上出岔子）。
  ${GetOptions} $CMDLINE "/KEEP_DATA" $R1
  ${If} ${Errors}
    ClearErrors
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
  ${EndIf}
!macroend

!macro NSIS_HOOK_POSTUNINSTALL
  ; The stock block has run; put the database back where the app expects it.
  ; A no-op unless PREUNINSTALL managed to take a snapshot.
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
