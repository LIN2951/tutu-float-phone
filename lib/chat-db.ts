import {reportStorageFailure} from "./kv-db";
// lib/chat-db.ts
// IndexedDB persistence layer for chat data using Dexie.js.
// Provides async persistence behind the synchronous in-memory cache in chat-storage.ts.

import Dexie from "dexie";
import type { ChatMessage, ChatSession, ChatContact } from "./chat-storage";

// ── Database Schema ──────────────────────────────

class ChatDatabase extends Dexie {
    messages!: Dexie.Table<ChatMessage, string>;
    sessions!: Dexie.Table<ChatSession, string>;
    contacts!: Dexie.Table<ChatContact, string>;

    constructor() {
        super("AiPhoneChatDB");
        this.version(1).stores({
            messages: "id, sessionId, createdAt",
            sessions: "id, contactId",
            contacts: "id, characterId",
        });
    }
}

export const chatDb = new ChatDatabase();

// ── Initialization + Migration from localStorage ──

const LS_MESSAGES_KEY = "ai_phone_chat_messages_v1";
const LS_SESSIONS_KEY = "ai_phone_chat_sessions_v1";
const LS_CONTACTS_KEY = "ai_phone_chat_contacts_v1";
const LS_MIGRATED_FLAG = "ai_phone_idb_migrated_v1";

const CHAT_RECOVERY_DB = "AiPhoneChatRecoveryDB";
const CHAT_RECOVERY_SNAPSHOT_ID = "latest";

async function saveChatRecoverySnapshot(data: { messages: ChatMessage[]; sessions: ChatSession[]; contacts: ChatContact[] }): Promise<void> {
    if (data.messages.length + data.sessions.length + data.contacts.length === 0) return;
    const recovery = new Dexie(CHAT_RECOVERY_DB);
    recovery.version(2).stores({ snapshots: "id, createdAt", messages: "id, sessionId, createdAt", sessions: "id, contactId", contacts: "id, characterId" });
    try {
        await recovery.open();
        await recovery.transaction("rw", recovery.table("messages"), recovery.table("sessions"), recovery.table("contacts"), recovery.table("snapshots"), async () => {
            await recovery.table("messages").clear();
            await recovery.table("sessions").clear();
            await recovery.table("contacts").clear();
            if (data.messages.length) await recovery.table("messages").bulkPut(data.messages);
            if (data.sessions.length) await recovery.table("sessions").bulkPut(data.sessions);
            if (data.contacts.length) await recovery.table("contacts").bulkPut(data.contacts);
            await recovery.table('snapshots').put({ id: CHAT_RECOVERY_SNAPSHOT_ID, createdAt: Date.now() });
        });
    } finally { recovery.close(); }
}

async function restoreChatRecoverySnapshot(): Promise<{ messages: ChatMessage[]; sessions: ChatSession[]; contacts: ChatContact[] } | null> {
    const recovery = new Dexie(CHAT_RECOVERY_DB);
    recovery.version(1).stores({ snapshots: "id, createdAt" });
    try {
        await recovery.open();
        const snapshot = await recovery.table("snapshots").get(CHAT_RECOVERY_SNAPSHOT_ID);
        if (!snapshot) return null;
        const [messages, sessions, contacts] = await Promise.all([recovery.table("messages").toArray(), recovery.table("sessions").toArray(), recovery.table("contacts").toArray()]);
        const data = { messages: messages as ChatMessage[], sessions: sessions as ChatSession[], contacts: contacts as ChatContact[] };
        if (data.messages.length + data.sessions.length + data.contacts.length === 0) return null;
        await chatDb.transaction("rw", chatDb.messages, chatDb.sessions, chatDb.contacts, async () => {
            await chatDb.messages.bulkPut(data.messages);
            await chatDb.sessions.bulkPut(data.sessions);
            await chatDb.contacts.bulkPut(data.contacts);
        });
        console.warn("[ChatDB] Restored empty live DB from recovery snapshot.");
        return data;
    } finally { recovery.close(); }
}


function mirrorRecoveryWrite(work: () => Promise<unknown>): void {
    work().catch(err => { console.warn("[ChatDB] Recovery mirror write failed:", err); reportStorageFailure(err); });
}
async function checkpointChatData(data: { messages: ChatMessage[]; sessions: ChatSession[]; contacts: ChatContact[] }): Promise<void> {
    await saveChatRecoverySnapshot(data).catch(err => { console.warn('[ChatDB] Recovery snapshot write failed:', err); reportStorageFailure(err); });
}

