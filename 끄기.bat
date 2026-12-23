@echo off
chcp 65001 >nul
rem AI 사무실 서버(127.0.0.1:4777, node server.mjs)만 찾아서 끈다
echo AI 사무실 서버를 끕니다.
powershell -NoProfile -ExecutionPolicy Bypass -Command "$c=Get-NetTCPConnection -LocalPort 4777 -State Listen -ErrorAction SilentlyContinue; if(-not $c){Write-Host '서버가 이미 꺼져 있어요.'; exit 0}; foreach($p in ($c.OwningProcess | Sort-Object -Unique)){ $w=Get-CimInstance Win32_Process -Filter \"ProcessId=$p\"; if($w.Name -eq 'node.exe' -and $w.CommandLine -match 'server\.mjs'){ Stop-Process -Id $p -Force; Write-Host \"서버를 껐어요. (PID $p)\" } else { Write-Host \"4777 포트를 다른 프로그램($($w.Name))이 쓰고 있어서 끄지 않았어요.\" } }"
pause
