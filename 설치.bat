@echo off
chcp 65001 >nul
cd /d "%~dp0"
where node >nul 2>nul || (echo Node.js가 필요해요. https://nodejs.org 에서 LTS 버전을 설치한 뒤 다시 실행하세요. & pause & exit /b 1)
echo Claude Code 설정(%USERPROFILE%\.claude\settings.json)을 백업하고 AI 사무실 훅을 추가합니다.
node setup.mjs
pause