/**
 * Initialize IndexedDB and migrate data from localStorage if needed.
 * Returns the loaded data for the in-memory caches.
 */
export async function initChatDb(): Promise<{
    messages: ChatMessage[];
    sessions: ChatSession[];
    contacts: ChatContact[];
}> {
    if (typeof window === "undefined") {
        return { messages: [], sessions: [], contacts: [] };
    }

    const alreadyMigrated = window.localStorage.getItem(LS_MIGRATED_FLAG);

    if (!alreadyMigrated) {
        // ── 防误清防线 ──────────────────────────────────────────
        // 迁移标记在易失的 localStorage，真实数据在更持久的 IndexedDB。标记可能
        // 单独消失（清「缓存」、隐私工具、配额逐出）。这里任何一步出错（包括
        // localStorage 配额满导致 setItem 抛错）都绝不允许落入下方「全新安装」的
        // 迁移分支——那个分支会把空的 localStorage 当成真数据返回并删掉旧键，
        // 水合后的第一次全量保存（dbReplaceSessions = clear + put）就会把
        // IndexedDB 里的真实会话/联系人整表清掉，也就是「小手机全部变成初始
        // 状态」的事故。
        let indexedDbHasData = false;
        try {
            const existingCount =
                (await chatDb.messages.count()) +
                (await chatDb.sessions.count()) +
                (await chatDb.contacts.count());
            indexedDbHasData = existingCount > 0;
        } catch (err) {
            // 探测失败（被占用/配额/瞬时错误）≠ 空库：改走带重试的 IndexedDB
            // 直读；仍失败就抛错保持「未水合」状态——所有写路径会自动退化为
            // 只增不改（见 chat-storage.ts），宁可见空也不能用空数据覆盖真库。
            console.warn("[ChatDB] Pre-migration IndexedDB check failed; recovering directly:", err);
            const recovered = await loadFromIndexedDbWithRetries();
            if (recovered) {
                markMigrated();
                return recovered;
            }
            throw new Error(`[ChatDB] 无法读取本地聊天数据库（${
                err instanceof Error ? err.message : String(err)
            }），已保持未水合状态以避免覆盖真实数据`);
        }

        if (indexedDbHasData) {
            const [messages, sessions, contacts] = await Promise.all([
                chatDb.messages.toArray(),
                chatDb.sessions.toArray(),
                chatDb.contacts.toArray(),
            ]);
            // 标记写失败（localStorage 配额满）只是性能问题，绝不能连带
            // 丢弃已读出的 IndexedDB 数据。
            markMigrated();
            const data = { messages, sessions, contacts };
            await checkpointChatData(data);
            console.log(`[ChatDB] Migration flag missing but IndexedDB has data; reusing it: ${messages.length} messages, ${sessions.length} sessions, ${contacts.length} contacts`);
            return data;
        }

        // First run after migration: move localStorage data → IndexedDB
        try {
            const rawMessages = window.localStorage.getItem(LS_MESSAGES_KEY);
            const rawSessions = window.localStorage.getItem(LS_SESSIONS_KEY);
            const rawContacts = window.localStorage.getItem(LS_CONTACTS_KEY);

            const lsMessages: ChatMessage[] = rawMessages ? JSON.parse(rawMessages) : [];
            const lsSessions: ChatSession[] = rawSessions ? JSON.parse(rawSessions) : [];
            const lsContacts: ChatContact[] = rawContacts ? JSON.parse(rawContacts) : [];

            // If migration metadata and the legacy payload are both gone, recover
            // the last known-good copy instead of silently initializing empty data.
            if (lsMessages.length + lsSessions.length + lsContacts.length === 0) {
                const recovered = await restoreChatRecoverySnapshot();
                if (recovered) { markMigrated(); return recovered; }
            }

            if (lsMessages.length > 0) {
                await chatDb.messages.bulkPut(lsMessages);
            }
            if (lsSessions.length > 0) {
                await chatDb.sessions.bulkPut(lsSessions);
            }
            if (lsContacts.length > 0) {
                await chatDb.contacts.bulkPut(lsContacts);
            }

            // Mark as migrated and remove old localStorage data
            window.localStorage.setItem(LS_MIGRATED_FLAG, "1");
            window.localStorage.removeItem(LS_MESSAGES_KEY);
            window.localStorage.removeItem(LS_SESSIONS_KEY);
            window.localStorage.removeItem(LS_CONTACTS_KEY);

            const migrated = { messages: lsMessages, sessions: lsSessions, contacts: lsContacts };
            await checkpointChatData(migrated);
            console.log(`[ChatDB] Migrated from localStorage: ${lsMessages.length} messages, ${lsSessions.length} sessions, ${lsContacts.length} contacts`);
            return migrated;
        } catch (err) {
            console.error("[ChatDB] Migration failed, falling back to localStorage:", err);
            // If migration fails, load from localStorage as fallback
            const fallbackMessages: ChatMessage[] = safeParse(window.localStorage.getItem(LS_MESSAGES_KEY));
            const fallbackSessions: ChatSession[] = safeParse(window.localStorage.getItem(LS_SESSIONS_KEY));
            const fallbackContacts: ChatContact[] = safeParse(window.localStorage.getItem(LS_CONTACTS_KEY));
            return { messages: fallbackMessages, sessions: fallbackSessions, contacts: fallbackContacts };
        }
    }

    // An unexpectedly empty live DB is not assumed to be a fresh install.
    const loaded = await loadFromIndexedDbWithRetries();
    if (!loaded) throw new Error("[ChatDB] Failed to load after 3 attempts");
    if (alreadyMigrated && loaded.messages.length + loaded.sessions.length + loaded.contacts.length === 0) {
        const recovered = await restoreChatRecoverySnapshot();
        if (recovered) { markMigrated(); return recovered; }
    }
    await checkpointChatData(loaded);
    return loaded;
}

