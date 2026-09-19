import { invoke, listen } from './tauriInvoke';
import type { HardwareInfo, HfModel, HfModelFile, HfModelDetails, HfDownloadProgress, HfDownloadStatus, OptimizationSettings, ChatOptions } from './types';
import type { ReleaseManifest } from './release';

// Type definitions matching Rust structs
export interface OllamaVersion {
  version: string;
}

export interface Model {
  name: string;
  size: number;
  modified_at: string;
  source?: string;
}

export interface LoadedModel {
  name: string;
  size: number;
}

export interface Conversation {
  id: string;
  model_name: string;
  title: string;
  created_at: string;
  updated_at: string;
}

export interface Message {
  id: string;
  conversation_id: string;
  role: string;
  content: string;
  created_at: string;
}

export interface ChatMessage {
  role: string;
  content: string;
}

export interface DownloadProgress {
  model_name: string;
  status: string;
  completed?: number;
  total?: number;
}

export interface ChatToken {
  conversation_id: string;
  content: string;
}

// Command wrappers
export async function checkOllamaHealth(): Promise<OllamaVersion> {
  return await invoke<OllamaVersion>('check_ollama_health');
}

export async function listModels(): Promise<Model[]> {
  return await invoke<Model[]>('list_models');
}

export async function getLoadedModel(): Promise<LoadedModel | null> {
  return await invoke<LoadedModel | null>('get_loaded_model');
}

export async function setClipboardText(text: string): Promise<void> {
  return await invoke<void>('set_clipboard_text', { text });
}

export async function fetchReleaseManifest(url?: string): Promise<ReleaseManifest> {
  return await invoke<ReleaseManifest>('fetch_release_manifest', { url: url ?? null });
}

export async function getConversations(dbPath: string): Promise<Conversation[]> {
  return await invoke<Conversation[]>('get_conversations', { dbPath });
}

export async function createConversation(
  dbPath: string,
  modelName: string,
  title: string
): Promise<Conversation> {
  return await invoke<Conversation>('create_conversation', {
    dbPath,
    modelName,
    title,
  });
}

export async function getMessages(
  dbPath: string,
  conversationId: string
): Promise<Message[]> {
  return await invoke<Message[]>('get_messages', {
    dbPath,
    conversationId,
  });
}

export async function pullModel(modelName: string, preferredQuantization?: string): Promise<void> {
  return await invoke<void>('pull_model', { modelName, preferredQuantization });
}

export async function updateConversation(
  dbPath: string,
  conversationId: string,
  modelName: string,
  title: string
): Promise<Conversation> {
  return await invoke<Conversation>('update_conversation', {
    dbPath,
    conversationId,
    modelName,
    title,
  });
}

export async function deleteConversation(
  dbPath: string,
  conversationId: string
): Promise<void> {
  return await invoke<void>('delete_conversation', {
    dbPath,
    conversationId,
  });
}

export async function pullModelWithRetry(modelName: string, preferredQuantization?: string): Promise<void> {
  return await invoke<void>('pull_model_with_retry', { modelName, preferredQuantization });
}

export async function sendChatMessage(
  dbPath: string,
  conversationId: string,
  modelName: string,
  messages: ChatMessage[],
  options?: ChatOptions,
  apiKeys?: Record<string, string | null>,
  provider?: string | null
): Promise<string> {
  return await invoke<string>('send_chat_message', {
    dbPath,
    conversationId,
    modelName,
    messages,
    options,
    apiKeys,
    provider: provider ?? null,
  });
}

export async function stopChatGeneration(requestId?: string): Promise<void> {
  return await invoke<void>('stop_chat_generation', { requestId: requestId ?? null });
}

export async function deleteModel(modelName: string): Promise<void> {
  return await invoke<void>('delete_model', { modelName });
}

export async function saveMessage(
  dbPath: string,
  conversationId: string,
  role: string,
  content: string
): Promise<Message> {
  return await invoke<Message>('save_message', {
    dbPath,
    conversationId,
    role,
    content,
  });
}

export async function saveMessageWithId(
  dbPath: string,
  id: string,
  conversationId: string,
  role: string,
  content: string
): Promise<Message> {
  return await invoke<Message>('save_message_with_id', {
    dbPath,
    id,
    conversationId,
    role,
    content,
  });
}

export async function updateMessage(
  dbPath: string,
  messageId: string,
  content: string
): Promise<Message> {
  return await invoke<Message>('update_message', {
    dbPath,
    messageId,
    content,
  });
}

export async function deleteMessage(
  dbPath: string,
  messageId: string
): Promise<void> {
  return await invoke<void>('delete_message', {
    dbPath,
    messageId,
  });
}

// Event listeners
export function listenToDownloadProgress(
  callback: (progress: DownloadProgress) => void
): Promise<() => void> {
  return listen<DownloadProgress>('download-progress', (event) => {
    callback(event.payload);
  });
}

export function listenToChatToken(
  callback: (token: ChatToken) => void
): Promise<() => void> {
  return listen<ChatToken>('chat-token', (event) => {
    callback(event.payload);
  });
}

// Hardware detection commands
export async function detectHardware(): Promise<HardwareInfo> {
  return await invoke<HardwareInfo>('detect_hardware');
}

