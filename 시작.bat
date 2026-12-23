@echo off
chcp 65001 >nul
cd /d "%~dp0"
where node >nul 2>nul || (echo Node.js가 필요해요. https://nodejs.org 에서 LTS 버전을 설치한 뒤 다시 실행하세요. & pause & exit /b 1)
echo AI 사무실 서버를 켭니다. 이 창을 닫으면 꺼져요.
node server.mjs --open
pause
