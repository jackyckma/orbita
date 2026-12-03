export { createMemoryDb, schema } from "./db/client.js";
export type { MemoryDb } from "./db/client.js";
export { loadMemoryEnv, MemoryEnvSchema } from "./config.js";
export type { MemoryEnv } from "./config.js";
export {
  formatMemoryLines,
  getMemoryByKey,
  getMemoryContext,
  listMemories,
  upsertMemory,
} from "./service.js";
export type { MemoryContextOptions } from "./service.js";
export {
  resolveHarnessMemoryInject,
  resolveMemoryInject,
} from "./memory-inject.js";
export type {
  MemoryInjectConfig,
  ResolveMemoryInjectOptions,
} from "./memory-inject.js";
export { createMemoryRoutes } from "./routes/memories.js";
export { createNoteRoutes } from "./routes/notes.js";
export { embedText, embedFailureReason } from "./embed.js";
export type {
  EmbedFailureReason,
  EmbedPurpose,
  EmbedTextOptions,
} from "./embed.js";
export { setEmbedLogger } from "./embed-log.js";
export {
  embeddingProviderConfigured,
  embeddingStatusSnapshot,
} from "./embedding-status.js";
export type { EmbeddingStatusSnapshot } from "./embedding-status.js";
export {
  isEmbedBackfillEnabled,
  loadEmbedBackfillConfig,
  runEmbedBackfillUntilDone,
  startEmbedBackfill,
} from "./embed-backfill.js";
export {
  isEmbeddingSelfTestEnabled,
  startEmbeddingSelfTest,
} from "./embed-selftest.js";
export {
  createNoteLink,
  embeddingMetaFromEmbed,
  exportNotes,
  formatNoteContextLines,
  formatNoteExportBody,
  getNoteById,
  getNoteContext,
  getNoteNeighbors,
  listNoteLinksFrom,
  listNoteLinksTo,
  listNotes,
  noteExportPath,
  noteMatchesListFilters,
  parseNoteListFilters,
  keywordSearchPatterns,
  noteMatchesKeywordQuery,
  searchNotes,
  searchNotesDetailed,
  upsertNote,
} from "./notes-service.js";
export type {
  EmbeddingMeta,
  GetNoteNeighborsOptions,
  NoteContextOptions,
  NoteExportFile,
  NoteLinkRecord,
  NoteListFilters,
  NoteListItem,
  NoteNeighbor,
  NoteRecord,
  NoteSearchHit,
  NoteSearchResult,
  NoteSearchRetrieval,
  NotesExport,
  UpsertNoteInput,
  UpsertNoteResult,
} from "./notes-service.js";
