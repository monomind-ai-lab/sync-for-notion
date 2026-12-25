// Monomind Sync for Notion. Copyright (C) 2026 Monomind. Additional terms under GPL section 7(b) are in NOTICE.
// SPDX-License-Identifier: GPL-3.0-only
import { NotionOnlyContentError } from "../convert/merge";
import { NotionError } from "../notion/client";
import { SyncError } from "../sync/engine";

export function explain(error: unknown): string {
  if (error instanceof SyncError || error instanceof NotionError || error instanceof NotionOnlyContentError) return error.message;
  console.error("Monomind Sync for Notion", error);
  const message = error instanceof Error ? error.message : String(error);
  return /net::|network|ENOTFOUND|ECONN|offline/i.test(message) ? "Could not reach Notion. Check your internet connection." : `Something went wrong: ${message}`;
}
