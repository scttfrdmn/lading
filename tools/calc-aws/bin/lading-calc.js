#!/usr/bin/env node
// Copyright 2026 Scott Friedman. Licensed under the Apache License, Version 2.0.
// The lading-calc command: runs tools/calc-aws/cli.ts through tsx.
import { register } from 'tsx/esm/api';

register();
const { main } = await import('../cli.ts');
process.exitCode = await main();
