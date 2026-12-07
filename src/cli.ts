#!/usr/bin/env node

// `bud ... --watch` (or -w) reruns the same command whenever a file next to the source changes
if (process.argv.slice(2).some(a => a === '--watch' || a === '-w')) require('./watch');
else require('./build');
