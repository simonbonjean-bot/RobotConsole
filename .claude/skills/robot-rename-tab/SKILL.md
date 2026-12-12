---
name: robot-rename-tab
description: Rename the current integrated terminal tab in RobotConsole. Use when asked to rename the current tab, name the working terminal, or give the current task's terminal a descriptive title.
---

# Rename the current RobotConsole terminal tab

Use the local command to set the title of the terminal hosting this assistant:

```text
robot-rename-tab "API - authentification"
```

Pass exactly one literal quoted title, in the user's language. Use `robot-rename-tab -- "--title"` for a title starting with `--`. Do not interpolate user input into executable shell code. Titles must be nonempty, contain no control characters, and be at most 4000 characters.

If the user specifies a title, use it as requested. If asked to name the tab for the current task without specifying a title, choose a short, factual description. Do not rename tabs automatically without a request.

Before executing, check that `ROBOTCONSOLE_SESSION` and `ROBOTCONSOLE_SPEECH_PIPE` are present. Preserve the inherited environment. The session identifies the originating terminal even if its tab has moved to another robot or window, or another tab is selected.

This command renames the terminal tab, not the RobotConsole window or the robot. It saves a custom title that survives normal session restoration and is not replaced by automatic terminal titles. It does not rename a file or change the terminal's working directory.

Outside an integrated terminal, explain that renaming requires an integrated RobotConsole terminal. Never select another robot or the active tab as a fallback. Node.js and local command permission are required. If the command is missing from PATH, use `node` with the absolute path to RobotConsole's `bin/robot-rename-tab.js` only when the checkout is known, or explain that a new integrated terminal is needed.

Only claim the title changed after the command succeeds. Report errors once and continue the user's other requested work; do not install software or bypass execution restrictions.
