const deletedMessageIds = new Set<string>();
const DELETED_IDS_MAX = 5_000;
const DELETED_IDS_TRIM = 1_000;

export function clearQChatDeletedMessageIds(): void {
  deletedMessageIds.clear();
}

export function markQChatCacheDeleted(messageIds: string[]): void {
  for (const raw of messageIds) {
    const id = String(raw || '').trim();
    if (id) deletedMessageIds.add(id);
  }
  if (deletedMessageIds.size > DELETED_IDS_MAX) {
    let trimmed = 0;
    for (const oldId of deletedMessageIds) {
      deletedMessageIds.delete(oldId);
      trimmed += 1;
      if (trimmed >= DELETED_IDS_TRIM) break;
    }
  }
}

export function isQChatCacheDeleted(id: string): boolean {
  const key = String(id || '').trim();
  return key ? deletedMessageIds.has(key) : false;
}
