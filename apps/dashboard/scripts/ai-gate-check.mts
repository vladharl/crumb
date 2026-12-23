#!/usr/bin/env node
// Part of the cloud build: no image without good AI test results for this very
// code (lib/flow/gate.ts). scripts/ai-gate.mts makes them.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { gateProblems, type Gate } from "../lib/flow/gate-rules.ts";
import { gatePrint } from "./ai-gate-files.ts";

const root = fileURLToPath(new URL("..", import.meta.url));
const gate = JSON.parse(readFileSync(join(root, "ai-gate.json"), "utf8")) as Gate;
const bad = gateProblems(gate);
if (gate.print !== gatePrint(root)) bad.push("A prompt, a check or a test report changed after the AI tests ran.");
if (bad.length) {
  console.error(`The AI tests don't allow this build:\n${bad.map((b) => `- ${b}`).join("\n")}\nRun scripts/ai-gate.mts and commit ai-gate.json.`);
  process.exit(1);
}
console.log(`AI tests passed on ${gate.model}, ${gate.at}.`);
