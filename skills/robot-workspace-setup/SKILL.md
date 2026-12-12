---
name: robot-workspace-setup
description: Prepare a project's .robot workspace configuration, development services, tests and reusable tab models from the actual project structure.
---

# Set up a RobotConsole workspace

Read the project's instructions, README, manifests, lockfiles, monorepo declarations and representative development/test configuration. Determine the intended project root and read all existing `.robot` configuration before editing.

Use the robot-services and robot-tests skills' schema and safety instructions to create or merge `.robot/services.json` and `.robot/tests.json`. Include only verified services and tests. If the project has no supported services or tests, explain that and do not invent commands or suites.

For `.robot/workspace.json`, preserve existing fields and user choices. A new minimal configuration is:

```json
{
  "$schema": "robotconsole-workspace-1",
  "name": "Project",
  "templates": [],
  "favorites": [],
  "settings": {},
  "tabModels": [],
  "zoneModels": [],
  "screenModels": []
}
```

Use the actual project name. Do not overwrite an existing robot's seed, traits, favorites or workspace-specific settings. Do not edit `.robot/state.json`; it is local window/session state.

Add a small set of relevant reusable models only when useful:

```json
{
  "id": "project-dev",
  "name": "Development",
  "activeTab": 0,
  "tabs": [
    { "id": "dev-terminal", "name": "Terminal", "kind": "terminal", "dir": "", "commands": "" },
    { "id": "dev-files", "name": "Files", "kind": "explorer", "dir": "" }
  ]
}
```

This object belongs in `zoneModels`. A tab model uses `id`, `name`, `kind`, `dir` relative to the workspace, optional `shellId`, `icon`, `autoTitle` and `commands`. Browser models use `url`, not `dir`. Keep terminal `commands` empty unless the user explicitly requests automatic execution. Opening a Services model may apply the user's configured service autostart; do not add one to an automatically opened layout without using robot-task-layout's safe mode.

Use stable IDs, merge rather than duplicate existing models, and preserve customizations. Do not add screen layouts unless requested; use the repository's existing screen model format rather than inventing fields.

For a new `.robot/.gitignore`, include `state.json`; preserve any existing ignore entries. Parse every saved JSON file, verify stable unique IDs and referenced directories/commands, and summarize the generated configuration and prerequisites.

Preparing configuration does not start services, run tests, install dependencies or automatically switch the application to this workspace. If the user also asks to open the workspace or organize the current tabs, distinguish those actions and use the existing app UI or robot-task-layout as appropriate.
