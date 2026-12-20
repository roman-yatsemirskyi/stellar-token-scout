import { defineConfig } from "vitest/config";

// The first run after installing dependencies transforms large SDKs (@x402/*, MCP); give cold starts room.
export default defineConfig({ test: { testTimeout: 30_000 } });
