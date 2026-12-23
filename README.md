# AI 사무실

Claude Code 세션을 3D 사무실로 보여 주는 로컬 화면입니다. 세션을 열면 팀장이 출근하고, 서브 에이전트를 부르면 직원이 와서 일하고 보고한 뒤 퇴근합니다. 화면에서 세션을 열고 닫거나 명령을 보낼 수도 있습니다.

**데모:** https://ds5tar.github.io/ai-office/ (예시 직원이 움직이는 화면이며 실제 작업과는 연결되지 않습니다)

## 시작하기 (Windows)

1. [Node.js](https://nodejs.org) 18 이상과 Claude Code를 설치합니다.
2. `office.config.json` 의 `root` 와 `floors` 를 내 프로젝트 폴더에 맞게 고칩니다. 들어 있는 이름은 모두 예시입니다.
3. `설치.bat` 을 실행합니다. `~/.claude/settings.json` 을 백업한 뒤 훅 8개를 추가합니다.
4. `시작.bat` 을 실행하면 http://127.0.0.1:4777 이 열립니다.

끄기는 `끄기.bat`, 훅 지우기는 `제거.bat` 입니다. 자세한 내용은 [사용법](사용법_01.md)에 있습니다.

서버는 내 컴퓨터(127.0.0.1)에서만 열립니다. three.js와 글꼴은 인터넷(CDN)에서 받습니다.

## 가져다 쓴 자료

| 자료 | 쓰인 곳 | 라이선스 |
|---|---|---|
| [claude-3d-frog-office](https://github.com/d-onworks/claude-3d-frog-office) | 사무실 구조·가구 배치를 참고해 3D로 다시 만듦 | MIT ([원문](licenses/claude-3d-frog-office_LICENSE.txt)) |
| [Microsoft Rocketbox](https://github.com/microsoft/Microsoft-Rocketbox) | `assets/people/` 의 사람 14명 (FBX를 glb로 변환) | MIT ([원문](licenses/Microsoft-Rocketbox_LICENSE.txt)) |
| [Poly Haven](https://polyhaven.com/hdris) / [pmndrs/assets](https://github.com/pmndrs/assets) | `assets/warehouse.exr` 조명 | CC0 |
| [three.js](https://threejs.org) | 3D 화면 (CDN) | MIT |
