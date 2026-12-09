#!/bin/bash
set -e
cd "$(dirname "$0")"
# method signatures come from the compiler
(cd .. && npm run build >/dev/null)
node gen-methods.js
npx vsce package --no-dependencies
