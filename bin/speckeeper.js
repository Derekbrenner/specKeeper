#!/usr/bin/env node
// Node.js 22.18 or later runs the TypeScript sources directly.
import { main } from "../src/cli/main.ts";

process.exitCode = await main(process.argv.slice(2));
