---
name: robot-open-url
description: Open the project's website, documentation or a requested HTTP URL in a RobotConsole browser tab instead of an external browser.
---

# Open a RobotConsole browser tab

Use when the user asks to open a website, local application or documentation in RobotConsole.

```text
robot-open-url "http://localhost:3000"
robot-open-url "https://example.org/docs"
```

Pass one literal quoted absolute HTTP or HTTPS URL. Read the actual project scripts, server configuration, running-service information or user-provided URL before choosing a local address. Do not assume port 3000 or invent a route. Never include credentials, tokens or private information in the URL.

The command opens a browser tab in the robot containing this terminal, or reveals that robot's existing tab with the same URL. It does not use the system browser or start the web server.

Before execution, require `ROBOTCONSOLE_SESSION` and `ROBOTCONSOLE_SPEECH_PIPE` in the inherited environment. Preserve them so targeting follows moved terminal tabs. Outside an integrated RobotConsole terminal, explain that this operation requires one; do not select another robot.

Node.js and local command permission are required. If the command is not on PATH, use the known RobotConsole checkout's `bin/robot-open-url.js` with Node.js, or explain that a new integrated terminal is needed. Only claim that the browser tab opened after success. Opening a tab does not prove that the page loaded: report an unavailable server or page honestly, without starting services unless requested.
