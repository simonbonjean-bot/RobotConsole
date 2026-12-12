---
name: robot-task-layout
description: Organize the current task's RobotConsole tabs with terminals, files, browser, explorer, services and tests, without closing tabs or automatically running project commands.
---

# Arrange the task's tabs

Use when the user asks to prepare or organize RobotConsole tabs for a task. Read existing project configuration and determine which files, directories and local URLs are relevant. Do not open unrelated panes.

Create or update a task-layout JSON file, preserving existing user configuration. Use an existing requested path, or `.robot/task-layout.json` when a saved project layout is wanted. A temporary file is also acceptable when persistence was not requested; remove only that exact temporary file after applying it.

```json
{
  "name": "API investigation",
  "activeTab": 1,
  "tabs": [
    { "kind": "terminal", "cwd": "." },
    { "kind": "editor", "file": "src/api.ts" },
    { "kind": "browser", "url": "http://localhost:3000" },
    { "kind": "explorer", "root": "." },
    { "kind": "services", "root": "." },
    { "kind": "tests", "root": "." }
  ]
}
```

Only include files, directories and URLs verified in the project or supplied by the user. `activeTab` is a zero-based index. There must be 1 to 32 tabs. Supported kinds are `terminal`, `editor`, `browser`, `explorer`, `services` and `tests`. Optional `title` sets a custom tab title.

For each kind, use only its applicable location field: `cwd` for terminals, `file` for editors, `url` for browsers, `root` for the other kinds. Directory fields may be omitted to use the project root. Paths inside the JSON resolve relative to the command's project directory; browser URLs must be absolute HTTP or HTTPS without credentials. Globs are not supported in file paths.

```text
robot-task-layout ".robot/task-layout.json"
robot-task-layout "layout.json" --root "path/to/project"
```

The layout file argument resolves from the terminal's actual current directory, even when `--root` is used. Use the shell's native path separators and literal quoted arguments.

Before execution, require inherited `ROBOTCONSOLE_SESSION` and `ROBOTCONSOLE_SPEECH_PIPE`. The layout is applied to the robot containing the assistant's terminal, not whichever robot is selected. Existing matching tabs are reused and no existing tabs are closed, moved or reordered. The command adds/reveals tabs; it does not split screen zones or change window geometry.

Project commands, shell startup commands and terminal initialization are not accepted in layout JSON. New terminal tabs open a shell only. Services panes suppress autostart; new Tests panes have watch mode disabled and do not run tests. Existing tabs retain their user's settings. Use robot-service-logs separately for a read-only log tab.

Validate the JSON and referenced paths before applying. Only claim success after the command returns the opened/reused tab IDs. If a runtime mount fails after validation, explain any partially opened tabs instead of closing user tabs to roll back. Outside an integrated terminal, explain that applying a layout requires RobotConsole.