/** 写迁移标记；失败（如 localStorage 配额满）只是性能问题，不应升级成数据事故。 */
function markMigrated(): void {
    try {
        window.localStorage.setItem(LS_MIGRATED_FLAG, "1");
    } catch (err) {
        console.warn("[ChatDB] Failed to persist migration flag:", err);
    }
}

/** 从 IndexedDB 读取全部数据，失败重试最多 3 次；全部失败返回 null（由调用方决定是否抛错）。 */
async function loadFromIndexedDbWithRetries(): Promise<{
    messages: ChatMessage[];
    sessions: ChatSession[];
    contacts: ChatContact[];
} | null> {
    let lastErr: unknown;
    for (let attempt = 0; attempt < 3; attempt++) {
        try {
            const [messages, sessions, contacts] = await Promise.all([
                chatDb.messages.toArray(),
                chatDb.sessions.toArray(),
                chatDb.contacts.toArray(),
            ]);
            console.log(`[ChatDB] Loaded from IndexedDB: ${messages.length} messages, ${sessions.length} sessions, ${contacts.length} contacts`);
            return { messages, sessions, contacts };
        } catch (err) {
            lastErr = err;
            console.warn(`[ChatDB] Load attempt ${attempt + 1}/3 failed:`, err);
            if (attempt < 2) {
                await new Promise(r => setTimeout(r, 300 * (attempt + 1)));
                try { if (!chatDb.isOpen()) await chatDb.open(); } catch {}
            }
        }
    }
    console.error("[ChatDB] All load attempts failed:", lastErr);
    return null;
}

function safeParse<T>(raw: string | null): T[] {
    try { return raw ? JSON.parse(raw) : []; } catch { return []; }
}

// ── Async persistence helpers (fire-and-forget) ──

export function dbPutMessage(msg: ChatMessage, onCommitted?:()=>void): void {
    pendingMessages.set(msg.id,msg);
    chatDb.messages.put(msg).then(()=>{if(pendingMessages.get(msg.id)===msg)pendingMessages.delete(msg.id);onCommitted?.();}).catch(err => { console.warn("[ChatDB] put message failed:",err);reportStorageFailure(err); });
    mirrorRecoveryWrite(async () => { const db = new Dexie(CHAT_RECOVERY_DB); db.version(2).stores({ snapshots: "id, createdAt", messages: "id, sessionId, createdAt", sessions: "id, contactId", contacts: "id, characterId" }); try { await db.table("messages").put(msg); } finally { db.close(); } });
}

