; LibreShard NSIS additions (build.nsis.include). The installer is per user and never needs admin
; rights; the only exception is optional Windows Firewall rules, which it asks for first.
;
; Why rules: tablets connect to LibreShard's server over the LAN (TCP, on the port the user picks)
; and find the PC as libreshard.local (mDNS, UDP port 5353, answered by mdns.js). Without rules,
; Windows asks on the first start, and it's easy to allow public networks too by mistake. These
; rules allow LibreShard on private networks only. Adding or removing a firewall rule needs
; administrator rights, so it's a separate UAC prompt the user can decline (Windows then asks on the
; first start, as for any app).
;
; Until 0.6.0 the installer added only the TCP rule. Windows doesn't ask again for a program that
; already has a rule, so it silently dropped the tablets' name lookups: libreshard.local answered
; only for a few seconds after each start, while mdns.js's own probes held the way open. An install
; that finds the TCP rule without the mDNS one offers to add it.

!define LS_RULE "LibreShard"
!define LS_RULE_MDNS "LibreShard mDNS"
!define LS_ADD_TCP 'advfirewall firewall add rule name="${LS_RULE}" dir=in action=allow program="$INSTDIR\${APP_EXECUTABLE_FILENAME}" protocol=TCP profile=private enable=yes'
!define LS_ADD_MDNS 'advfirewall firewall add rule name="${LS_RULE_MDNS}" dir=in action=allow program="$INSTDIR\${APP_EXECUTABLE_FILENAME}" protocol=UDP localport=5353 profile=private enable=yes'

; Sets $R9 to 1 if a rule with that name exists (netsh can list rules without admin rights)
!macro lsRuleExists NAME
  nsExec::ExecToStack '"$SYSDIR\netsh.exe" advfirewall firewall show rule name="${NAME}"'
  Pop $R9
  Pop $R8
  ${if} $R9 == 0
    StrCpy $R9 1
  ${else}
    StrCpy $R9 0
  ${endif}
!macroend

; Sets $R7 to 1 when the installer runs in Spanish ($LANGUAGE's primary language id is 0x0A)
!macro lsSpanish
  IntOp $R7 $LANGUAGE & 0x3FF
  ${if} $R7 == 10
    StrCpy $R7 1
  ${else}
    StrCpy $R7 0
  ${endif}
!macroend

; Removes both rules behind one UAC prompt, if either exists
!macro lsRemoveRules
  !insertmacro lsRuleExists "${LS_RULE}"
  StrCpy $R5 $R9
  !insertmacro lsRuleExists "${LS_RULE_MDNS}"
  ${if} $R5 == 1
  ${orIf} $R9 == 1
    ExecShell "runas" "$SYSDIR\cmd.exe" '/s /c ""$SYSDIR\netsh.exe" advfirewall firewall delete rule name="${LS_RULE}" & "$SYSDIR\netsh.exe" advfirewall firewall delete rule name="${LS_RULE_MDNS}""' SW_HIDE
  ${endif}
!macroend

!macro customInstall
  !insertmacro lsRuleExists "${LS_RULE}"
  StrCpy $R5 $R9
  !insertmacro lsRuleExists "${LS_RULE_MDNS}"
  !insertmacro lsSpanish
  ${if} $R5 == 0
    ${if} $R7 == 1
      StrCpy $R6 "LibreShard necesita reglas del Firewall de Windows para que tus tablets se conecten desde tu red privada y encuentren esta PC en libreshard.local (nunca desde redes públicas).$\r$\n$\r$\nAñadirlas pide permiso de administrador una sola vez. Si dices que no, Windows te preguntará al abrir LibreShard por primera vez.$\r$\n$\r$\n¿Añadir las reglas ahora?"
    ${else}
      StrCpy $R6 "LibreShard needs Windows Firewall rules so your tablets can connect from your private network and find this PC at libreshard.local (never from public networks).$\r$\n$\r$\nAdding them asks for administrator permission once. If you say no, Windows will ask the first time you open LibreShard.$\r$\n$\r$\nAdd the rules now?"
    ${endif}
    MessageBox MB_YESNO|MB_ICONQUESTION "$R6" /SD IDNO IDNO lsSkipRules
      ${if} $R9 == 0
        ; Both rules behind one UAC prompt. cmd /s /c drops only the outer quotes
        ExecShell "runas" "$SYSDIR\cmd.exe" '/s /c ""$SYSDIR\netsh.exe" ${LS_ADD_TCP} & "$SYSDIR\netsh.exe" ${LS_ADD_MDNS}"' SW_HIDE
      ${else}
        ExecShell "runas" "$SYSDIR\netsh.exe" '${LS_ADD_TCP}' SW_HIDE
      ${endif}
    lsSkipRules:
  ${elseif} $R9 == 0
    ${if} $R7 == 1
      StrCpy $R6 "Ahora las tablets pueden abrir LibreShard en una dirección fija, libreshard.local. Para que encuentren esta PC ahí, LibreShard necesita una regla más del Firewall de Windows: búsquedas de nombre (puerto UDP 5353), solo desde tu red privada.$\r$\n$\r$\nAñadirla pide permiso de administrador una sola vez.$\r$\n$\r$\n¿Añadir la regla ahora?"
    ${else}
      StrCpy $R6 "Your tablets can now open LibreShard at a fixed address, libreshard.local. For them to find this PC there, LibreShard needs one more Windows Firewall rule: name lookups (UDP port 5353), from your private network only.$\r$\n$\r$\nAdding it asks for administrator permission once.$\r$\n$\r$\nAdd the rule now?"
    ${endif}
    MessageBox MB_YESNO|MB_ICONQUESTION "$R6" /SD IDNO IDNO lsSkipMdns
      ExecShell "runas" "$SYSDIR\netsh.exe" '${LS_ADD_MDNS}' SW_HIDE
    lsSkipMdns:
  ${endif}
!macroend

!macro customUnInstall
  ; An update runs the old uninstaller first: keep the rules and the file type then
  ${ifNot} ${isUpdated}
    ; electron-builder removes the "LibreShard shard" class but leaves ".libreshard" pointing to it.
    ; The extension is ours: remove it too, unless another program took it over.
    ReadRegStr $R5 SHELL_CONTEXT "Software\Classes\.libreshard" ""
    ${if} $R5 == "LibreShard shard"
      DeleteRegKey SHELL_CONTEXT "Software\Classes\.libreshard"
    ${endif}
    ; The app registers libreshard:// links for this user (setAsDefaultProtocolClient): remove the
    ; scheme if it still opens this LibreShard
    ReadRegStr $R5 HKCU "Software\Classes\libreshard\shell\open\command" ""
    ${if} $R5 == '"$INSTDIR\${APP_EXECUTABLE_FILENAME}" "%1"'
      DeleteRegKey HKCU "Software\Classes\libreshard"
    ${endif}
    ${ifNot} ${Silent}
      !insertmacro lsRemoveRules
    ${endIf}
  ${endIf}
!macroend
