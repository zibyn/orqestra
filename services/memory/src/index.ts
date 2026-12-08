// The Memory Service's process: MEMORY_SECRET (required), MEMORY_DATA_DIR (default /data), PORT (default 3300).
import { createMemoryService } from "./app.ts";

const secret = process.env.MEMORY_SECRET;
if (!secret) throw new Error("MEMORY_SECRET is not set.");
const dataDir = process.env.MEMORY_DATA_DIR || "/data";
const port = Number(process.env.PORT || 3300);

createMemoryService({ dataDir, secret }).listen(port);
console.log(`memory service listening on :${port}, data in ${dataDir}`);
