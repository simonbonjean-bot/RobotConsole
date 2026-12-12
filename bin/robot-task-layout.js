#!/usr/bin/env node
const { main } = require('./robot-command.js');
if (require.main === module) main('task-layout');
