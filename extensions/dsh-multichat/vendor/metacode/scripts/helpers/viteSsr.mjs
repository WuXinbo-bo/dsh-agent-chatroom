import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "vite";

/** SSR checks must never replace the running workbench's dependency cache. */
export async function createTestSsrServer() {
  const cacheDir = await mkdtemp(join(tmpdir(), "metacode-ssr-"));
  let server;
  try {
    server = await createServer({ cacheDir, server: { middlewareMode: true }, appType: "custom", optimizeDeps: { noDiscovery: true, include: [] } });
  } catch (error) {
    await rm(cacheDir, { recursive: true, force: true });
    throw error;
  }
  const close = server.close.bind(server);
  server.close = async () => {
    try { await close(); }
    finally { await rm(cacheDir, { recursive: true, force: true }); }
  };
  return server;
}