// Document parsing commands.
// Always returns a string suitable for LLM context: either extracted text or a
// short note when the format cannot be read (backend never hard-fails for
// unsupported types). Pass bytes as a number[] so Tauri IPC serializes reliably
// across platforms (raw Uint8Array is not always accepted as Vec<u8>).
export async function parseDocument(name: string, data: Uint8Array): Promise<string> {
  return await invoke<string>('parse_document', {
    name,
    data: Array.from(data),
  });
}

// HuggingFace commands
export async function searchHfModels(
  query: string,
  page: number,
  hfToken?: string
): Promise<HfModel[]> {
  return await invoke<HfModel[]>('search_hf_models', {
    query,
    page,
    hfToken,
  });
}

export async function getHfModelFiles(
  repoId: string,
  hfToken?: string
): Promise<HfModelFile[]> {
  return await invoke<HfModelFile[]>('get_hf_model_files', {
    repoId,
    hfToken,
  });
}

export async function getHfModelDetails(
  repoId: string,
  hfToken?: string
): Promise<HfModelDetails> {
  return await invoke<HfModelDetails>('get_hf_model_details', {
    repoId,
    hfToken,
  });
}

export async function downloadHfModel(
  repoId: string,
  filename: string,
  modelName: string,
  hfToken?: string
): Promise<void> {
  return await invoke<void>('download_hf_model', {
    repoId,
    filename,
    modelName,
    hfToken,
  });
}

export async function cancelHfDownload(modelName: string): Promise<void> {
  return await invoke<void>('cancel_hf_download', { modelName });
}

export async function pauseHfDownload(modelName: string): Promise<void> {
  return await invoke<void>('pause_hf_download', { modelName });
}

export async function validateHfToken(token: string): Promise<string> {
  return await invoke<string>('validate_hf_token', { token });
}

// Optimization settings commands
export async function getOptimizationSettings(
  dbPath: string
): Promise<OptimizationSettings> {
  return await invoke<OptimizationSettings>('get_optimization_settings', {
    dbPath,
  });
}

export async function saveOptimizationSettings(
  dbPath: string,
  settings: OptimizationSettings
): Promise<void> {
  return await invoke<void>('save_optimization_settings', {
    dbPath,
    settings,
  });
}

export async function getModelsRootPath(dbPath: string): Promise<string> {
  return await invoke<string>('get_models_root_path', { dbPath });
}

export async function setModelsRootPath(dbPath: string, path: string): Promise<void> {
  return await invoke<void>('set_models_root_path', { dbPath, path });
}

export async function addExternalModelPath(dbPath: string, path: string, label?: string): Promise<import('./types').ExternalModelPath> {
  return await invoke<import('./types').ExternalModelPath>('add_external_model_path', { dbPath, path, label: label || null });
}

export async function removeExternalModelPath(dbPath: string, id: number): Promise<void> {
  return await invoke<void>('remove_external_model_path', { dbPath, id });
}

export async function getExternalModelPaths(dbPath: string): Promise<import('./types').ExternalModelPath[]> {
  return await invoke<import('./types').ExternalModelPath[]>('get_external_model_paths', { dbPath });
}

// Event listeners for HuggingFace downloads
export function listenToHfDownloadProgress(
  callback: (progress: HfDownloadProgress) => void
): Promise<() => void> {
  return listen<HfDownloadProgress>('hf-download-progress', (event) => {
    callback(event.payload);
  });
}

export function listenToHfDownloadStatus(
  callback: (status: HfDownloadStatus) => void
): Promise<() => void> {
  return listen<HfDownloadStatus>('hf-download-status', (event) => {
    callback(event.payload);
  });
}

export async function getModelRecommendations(
  ramGb: number,
  vramGb: number,
  usableRamGb: number | undefined,
  usableVramGb: number | undefined,
  useCase: string,
  apiKey?: string,
  provider?: string,
  model?: string,
  hfToken?: string
) {
  console.log('[tauri.ts] getModelRecommendations called with:', {
    ramGb,
    vramGb,
    usableRamGb,
    usableVramGb,
    useCase,
    hasApiKey: !!apiKey,
    provider,
    model,
    hasHfToken: !!hfToken
  });
  
  try {
    console.log('[tauri.ts] Invoking get_model_recommendations...');
    const result = await invoke('get_model_recommendations', {
      ramGb,
      vramGb,
      usableRamGb,
      usableVramGb,
      useCase,
      apiKey,
      provider: provider || 'openrouter',
      model: model || undefined,
      hfToken: hfToken || undefined,
    });
    console.log('[tauri.ts] Got result:', result);
    return result;
  } catch (error) {
    console.error('[tauri.ts] Invoke failed:', error);
    throw error;
  }
}

export async function ollamaChat(
  modelName: string,
  messages: ChatMessage[]
): Promise<string> {
  const result = await invoke<{ response: string }>('ollama_chat', {
    modelName,
    messages,
  });
  return result.response;
}

export function listenToWizardStatus(
  callback: (status: string) => void
): Promise<() => void> {
  return listen<string>('wizard-status', (event) => {
    callback(event.payload);
  });
}