export function dbPutMessages(msgs: ChatMessage[]): void {
    chatDb.messages.bulkPut(msgs).catch(err => { console.warn("[ChatDB] bulkPut messages failed:",err);reportStorageFailure(err); });
    mirrorRecoveryWrite(async () => { const db = new Dexie(CHAT_RECOVERY_DB); db.version(2).stores({ snapshots: "id, createdAt", messages: "id, sessionId, createdAt", sessions: "id, contactId", contacts: "id, characterId" }); try { await db.table("messages").bulkPut(msgs); } finally { db.close(); } });
}

// 可等待、错误上抛、分块提交的批量写入。导入聊天记录这类大批量落库必须
// 感知真实结果（配额满/写入失败要能反馈给用户），且分块避免巨型单事务
// 卡死主线程；每块之间自然让出事件循环，页面保持可响应。
const DB_BULK_PUT_CHUNK = 2000;
export async function dbBulkPutMessages(msgs: ChatMessage[]): Promise<void> {
    if (msgs.length === 0) return;
    for (let start = 0; start < msgs.length; start += DB_BULK_PUT_CHUNK) {
        await chatDb.messages.bulkPut(msgs.slice(start, start + DB_BULK_PUT_CHUNK));
    }
    const db = new Dexie(CHAT_RECOVERY_DB);
    db.version(2).stores({ snapshots: "id, createdAt", messages: "id, sessionId, createdAt", sessions: "id, contactId", contacts: "id, characterId" });
    try { for (let start = 0; start < msgs.length; start += DB_BULK_PUT_CHUNK) await db.table("messages").bulkPut(msgs.slice(start, start + DB_BULK_PUT_CHUNK)); } finally { db.close(); }
}

export function dbDeleteMessage(id: string): void {
    pendingMessages.delete(id);
    chatDb.messages.delete(id).catch(err => { console.warn("[ChatDB] delete message failed:",err);reportStorageFailure(err); });
    mirrorRecoveryWrite(async () => { const db = new Dexie(CHAT_RECOVERY_DB); db.version(2).stores({ snapshots: "id, createdAt", messages: "id, sessionId, createdAt", sessions: "id, contactId", contacts: "id, characterId" }); try { await db.table("messages").delete(id); } finally { db.close(); } });
}

export function dbDeleteMessagesBySession(sessionId: string): void {
    for(const [id,m] of pendingMessages)if(m.sessionId===sessionId)pendingMessages.delete(id);
    chatDb.messages.where("sessionId").equals(sessionId).delete()
        .catch(err => { console.warn("[ChatDB] delete session messages failed:",err);reportStorageFailure(err); });
    mirrorRecoveryWrite(async () => { const db = new Dexie(CHAT_RECOVERY_DB); db.version(2).stores({ snapshots: "id, createdAt", messages: "id, sessionId, createdAt", sessions: "id, contactId", contacts: "id, characterId" }); try { await db.table("messages").where("sessionId").equals(sessionId).delete(); } finally { db.close(); } });
}

export function dbDeleteMessagesByIds(ids: string[]): void {
    for(const id of ids)pendingMessages.delete(id);
    chatDb.messages.bulkDelete(ids).catch(err => { console.warn("[ChatDB] bulkDelete messages failed:",err);reportStorageFailure(err); });
    mirrorRecoveryWrite(async () => { const db = new Dexie(CHAT_RECOVERY_DB); db.version(2).stores({ snapshots: "id, createdAt", messages: "id, sessionId, createdAt", sessions: "id, contactId", contacts: "id, characterId" }); try { await db.table("messages").bulkDelete(ids); } finally { db.close(); } });
}

export function dbPutSession(session: ChatSession): void {
    chatDb.sessions.put(session).catch(err => { console.warn("[ChatDB] put session failed:",err);reportStorageFailure(err); });
    mirrorRecoveryWrite(async () => { const db = new Dexie(CHAT_RECOVERY_DB); db.version(2).stores({ snapshots: "id, createdAt", messages: "id, sessionId, createdAt", sessions: "id, contactId", contacts: "id, characterId" }); try { await db.table("sessions").put(session); } finally { db.close(); } });
}

