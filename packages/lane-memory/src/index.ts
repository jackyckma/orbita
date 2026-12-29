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
  listNoteLinksPage,
  listNoteLinksTo,
  buildNoteLinksSql,
  buildNoteListSql,
  listNotes,
  listNotesPage,
  noteExportPath,
  noteMatchesListFilters,
  parseNoteListFilters,
  parseNoteSearchFilters,
  keywordSearchPatterns,
  noteMatchesKeywordQuery,
  searchNotes,
  searchNotesDetailed,
  upsertNote,
} from "./notes-service.js";
export {
  clampNoteLinkLimit,
  clampNoteNeighborLimit,
  decodeNoteLinkCursor,
  encodeNoteLinkCursor,
  NOTE_LINK_DEFAULT_LIMIT,
  NOTE_LINK_MAX_LIMIT,
  NOTE_NEIGHBOR_DEFAULT_LIMIT,
  NOTE_NEIGHBOR_MAX_LIMIT,
  parseNoteLinksDirection,
} from "./note-link-cursor.js";
export type {
  NoteLinkCursorPayload,
  NoteLinksListDirection,
} from "./note-link-cursor.js";
export {
  clampNoteListLimit,
  decodeNoteListCursor,
  encodeNoteListCursor,
  NOTE_LIST_DEFAULT_LIMIT,
  NOTE_LIST_MAX_LIMIT,
} from "./note-list-cursor.js";
export type { NoteListCursorPayload } from "./note-list-cursor.js";
export type {
  NoteListFrontmatterFilterKey,
} from "./note-list-filters.js";
export {
  NOTE_LIST_FRONTMATTER_FILTER_KEYS,
  noteListFrontmatterEqualities,
  noteListHasFrontmatterFilters,
} from "./note-list-filters.js";
export {
  decodeNoteSearchCursor,
  encodeNoteSearchCursor,
  NOTE_SEARCH_DEFAULT_LIMIT,
  NOTE_SEARCH_MAX_LIMIT,
  NOTE_SEARCH_TOP_K_MAX,
  resolveNoteSearchLimit,
} from "./note-search-cursor.js";
export type { NoteSearchCursorPayload } from "./note-search-cursor.js";
export type {
  EmbeddingMeta,
  GetNoteNeighborsOptions,
  ListNotesPageOptions,
  ListNotesPageResult,
  NoteContextOptions,
  NoteExportFile,
  NoteLinkRecord,
  NoteListFilters,
  NoteListItem,
  NoteNeighbor,
  NoteRecord,
  NoteSearchHit,
  NoteSearchFilters,
  NoteSearchResult,
  NoteSearchRetrieval,
  SearchNotesParams,
  NotesExport,
  UpsertNoteInput,
  UpsertNoteResult,
} from "./notes-service.js";
