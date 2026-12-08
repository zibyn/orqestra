// No Node imports: browser code can use this module (as @orqestra/memory/shared)
import { MEMORY_CHANGES } from "@orqestra/memory-service/contract";

/** The Memory Tools whose calls change a Memory, and can be undone: the Memory Service's own list. */
export { MEMORY_CHANGES };
export type MemoryChange = (typeof MEMORY_CHANGES)[number];
