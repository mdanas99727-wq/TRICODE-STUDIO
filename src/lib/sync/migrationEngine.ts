/**
 * Phase 9 — First-login Local-to-Cloud Migration & Reconciliation Engine.
 *
 * Guarantees:
 * - Detects pre-existing local records before uploading anything.
 * - Requires EXPLICIT user confirmation before transferring local API keys/secrets to cloud.
 * - Never deletes local records until cloud persistence is explicitly confirmed.
 */

import type { AiRouterConfig, GeminiKeyPoolConfig, MemoryEntry, PromptTemplate, ChatThread, WorkspaceProject } from '../../shared/types.js';
import type { ExtensionPersistedState } from '../extensions/extensionStore.js';

export interface MigrationSummary {
  hasLocalData: boolean;
  localSecretKeyCount: number;
  localRouterEntryCount: number;
  localMemoryCount: number;
  localExtensionCount: number;
  localPromptCount: number;
  localChatCount: number;
  localWorkspaceCount: number;
  cloudSecretExists: boolean;
  cloudRecordCounts: {
    memories: number;
    prompts: number;
    chats: number;
    workspaces: number;
    extensions: number;
    keyPools: number;
  };
  requiresSecretConfirmation: boolean;
}

export function buildMigrationSummary(params: {
  geminiPool: GeminiKeyPoolConfig;
  aiRouter: AiRouterConfig;
  memories: MemoryEntry[];
  extensions: ExtensionPersistedState;
  prompts: PromptTemplate[];
  chats: ChatThread[];
  workspaces: WorkspaceProject[];
  cloudSecretExists: boolean;
  cloudRecordCounts: MigrationSummary['cloudRecordCounts'];
}): MigrationSummary {
  const localGeminiKeys = (params.geminiPool.keys || []).filter((k) => k.apiKey?.trim()).length;
  const localRouterKeys = (params.aiRouter.entries || []).filter((e) => e.apiKey?.trim()).length;
  const localSecretKeyCount = Math.max(localGeminiKeys, localRouterKeys);
  const localMemoryCount = (params.memories || []).filter((m) => !m.deletedAt).length;
  const localExtensionCount =
    (params.extensions.importedSkills?.length || 0) +
    (params.extensions.importedAgents?.length || 0) +
    (params.extensions.importedCommands?.length || 0) +
    (params.extensions.importedHooks?.length || 0) +
    (params.extensions.importedMcpServers?.length || 0) +
    (params.extensions.importedPlugins?.length || 0);
  const localPromptCount = (params.prompts || []).length;
  const localChatCount = (params.chats || []).filter((c) => c.messages?.length > 0).length;
  const localWorkspaceCount = (params.workspaces || []).filter((w) => w.source !== 'local').length;

  const hasLocalData =
    localSecretKeyCount > 0 ||
    localMemoryCount > 0 ||
    localExtensionCount > 0 ||
    localChatCount > 0;

  return {
    hasLocalData,
    localSecretKeyCount,
    localRouterEntryCount: (params.aiRouter.entries || []).length,
    localMemoryCount,
    localExtensionCount,
    localPromptCount,
    localChatCount,
    localWorkspaceCount,
    cloudSecretExists: params.cloudSecretExists,
    cloudRecordCounts: params.cloudRecordCounts,
    requiresSecretConfirmation: localSecretKeyCount > 0,
  };
}

export function canSafelyClearLocalSecretBackup(confirmedCloudWrite: boolean, userRequestedClear: boolean): boolean {
  return confirmedCloudWrite === true && userRequestedClear === true;
}