export function dbPutSessions(sessions: ChatSession[]): void {
    chatDb.sessions.bulkPut(sessions).catch(err => { console.warn("[ChatDB] bulkPut sessions failed:",err);reportStorageFailure(err); });
    mirrorRecoveryWrite(async () => { const db = new Dexie(CHAT_RECOVERY_DB); db.version(2).stores({ snapshots: "id, createdAt", messages: "id, sessionId, createdAt", sessions: "id, contactId", contacts: "id, characterId" }); try { await db.table("sessions").bulkPut(sessions); } finally { db.close(); } });
}

export function dbReplaceSessions(sessions: ChatSession[]): void {
    chatDb.transaction("rw", chatDb.sessions, async () => {
        await chatDb.sessions.clear();
        await chatDb.sessions.bulkPut(sessions);
    }).catch(err => { console.warn("[ChatDB] replace sessions failed:",err);reportStorageFailure(err); });
    mirrorRecoveryWrite(async () => { const db = new Dexie(CHAT_RECOVERY_DB); db.version(2).stores({ snapshots: "id, createdAt", messages: "id, sessionId, createdAt", sessions: "id, contactId", contacts: "id, characterId" }); try { await db.transaction("rw", db.table("sessions"), async () => { await db.table("sessions").clear(); await db.table("sessions").bulkPut(sessions); }); } finally { db.close(); } });
}

export function dbDeleteSession(id: string): void {
    chatDb.sessions.delete(id).catch(err => { console.warn("[ChatDB] delete session failed:",err);reportStorageFailure(err); });
    mirrorRecoveryWrite(async () => { const db = new Dexie(CHAT_RECOVERY_DB); db.version(2).stores({ snapshots: "id, createdAt", messages: "id, sessionId, createdAt", sessions: "id, contactId", contacts: "id, characterId" }); try { await db.table("sessions").delete(id); } finally { db.close(); } });
}

export function dbPutContacts(contacts: ChatContact[]): void {
    chatDb.contacts.bulkPut(contacts).catch(err => { console.warn("[ChatDB] bulkPut contacts failed:",err);reportStorageFailure(err); });
    mirrorRecoveryWrite(async () => { const db = new Dexie(CHAT_RECOVERY_DB); db.version(2).stores({ snapshots: "id, createdAt", messages: "id, sessionId, createdAt", sessions: "id, contactId", contacts: "id, characterId" }); try { await db.table("contacts").bulkPut(contacts); } finally { db.close(); } });
}

export function dbClearContacts(): void {
    chatDb.contacts.clear().catch(err => { console.warn("[ChatDB] clear contacts failed:",err);reportStorageFailure(err); });
    mirrorRecoveryWrite(async () => { const db = new Dexie(CHAT_RECOVERY_DB); db.version(2).stores({ snapshots: "id, createdAt", messages: "id, sessionId, createdAt", sessions: "id, contactId", contacts: "id, characterId" }); try { await db.table("contacts").clear(); } finally { db.close(); } });
}

export function dbReplaceContacts(contacts: ChatContact[]): void {
    chatDb.transaction("rw", chatDb.contacts, async () => {
        await chatDb.contacts.clear();
        await chatDb.contacts.bulkPut(contacts);
    }).catch(err => { console.warn("[ChatDB] replaceContacts failed:",err);reportStorageFailure(err); });
    mirrorRecoveryWrite(async () => { const db = new Dexie(CHAT_RECOVERY_DB); db.version(2).stores({ snapshots: "id, createdAt", messages: "id, sessionId, createdAt", sessions: "id, contactId", contacts: "id, characterId" }); try { await db.transaction("rw", db.table("contacts"), async () => { await db.table("contacts").clear(); await db.table("contacts").bulkPut(contacts); }); } finally { db.close(); } });
}

const pendingMessages=new Map<string,ChatMessage>();
export async function flushPendingChatMessages(){for(const [id,message] of pendingMessages){await chatDb.messages.put(message); const db = new Dexie(CHAT_RECOVERY_DB); db.version(2).stores({ snapshots: "id, createdAt", messages: "id, sessionId, createdAt", sessions: "id, contactId", contacts: "id, characterId" }); try { await db.table("messages").put(message); } finally { db.close(); } if(pendingMessages.get(id)===message)pendingMessages.delete(id); }}
