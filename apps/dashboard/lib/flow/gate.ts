// The AI tests as a gate. scripts/ai-gate.mts runs them on the real model and
// writes ai-gate.json. The cloud build (scripts/ai-gate-check.mts) and
// tests/unit/ai-gate.test.ts fail when the results are too weak, or when a prompt,
// a check or a test report changed after them. And the app starts no automatic fix on another
// model than the one that was tested. Pure.

import tested from "@/ai-gate.json";
import { gateProblems, type Gate } from "./gate-rules";

export const GATE: Gate = tested;
export const modelTested = (model: string): boolean => model === GATE.model && gateProblems(GATE).length === 0;
