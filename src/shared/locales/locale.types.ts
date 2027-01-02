/**
 * en.json과 동기화되는 번역 키 구조 타입 정의.
 * 새 키 추가 시 이 파일도 수동 업데이트 필요.
 */

export interface TranslationSettingsConnectionsLanguageOption {
  en: string;
  ko: string;
  ja: string;
  zh: string;
  'zh-tw': string;
  es: string;
  pt: string;
  de: string;
  fr: string;
  ru: string;
  it: string;
  system: string;
}

export interface TranslationSettingsConnectionsLanguage {
  name: string;
  desc: string;
  llmRequired: string;
  option: TranslationSettingsConnectionsLanguageOption;
  current: string;
  deleteCache: string;
  deleteCacheTooltip: string;
  deleteCacheTitle: string;
  deleteCacheConfirm: string;
}

export interface TranslationSettingsConnectionsApiKey {
  name: string;
  mobileLocalWarning: string;
  useNativeToolsName: string;
  useNativeToolsDesc: string;
  addConnection: string;
  apiKey: string;
  endpointUrl: string;
  hiddenDesc: string;
  testConnection: string;
  testing: string;
  deleteConnection: string;
  connected: string;
  notConnected: string;
  selectModel: string;
  endpointPlaceholder: string;
  success: string;
  fail: string;
  noModels: string;
}

export interface TranslationSettingsConnectionsRagEngine {
  name: string;
  desc: string;
  privacyNotice: string;
  mobileWarning: string;
}

export interface TranslationSettingsConnectionsCustomEmbedding {
  name: string;
  desc: string;
  auto: string;
  guide: string;
  localWarn: string;
  mobileWarn: string;
}

export interface TranslationSettingsConnectionsLocalEmbeddingWebgpu {
  name: string;
  desc: string;
  optionAuto: string;
  optionWebgpu: string;
  optionWasm: string;
  statusAvailable: string;
  statusAutoActive: string;
  statusAutoCpuFallback: string;
  statusCrashDisabled: string;
  statusForcedCpu: string;
  statusUnavailable: string;
  retryButton: string;
  fallbackNotice: string;
}

export interface TranslationSettingsConnectionsQuickActionProvider {
  name: string;
  desc: string;
}

export interface TranslationSettingsConnectionsQuickActionModel {
  name: string;
  desc: string;
  noneSelected: string;
  reasoningWarning: string;
}

export interface TranslationSettingsConnectionsTaskModel {
  name: string;
  desc: string;
  noneSelected: string;
}

export interface TranslationSettingsConnectionsRerankerModel {
  name: string;
  desc: string;
  noneSelected: string;
}

export interface TranslationSettingsConnectionsConnectionStatus {
  noConnection: string;
  availableModelsCount: string;
  localModelsDisabled: string;
  connectedCountLabel: string;
  success: string;
  syncFail: string;
  mcpDisconnected: string;
  mcpConnected: string;
  connected: string;
}

export interface TranslationSettingsConnections {
  title: string;
  singleLineTitle: string;
  provider: string;
  language: TranslationSettingsConnectionsLanguage;
  apiKey: TranslationSettingsConnectionsApiKey;
  ragEngine: TranslationSettingsConnectionsRagEngine;
  customEmbedding: TranslationSettingsConnectionsCustomEmbedding;
  localEmbeddingWebgpu: TranslationSettingsConnectionsLocalEmbeddingWebgpu;
  quickActionProvider: TranslationSettingsConnectionsQuickActionProvider;
  quickActionModel: TranslationSettingsConnectionsQuickActionModel;
  taskModel: TranslationSettingsConnectionsTaskModel;
  rerankerModel: TranslationSettingsConnectionsRerankerModel;
  connectionStatus: TranslationSettingsConnectionsConnectionStatus;
}

// MCP
export interface TranslationSettingsMcpAgentMode {
  name?: string;
  desc?: string;
  maxSteps?: string;
  maxStepsDesc?: string;
  respectRagExclusions?: string;
  respectRagExclusionsDesc?: string;
  readMode?: string;
  editMode?: string;
}

export interface TranslationSettingsMcpAgentSkillsTemplate {
  defaultDesc: string;
  whenToUseHeading: string;
  whenToUsePlaceholder: string;
  instructionsHeading: string;
  instructionsStep1: string;
  instructionsStep2: string;
  outputFormatHeading: string;
  outputFormatPlaceholder: string;
}

export interface TranslationSettingsMcpAgentSkills {
  title: string;
  desc: string;
  enableName: string;
  enableDesc: string;
  pathsName: string;
  pathsDesc: string;
  addPathPlaceholder: string;
  addPathBtn: string;
  removePathTooltip: string;
  invalidPathNotice: string;
  duplicatePathNotice: string;
  createSkillBtn: string;
  createModalTitle: string;
  createNameLabel: string;
  createNamePlaceholder: string;
  createDescLabel: string;
  createDescPlaceholder: string;
  createSubmitBtn: string;
  createInvalidName: string;
  createExistsError: string;
  createSuccessOpened: string;
  createSuccessHidden: string;
  rescanNotice: string;
  detectedTitle: string;
  emptyList: string;
  openSkillTooltip: string;
  openSkillNotFound: string;
  editModalTitle: string;
  editModalHint: string;
  editModalSaved: string;
  editModalSaveError: string;
  warningTooltip: string;
  ragExcludedHint: string;
  template: TranslationSettingsMcpAgentSkillsTemplate;
}

export interface TranslationSettingsMcpLocalServerEnable {
  name: string;
}

export interface TranslationSettingsMcpLocalServerPort {
  name: string;
  desc: string;
}

export interface TranslationSettingsMcpLocalServerToken {
  name: string;
  desc: string;
  regenerate: string;
}

export interface TranslationSettingsMcpLocalServerMaxRead {
  name: string;
  desc: string;
}

export interface TranslationSettingsMcpLocalServerSearchSnippet {
  name: string;
  desc: string;
}

export interface TranslationSettingsMcpLocalServerSearchMaxResults {
  name: string;
  desc: string;
}

export interface TranslationSettingsMcpLocalServerMaxAppend {
  name: string;
  desc: string;
}

export interface TranslationSettingsMcpLocalServerEnableShellCommands {
  name: string;
  desc: string;
}

export interface TranslationSettingsMcpLocalServerSyncCliMcp {
  name: string;
  desc: string;
  confirmTitle: string;
  confirmDesc: string;
}

export interface TranslationSettingsMcpLocalServerCleanupCliMcp {
  name: string;
  desc: string;
  button: string;
}

export interface TranslationSettingsMcpLocalServer {
  sectionTitle: string;
  desc: string;
  enable: TranslationSettingsMcpLocalServerEnable;
  port: TranslationSettingsMcpLocalServerPort;
  token: TranslationSettingsMcpLocalServerToken;
  guide: string;
  maxRead: TranslationSettingsMcpLocalServerMaxRead;
  searchSnippet: TranslationSettingsMcpLocalServerSearchSnippet;
  searchMaxResults: TranslationSettingsMcpLocalServerSearchMaxResults;
  maxAppend: TranslationSettingsMcpLocalServerMaxAppend;
  enableShellCommands: TranslationSettingsMcpLocalServerEnableShellCommands;
  syncCliMcp: TranslationSettingsMcpLocalServerSyncCliMcp;
  cleanupCliMcp: TranslationSettingsMcpLocalServerCleanupCliMcp;
}

export interface TranslationSettingsMcpExternalServerSseUrl {
  name: string;
  desc: string;
}

export interface TranslationSettingsMcpExternalServerToken {
  name: string;
  desc: string;
}

export interface TranslationSettingsMcpExternalServer {
  sectionTitle: string;
  desc: string;
  sseUrl: TranslationSettingsMcpExternalServerSseUrl;
  token: TranslationSettingsMcpExternalServerToken;
}

export interface TranslationSettingsMcp {
  title: string;
  singleLineTitle: string;
  agentMode?: TranslationSettingsMcpAgentMode;
  agentSkills?: TranslationSettingsMcpAgentSkills;
  addServer: string;
  serverName: string;
  enableDesc: string;
  deleteServer: string;
  emptyServers: string;
  localServerName: string;
  localServer: TranslationSettingsMcpLocalServer;
  externalServer: TranslationSettingsMcpExternalServer;
}

// Chat
export interface TranslationSettingsChatQuickSettings {
  systemPrompt: string;
  temperature: string;
  temperatureIgnoredHint: string;
  cliParamIgnoredHint: string;
  precise: string;
  balanced: string;
  creative: string;
  maxLength: string;
  short: string;
  medium: string;
  long: string;
  allSettings: string;
}

export interface TranslationSettingsChatSystemPrompt {
  name: string;
  desc: string;
  addPrompt: string;
  defaultName: string;
  variablesHint: string;
}

export interface TranslationSettingsChatHistory {
  name: string;
  desc: string;
  pathPlaceholder: string;
  savePath: string;
  savePathDesc: string;
  pathSanitizedWarning: string;
  folderFormat: string;
  folderFormatDesc: string;
  folderFormatPlaceholder: string;
  folderFormatPreview: string;
  folderFormatActiveProjectPreview: string;
  folderFormatInvalid: string;
  folderFormatPresetNone: string;
  folderFormatPresetYear: string;
  folderFormatPresetYearMonth: string;
  folderFormatPresetYearMonthDay: string;
  folderFormatPresetYearMonthDash: string;
  folderFormatPresetCustom: string;
  saveFail: string;
  loadFail: string;
  deleteSuccess: string;
  deleteFail: string;
  deleteConfirm: string;
  title: string;
  empty: string;
  unknownModel: string;
  exportSuccess: string;
  exportFail: string;
  exportToolTip: string;
  searchPlaceholder: string;
  rename: string;
  renameSuccess: string;
  renameFail: string;
}

export interface TranslationSettingsChatContext {
  activeNote: string;
  selectedText: string;
  folderFiles: string;
  activeNotePrefix: string;
  canvasFile: string;
  tagFiles: string;
  categoryActiveNote: string;
  categorySelection: string;
  categoryFolder: string;
  categoryFile: string;
  categoryTag: string;
  categoryUrl: string;
  categoryCanvas: string;
  categoryTitle: string;
  urlInputPlaceholder: string;
  urlInputPrompt: string;
  urlInputInvalid: string;
  includeNote: string;
  excludeNote: string;
  activeNoteNone: string;
  activeNoteExcluded: string;
  includedActiveNoteTooltip: string;
  noActiveNoteTooltip: string;
  excludedActiveNoteTooltip: string;
}

export interface TranslationSettingsChatSendMode {
  name: string;
  enter: string;
  ctrlEnter: string;
  mobileNote: string;
}

export interface TranslationSettingsChatQuickActionsDefaultsItem {
  name: string;
  prompt: string;
}

export interface TranslationSettingsChatQuickActionsDefaults {
  summarize: TranslationSettingsChatQuickActionsDefaultsItem;
  translate: TranslationSettingsChatQuickActionsDefaultsItem;
  explain: TranslationSettingsChatQuickActionsDefaultsItem;
}

export interface TranslationSettingsChatQuickActions {
  name: string;
  desc: string;
  add: string;
  actionName: string;
  actionPrompt: string;
  actionType: string;
  typeReplace: string;
  typeAppend: string;
  typeChat: string;
  newAction: string;
  deleteAction: string;
  slashHint: string;
  slashHintEmpty: string;
  defaults: TranslationSettingsChatQuickActionsDefaults;
}

export interface TranslationSettingsChatInlineTrigger {
  name: string;
  desc: string;
}

export interface TranslationSettingsChatEnableSelectionMiniIcon {
  name: string;
  desc: string;
}

export interface TranslationSettingsChatEnableAutocomplete {
  name: string;
  desc: string;
  needsTaskModel: string;
  mobileUnsupported: string;
  promptName: string;
  promptDesc: string;
  contextLengthName: string;
  contextLengthDesc: string;
  waitTimeName: string;
  waitTimeDesc: string;
}

export interface TranslationSettingsChatMemoryLimit {
  desc: string;
  limitType: string;
  autoSummary: string;
  turns: string;
  tokens: string;
  turnsLabel: string;
  turnsDesc: string;
  maxTokens: string;
}

export interface TranslationSettingsChatModelParams {
  tempLabel: string;
  tempDesc: string;
  maxOutput: string;
  maxOutputDesc: string;
  responseLang: string;
  responseLangDesc: string;
  responseLangAuto: string;
}

export interface TranslationSettingsChatStreaming {
  name: string;
  desc: string;
}

export interface TranslationSettingsChatPromptCaching {
  name: string;
  desc: string;
  geminiExplicitName: string;
  geminiExplicitDesc: string;
}

export interface TranslationSettingsChatReasoning {
  effortName: string;
  effortDesc: string;
  budgetName: string;
  budgetDesc: string;
  options: {
    auto: string;
    off: string;
    low: string;
    medium: string;
    high: string;
    xhigh: string;
    max: string;
  };
  short: {
    auto: string;
    off: string;
    low: string;
    medium: string;
    high: string;
    xhigh: string;
    max: string;
  };
  popupTitle: string;
  toolbarTooltip: string;
  summaryAuto: string;
  summaryOffOpenAIUnsupported: string;
  summaryOffOpenAIMinimal: string;
  summaryOffOpenAINone: string;
  summaryOffAnthropic: string;
  summaryOffAnthropicBetweenTools: string;
  summaryOffAnthropicUnsupported: string;
  summaryOffGeminiZero: string;
  summaryOffGeminiProMin: string;
  summaryOffGeminiLevel: string;
  summaryOffDeepSeek: string;
  summaryOpenAIEffort: string;
  summaryAnthropicManual: string;
  summaryAnthropicAdaptive: string;
  summaryGeminiBudget: string;
  summaryGeminiLevel: string;
  summaryDeepSeekEffort: string;
  summaryXaiEffort: string;
  summaryOffXaiNone: string;
  summaryGroqEffort: string;
  summaryOffGroqNone: string;
  summarySplitMulti: string;
  manualBudgetIgnoredHint: string;
}

export interface TranslationSettingsChatLongTermMemory {
  enableName: string;
  enableDesc: string;
  writeModeName: string;
  writeModeDesc: string;
  writeModeAuto: string;
  writeModeApproval: string;
  rootPathName: string;
  rootPathDesc: string;
  invalidPathNotice: string;
  ragExcludedHint: string;
  maxTokensName: string;
  maxTokensDesc: string;
  statusLoading: string;
  statusSummary: string;
  manageTitle: string;
  manageDesc: string;
  openGlobalBtn: string;
  openProjectBtn: string;
  clearProjectBtn: string;
  clearGlobalBtn: string;
  clearConfirmTitle: string;
  clearConfirmBtn: string;
  clearGlobalConfirm: string;
  clearProjectConfirm: string;
  clearSuccess: string;
}

export interface TranslationSettingsChat {
  quickSettings: TranslationSettingsChatQuickSettings;
  title: string;
  systemPrompt: TranslationSettingsChatSystemPrompt;
  history: TranslationSettingsChatHistory;
  longTermMemory: TranslationSettingsChatLongTermMemory;
  context: TranslationSettingsChatContext;
  sendMode: TranslationSettingsChatSendMode;
  quickActions: TranslationSettingsChatQuickActions;
  inlineTrigger: TranslationSettingsChatInlineTrigger;
  enableSelectionMiniIcon: TranslationSettingsChatEnableSelectionMiniIcon;
  enableAutocomplete: TranslationSettingsChatEnableAutocomplete;
  memoryLimit: TranslationSettingsChatMemoryLimit;
  modelParams: TranslationSettingsChatModelParams;
  streaming: TranslationSettingsChatStreaming;
  promptCaching: TranslationSettingsChatPromptCaching;
  reasoning: TranslationSettingsChatReasoning;
  timeout: {
    ttftLabel: string;
    ttftDesc: string;
    interTokenLabel: string;
    interTokenDesc: string;
  };
  emptyResponseFallback: string;
}

// RAG
export interface TranslationSettingsRagAutoIncludeActive {
  name: string;
}

export interface TranslationSettingsRagChunking {
  heading: string;
  groupChunking: string;
  groupRetrieval: string;
  parentSizeName: string;
  parentSizeDesc: string;
  parentOverlapName: string;
  parentOverlapDesc: string;
  childSizeName: string;
  childSizeDesc: string;
  childOverlapName: string;
  childOverlapDesc: string;
}

export interface TranslationSettingsRagTopK {
  name: string;
  desc: string;
  contextLimitWarning: string;
}

export interface TranslationSettingsRagSyncMode {
  name: string;
  desc: string;
  watch: string;
  manual: string;
  startup: string;
}

export interface TranslationSettingsRagMinSimilarity {
	name: string;
	desc: string;
}

export interface TranslationSettingsRagRelatedNotesMinSimilarity {
	name: string;
	desc: string;
}

export interface TranslationSettingsRagDuplicateThreshold {
	name: string;
	desc: string;
	manualName: string;
	manualDesc: string;
}

export interface TranslationSettingsRagMaxFileSize {
	name: string;
	desc: string;
}

export interface TranslationSettingsRagContentFilter {
	heading: string;
	excludeCodeBlocksName: string;
	excludeCodeBlocksDesc: string;
	excludeImagesName: string;
	excludeImagesDesc: string;
	excludeCommentsName: string;
	excludeCommentsDesc: string;
	excludePatternsName: string;
	excludePatternsDesc: string;
	excludePatternsPlaceholder: string;
}

export interface TranslationSettingsRagReindex {
  button: string;
  notActivated: string;
  started: string;
  success: string;
  fail: string;
}

export interface TranslationSettingsRagStatus {
  name: string;
  statusLabel: string;
  indexing: string;
  files: string;
  ready: string;
  indexingShort: string;
  error: string;
  waiting: string;
  partialFail: string;
  retryFailedButton: string;
  pathsChangedNotice: string;
  updateIndexButton: string;
  chunkConfigChangedNotice: string;
  fullReindexButton: string;
}

export interface TranslationSettingsRagInit extends Record<string, string | undefined> {
  loadingModel?: string;
  loadingModelDesc?: string;
  cloudSuccess?: string;
  loadingProgress?: string;
  indexingVault?: string;
  indexingProgressText?: string;
  remainingTimePrefix?: string;
  remainingTimeSec?: string;
  remainingTimeMinSec?: string;
  ready?: string;
  indexFail?: string;
  readyManual?: string;
  partialReady?: string;
  initFail?: string;
}

export interface TranslationSettingsRagReset {
  button: string;
  resetConfirm: string;
  resetSuccess: string;
}

export interface TranslationSettingsRagToggle {
	name: string;
	desc: string;
}

export interface TranslationSettingsRag {
  toggleTooltip: string;
  title: string;
  embeddingWarning: string;
  disabledWarning: string;
  autoIncludeActive: TranslationSettingsRagAutoIncludeActive;
  chunking: TranslationSettingsRagChunking;
  topK: TranslationSettingsRagTopK;
  syncMode: TranslationSettingsRagSyncMode;
	minSimilarity: TranslationSettingsRagMinSimilarity;
	relatedNotesMinSimilarity: TranslationSettingsRagRelatedNotesMinSimilarity;
	duplicateThreshold: TranslationSettingsRagDuplicateThreshold;
	hybridAlpha: TranslationSettingsRagToggle;
	linkExpansion: TranslationSettingsRagToggle;
	queryOptimization: TranslationSettingsRagToggle;
	cragFallback: TranslationSettingsRagToggle;
	taskModelRequiredHint: string;
	maxFileSize: TranslationSettingsRagMaxFileSize;
	contentFilter: TranslationSettingsRagContentFilter;
	reindex: TranslationSettingsRagReindex;
  status: TranslationSettingsRagStatus;
  init: Partial<TranslationSettingsRagInit>;
  reset: TranslationSettingsRagReset;
}

// Misc
export interface TranslationSettingsMiscContextMenu {
  name: string;
  desc: string;
}

export interface TranslationSettingsMiscFrontmatter {
  name: string;
  desc: string;
}

export interface TranslationSettingsMiscDebugMode {
  name: string;
  desc: string;
}

export interface TranslationSettingsMiscVersionInfo {
  name: string;
  desc: string;
}

export interface TranslationSettingsMiscFactoryReset {
  name: string;
  desc: string;
  button: string;
  confirmTitle: string;
  confirmMsg: string;
  success: string;
}

export interface TranslationSettingsMiscDonate {
  name: string;
  desc: string;
  githubSponsors: string;
  guide: string;
}

export interface TranslationSettingsMiscLicense {
  heading: string;
  desc: string;
  statusActive: string;
  statusOfflineGrace: string;
  graceDaysRemaining: string;
  statusExpired: string;
  statusInvalid: string;
  statusSandboxBadge: string;
  maskedKeyLabel: string;
  devicesLabel: string;
  devicesLimitOnly: string;
  lastVerifiedLabel: string;
  keyInputName: string;
  keyInputDesc: string;
  activateBtn: string;
  activateThisDeviceBtn: string;
  deviceActivationNeededHint: string;
  purchaseName: string;
  buyBtn: string;
  manageName: string;
  manageDesc: string;
  refreshBtn: string;
  refreshingBtn: string;
  refreshSuccessNotice: string;
  deactivateBtn: string;
  deactivateConfirmTitle: string;
  deactivateConfirmMsg: string;
  deactivateSuccessNotice: string;
  deactivateForceTitle: string;
  deactivateForceMsg: string;
  managePortalBtn: string;
}

export interface TranslationSettingsMiscRibbonIcons {
  heading: string;
  desc: string;
  chat: string;
  graph: string;
  batch: string;
  voice: string;
  capture: string;
}

export interface TranslationSettingsMisc {
  title: string;
  uiSection: string;
  systemSection: string;
  license: TranslationSettingsMiscLicense;
  contextMenu: TranslationSettingsMiscContextMenu;
  ribbonIcons: TranslationSettingsMiscRibbonIcons;
  frontmatter: TranslationSettingsMiscFrontmatter;
  frontmatterStrictTags: { name: string; desc: string };
  debugMode: TranslationSettingsMiscDebugMode;
  versionInfo: TranslationSettingsMiscVersionInfo;
  factoryReset: TranslationSettingsMiscFactoryReset;
  donate: TranslationSettingsMiscDonate;
}

export interface TranslationSettingsWorkflows {
  title: string;
}
export interface TranslationSettingsWebSearch {
  title: string;
  enable: { name: string; desc: string; };
  privacyWarning: string;
  notConfigured: string;
  needsApiKeyBadge: string;
  needsUrlBadge: string;
  provider: { name: string; desc: string; };
  providerInfo: {
    tavily: string;
    brave: string;
    perplexity: string;
    exa: string;
    serper: string;
    searxng: string;
    serpapi: string;
  };
  apiKey: { desc: string; };
  baseUrl: { name: string; desc: string; };
  maxResults: { name: string; desc: string; };
  maxContentLength: { name: string; desc: string; };
  testConnection: {
    success: string;
    fail: string;
    timeout: string;
  };
}

export interface TranslationSettingsProviderErrors {
  missingUrl: string;
  missingKey: string;
  unknownType: string;
  apiError: string;
  ollamaNoModel: string;
  anthropicNoEmbed: string;
  visionNotSupported: string;
  timeoutTTFT: string;
  timeoutResponse: string;
  timeoutInterToken: string;
  cliDesktopOnly: string;
}

export interface TranslationSettingsTranslation {
  confirmTitle: string;
  confirmMsg: string;
  progressTitle: string;
  progressMsg: string;
  delayLocal: string;
  delayCloud: string;
  success: string;
  fail: string;
  noValidModel: string;
  cacheDeleted: string;
  cacheDeleteFail: string;
  noCache: string;
}

export interface TranslationSettingsCli {
  binaryPathName: string;
  binaryPathDesc: string;
  runningToolPrefix: string;
  waitingApprovalBadge: string;
  approvalPrompt: string;
  approveBtn: string;
  diffModalTitle: string;
  viewDiff: string;
}

export interface TranslationSettingsSearch {
  placeholder: string;
  noResults: string;
}

export interface TranslationSettings {
  showAdvanced: string;
  advancedSectionCount: string;
  search: TranslationSettingsSearch;
  connections: TranslationSettingsConnections;
  mcp: TranslationSettingsMcp;
  webSearch: TranslationSettingsWebSearch;
  chat: TranslationSettingsChat;
  rag: TranslationSettingsRag;
  workflows: TranslationSettingsWorkflows;
  misc: TranslationSettingsMisc;
  providerErrors: TranslationSettingsProviderErrors;
  translation: TranslationSettingsTranslation;
  cli?: TranslationSettingsCli;
}

// errors
export interface TranslationErrorsLlm {
  rateLimit: string;
  unauthorized: string;
  forbidden: string;
  notFound: string;
  serviceUnavailable: string;
  networkError: string;
  notReadable: string;
  repetitionLoop: string;
}

export interface TranslationErrors {
  llmNotConnected: string;
  llmConnectRequired: string;
  chatPlaceholder: string;
  chatEmptyWelcome: string;
  cancelStreaming: string;
  send: string;
  ragDisabledGlobally: string;
  agentDisabledGlobally: string;
  llm: TranslationErrorsLlm;
}

// chat
export interface TranslationChatSlashCommand {
  name: string;
  desc: string;
}

export interface TranslationChatSlashCommands {
  clear: TranslationChatSlashCommand;
  rag: TranslationChatSlashCommand;
  websearch: TranslationChatSlashCommand;
  export: TranslationChatSlashCommand;
  regenerate: TranslationChatSlashCommand;
  compress: TranslationChatSlashCommand;
  mcp: TranslationChatSlashCommand;
  model: TranslationChatSlashCommand;
  prompt: TranslationChatSlashCommand;
  mode: TranslationChatSlashCommand;
  skills: TranslationChatSlashCommand;
  memory: { desc: string };
  arena: TranslationChatSlashCommand;
  capture: TranslationChatSlashCommand;
  settings: { desc: string };
  customSection: string;
  skillsSection: string;
}

export interface TranslationChatToolsMenu {
  heading: string;
  captureDesc: string;
  deepResearchDesc: string;
  dailyNoteDesc: string;
  splitChatDesc: string;
  voiceNoteDesc: string;
  batchStudioDesc: string;
  vaultHealthDesc: string;
}

export interface TranslationChatCliMode {
  readModeTooltip: string;
  editModeTooltip: string;
  readModeNotice: string;
  editModeNotice: string;
}

export interface TranslationChatMemory {
  title: string;
  badgeTooltip: string;
  statsSummary: string;
  truncatedHint: string;
  cliReadOnlyHint: string;
  openGlobal: string;
  openProject: string;
  openSettings: string;
  chipSaved: string;
  chipUpdated: string;
  chipDeleted: string;
  chipMultiUpdated: string;
  chipUndone: string;
  scopeGlobal: string;
  scopeProject: string;
  actionSave: string;
  actionUpdate: string;
  actionDelete: string;
  undoneTag: string;
  modalTitle: string;
  modalHiddenHint: string;
  modalSaved: string;
  modalSaveError: string;
}

export interface TranslationChat {
  newChat: string;
  history: string;
  settings: string;
  addContext: string;
  uploadFile: string;
  clearInput: string;
  slashCommands: TranslationChatSlashCommands;
  sessionUsage: string;
  sessionTokens: string;
  cacheReusedBadge: string;
  sessionUsageDetailedTooltip: string;
  sessionUsageCachedTooltip: string;
  sessionUsageCachedWriteSuffix: string;
  estimatedTokensTooltip: string;
  tokenOverLimitTooltip: string;
  cliMode: TranslationChatCliMode;
  memory: TranslationChatMemory;
  toolsMenu: TranslationChatToolsMenu;
}

// common
export interface TranslationCommon {
  save: string;
  cancel: string;
  close: string;
  delete: string;
  remove: string;
  add: string;
  copy: string;
  error: string;
  back: string;
  settings: string;
  loading: string;
  refresh: string;
  noResults: string;
  undo: string;
  reject: string;
  preview: string;
  edit: string;
  clearSearch: string;
  openNote: string;
  openFile: string;
  pause: string;
  resume: string;
  done: string;
  rescan: string;
  upgradeToPro: string;
  history: string;
  generating: string;
  model: string;
  openSettings: string;
  retry: string;
  insertVarTooltip: string;
  templateSaved: string;
  collapse: string;
  expand: string;
}

// discovery
export interface TranslationDiscovery {
  tabName: string;
  chatTabName: string;
  searchPlaceholder: string;
  duplicateWarning: string;
  recommendedTags: string;
  relatedNotes: string;
  insertLink: string;
  openInSplit: string;
  filterPlaceholder: string;
  emptyStateText: string;
  emptyStateSub: string;
  noResults: string;
  stagedContext: string;
  approxTokens: string;
  startChat: string;
  noActiveEditor: string;
  tagInserted: string;
  tagInsertFailed: string;
  searchFailed: string;
  indexError: string;
  noActiveFile: string;
  clearFilter: string;
  orphanBarCount: string;
  orphanBarZero: string;
  orphanBarAction: string;
  orphanBarOpen: string;
  healthBarScore: string;
  healthBarQuick: string;
  healthBarClean: string;
  healthBarAction: string;
  duplicateOpenHealthBtn: string;
  mocAutoFillBadge: string;
  emptyNoteTitleBadge: string;
  insertFormatLabel: string;
  insertAsList: string;
  insertAsListTooltip: string;
  insertAsChecklist: string;
  insertAsChecklistTooltip: string;
  selectedCount: string;
  insertSelectedLinks: string;
  insertSelectedChecklist: string;
  selectAll: string;
  deselectAll: string;
  linksInsertedCount: string;
  allLinksAlreadyPresent: string;
}

// uiMessages
// summarization
export interface TranslationSummarizationPrompt {
  intro: string;
  previousSummary: string;
  instructionWithSummary: string;
  instructionWithoutSummary: string;
  additionalConversation: string;
  roleUser: string;
  roleAI: string;
}

export interface TranslationSummarization {
  prompt: TranslationSummarizationPrompt;
}

export interface TranslationUiMessages {
  toolExecuting: string;
  actionApproval: {
    title: string;
    editNote: string;
    editNoteDesc: string;
    createNote: string;
    deleteNote: string;
    renameNote: string;
    updateFrontmatter: string;
    saveAttachment: string;
    shellCommand: string;
    accept: string;
    acceptAll: string;
    rejectAll: string;
    tableNotice?: string;
    switchToSourceMode?: string;
    viewInEditor?: string;
    tableBadge?: string;
    mcpTool: string;
    mcpToolDesc: string;
    memoryTitle: string;
    memoryDesc: string;
  };
  errorLoadingSettings: string;
  emptyResponseTokenLimit: string;
  tokenLimitHitWarning: string;
  toolExecutionRejected: string;
  inlineReplace: string;
  inlineAppend: string;
  inlineSend: string;
  inlineEmpty: string;
  qaEmptySel: string;
  qaNotConfigured: string;
  qaInvalidProvider: string;
  qaSelectedText: string;
  qaExecuting: string;
  qaCompleted: string;
  qaError: string;
  qaEmptyResponse: string;
  qaUnknownError: string;
  promptBar: {
    commandTitle: string;
    menuTitle: string;
    inlineSuggestName: string;
    inlineSuggestCustom: string;
    placeholder: string;
    modeReplace: string;
    modeAppend: string;
    run: string;
    thinking: string;
    generating: string;
    reviewHint: string;
    noModel: string;
    openSettings: string;
    pendingDiffExists: string;
    targetModified: string;
    noChanges: string;
  };
  modalProceed: string;
  searchModelShort: string;
  favorites: string;
  allModels: string;
  addToFavorites: string;
  removeFromFavorites: string;
  searchPromptShort: string;
  noSearchResults: string;
  unsupportedFileType: string;
  attachFileFailed: string;
  attachWorkerNotReady: string;
  attachFileEmpty: string;
  attachmentsSkipped: string;
  cliImageNotSupported: string;
  attachFileTooLarge: string;
  attachDuplicate: string;
  attachProcessing: string;
  fsAdapterErr: string;
  searchSource: string;
  debugDelAllMsg: string;
  debugAutoScroll: string;
  debugExport: string;
  debugDelAll: string;
  debugNoLogs: string;
  debugWaitLlm: string;
  debugTurnOn: string;
  debugChunks: string;
  debugExpandAll: string;
  debugCollapseAll: string;
  debugSearchPlaceholder: string;
  debugNoMatches: string;
  debugResetFilters: string;
  debugCopyEntry: string;
  ragTooLong: string;
  ragWorkerInitErr: string;
  ragWorkerTerm: string;
  ragWorkerNotReady: string;
  cmdCtxMenu: string;
  cmdAutoLinkNote: string;
  cmdChatTitle: string;
  cmdLogTitle: string;
  cmdReindex: string;
  cmdClearIdx: string;
  cmdRestoreBackup: string;
  backupRestorePlaceholder: string;
  backupRestoreNone: string;
  backupRestoreDone: string;
  backupRestoreFailed: string;
  autoLinkNoChanges: string;
  autoLinkSuccess: string;
  autoLinkRejected: string;
  autoLinkError: string;
  cmdStripMetadata: string;
  stripMetadataTitle: string;
  stripMetadataBody: string;
  stripMetadataHint: string;
  stripMetadataNone: string;
  stripMetadataProgress: string;
  stripMetadataDone: string;
  ribbonTitle: string;
  noticeMobileRag: string;
  noticeLargeVault: string;
  noticeIndexing: string;
  secretStorageUnsupportedFallback: string;
  secretStorageErrorFallback: string;
  errMobileAuto: string;
  mcpTokenCopied: string;
  mcpManagerNotInitialized: string;
  mcpConnectFailed: string;
  mcpLocalServerStartFailed: string;
  mcpSyncError: string;
  mcpLocalServerStarted: string;
  mcpLocalServerStopped: string;
  mcpCliCleanupSuccess: string;
  mcpClientDisconnected: string;
  mcpClientConnected: string;
  toolExecutionBlockedReadMode: string;
  agentModeEnabled: string;
  agentModeDisabled: string;
  agentSkillsEnabled: string;
  agentSkillsDisabled: string;
  agentSkillsNotNeededForCli: string;
  longTermMemoryEnabled: string;
  longTermMemoryDisabled: string;
  agentModeSwitchedToRead: string;
  agentModeSwitchedToEdit: string;
  webSearchEnabled: string;
  webSearchDisabled: string;
  webSearchNotConfigured: string;
  noMessagesToExport: string;
  noMessagesToRegenerate: string;
  contextCompressed: string;
  contextCompressedStats: string;
  contextTruncatedForModel: string;
  tooShortToCompress: string;
  compressFailed: string;
  compressedContextBlock: string;
  thoughtProcess: string;
  agentMaxStepsReached: string;
  agentRepeatedToolCalls: string;
  agentToolNotFound: string;
  agentToolTruncatedNote: string;
  agentToolResultFor: string;
  agentToolError: string;
  agentToolExecuteError: string;
  copiedToClipboard: string;
  contentInserted: string;
  noActiveMarkdown: string;
  editConfirm: string;
  regenerateConfirm: string;
  fileNotFound: string;
  saveAndSend: string;
  insertToNote: string;
  appendToNote: string;
  contentAppended: string;
  noActiveNote: string;
  saveAsNote: string;
  saveAsNoteTitle: string;
  saveAsNoteNameLabel: string;
  saveAsNoteNamePlaceholder: string;
  saveAsNoteFolderLabel: string;
  saveAsNoteFolderPlaceholder: string;
  saveAsNoteFolderBrowse: string;
  saveAsNoteFolderRoot: string;
  saveAsNotePathPreview: string;
  noteSaved: string;
  noteSaveFailed: string;
  insertCodeBlock: string;
  regenerate: string;
  edit: string;
  openReferenceNote: string;
  ragProgress: {
    rewriting: string;
    searching: string;
    reranking: string;
    generating: string;
  };
}

// Graph
export interface TranslationGraph {
  title: string;
  settings: string;
  globalMode: string;
  localMode: string;
  searchPlaceholder: string;
  similarity: string;
  maxLinks: string;
  localDepth: string;
  folder: string;
  connections: string;
  initializing: string;
  indexing: string;
  noNodes: string;
  calculating: string;
  calcError: string;
  exportToCanvas: string;
  exporting: string;
  exportSuccess: string;
  exportError: string;
  showWikilinkOverlay: string;
  showPureWikilinks: string;
  legendLinked: string;
  legendLatent: string;
  latentEdgeHint: string;
  connectPopoverTitle: string;
  addLinkToSource: string;
  addLinkToTarget: string;
  addLinkBoth: string;
  linkConnected: string;
  linkAlreadyConnected: string;
  linkConnectFailed: string;
}

// canvas
export interface TranslationCanvas {
  menuItem: string;
  menuItemFolder: string;
  noticeCreated: string;
  noticeFolderCreated: string;
  noticeTruncated: string;
  noticeNoFiles: string;
  noticeError: string;
  rootGroup: string;
  settings: {
    depth: { name: string; desc: string };
    layout: { name: string; desc: string; radial: string; tree: string };
    bidirectional: { name: string; desc: string };
    includeAttachments: { name: string; desc: string };
    maxNodes: { name: string; desc: string };
    folderDepth: { name: string; desc: string };
    outputPath: { name: string; desc: string };
    showFolderGroups: { name: string; desc: string };
  };
}

// mcpServerTools
export interface TranslationMcpServerToolsCommon {
  truncated: string;
  unknownTool: string;
  executionError: string;
  pathExcluded: string;
  proRequired: string;
}

export interface TranslationMcpServerToolsRagSearch {
  desc: string;
  argQuery: string;
  argTopK: string;
  argMinSimilarity: string;
  notReady: string;
  emptyQuery: string;
  noResults: string;
  error: string;
  summary: string;
}

export interface TranslationMcpServerToolsListNotes {
  desc: string;
  argPath: string;
  noNotes: string;
  listPrefix: string;
}

export interface TranslationMcpServerTools {
  read_active_note: { desc: string; noActive: string };
  read_note: { desc: string; argPath: string; notFound: string };
  create_note: { desc: string; argPath: string; argContent: string; tooLong: string; alreadyExists: string; success: string };
  search_notes: { desc: string; argQuery: string; foundPrefix: string; noResults: string };
  append_to_note: { desc: string; argPath: string; argContent: string; tooLong: string; maxLengthExceeded: string; success: string };
  read_daily_note: { desc: string; notFound: string };
  append_to_daily_note: { desc: string; maxLengthExceeded: string; successAppend: string; successCreate: string };
  list_notes: TranslationMcpServerToolsListNotes;
  rag_search: TranslationMcpServerToolsRagSearch;
  common: TranslationMcpServerToolsCommon;
  replace_note: { desc: string };
  patch_note: { desc: string };
  delete_note: { desc: string };
  move_note: { desc: string };
  get_backlinks: { desc: string };
  update_frontmatter: { desc: string };
  get_note_metadata: { desc: string };
  list_attachments: { desc: string };
  save_attachment: { desc: string };
  run_shell_command: { desc: string };
  list_tags: { desc: string };
  create_canvas: { desc: string };
  generate_moc: { desc: string };
  auto_link_note: { desc: string };
  query_metadata: { desc: string };
  show_notice: {
    desc: string;
    argMessage: string;
    argDuration: string;
  };
  open_note: { desc: string };
  grep_search: { desc: string };
  glob_files: { desc: string };
  list_folders: { desc: string };
  get_outgoing_links: { desc: string };
  list_tasks: { desc: string };
  insert_under_heading: { desc: string };
  toggle_task: { desc: string };
  get_editor_context: { desc: string };
  get_vault_health_summary: { desc: string };
  query_vault_health_issues: { desc: string };
  get_broken_link_candidates: { desc: string };
  get_orphan_link_suggestions: { desc: string };
  queue_batch_job: { desc: string };
  list_batch_history: { desc: string };
  rollback_batch_run: { desc: string };
  extract_source_content: { desc: string };
  capture_sources_to_note: { desc: string };
  transcribe_audio_to_note: { desc: string };
  list_pending_voice_notes: { desc: string };
  get_semantic_neighbors: { desc: string };
  export_semantic_graph_canvas: { desc: string };
  normalize_tag_group: { desc: string };
  fix_broken_links: { desc: string };
  merge_duplicate_notes: { desc: string };
  collect_research_evidence: { desc: string };
  finalize_research_report: { desc: string };
  run_deep_research: { desc: string };
  list_research_sessions: { desc: string };
  get_research_session: { desc: string };
  plan_deep_research: { desc: string };
  healingApproval: {
    title: string;
    approve: string;
    affectedFiles: string;
    moreFiles: string;
    rollbackHint: string;
    warningsTitle: string;
  };
}

export interface TranslationProjectsSettings {
  defaultProjectName: string;
  title: string;
  defaultDesc: string;
  noSubfolder: string;
  activate: string;
  deleteConfirmTitle: string;
  deleteConfirmDesc: string;
  addProjectBtn: string;
  addProjectDesc: string;
  newProjectTitle: string;
  modalTitle: string;
  modalTitleActive: string;
  activeProjectModelDesc: string;
  projectName: string;
  projectNameDesc: string;
  chatHistoryPath: string;
  chatHistoryPathDesc: string;
  vaultRoot: string;
  ragTargetFolder: string;
  ragTargetFolderDesc: string;
  ragTargetFolderEmpty: string;
  ragExcludedFolders: string;
  ragExcludedFoldersDesc: string;
  ragExcludedFoldersEmpty: string;
  defaultModel: string;
  defaultModelDesc: string;
  defaultModelAuto: string;
  systemPrompt: string;
  systemPromptDesc: string;
  systemPromptAuto: string;
  deletedModel: string;
  deletedPrompt: string;
  chatHistoryRootPlaceholder: string;
  chatHistoryAutoPlaceholder: string;
  chatHistoryPreview: string;
  historyMoved: string;
  historyTargetExists: string;
  historyMoveError: string;
}


export interface TranslationProjectsSelector {
  label: string;
  manage: string;
}

export interface TranslationProjects {
  settings: TranslationProjectsSettings;
  selector: TranslationProjectsSelector;
}

export interface TranslationModal {
  errorProcessing: string;
}

export interface TranslationSplitChat {
  title: string;
  commandTitle: string;
  openTooltip: string;
  newComparison: string;
  historyToggle: string;
  modeSideBySide: string;
  modeBlind: string;
  modeSideBySideTooltip: string;
  modeBlindTooltip: string;
  contextLabel: string;
  contextIndependent: string;
  contextWinner: string;
  contextIndependentTooltip: string;
  contextWinnerTooltip: string;
  addModel: string;
  removeModel: string;
  maxModelsReached: string;
  exportComparison: string;
  exportSuccess: string;
  exportFail: string;
  noTurnsToExport: string;
  inputPlaceholder: string;
  modelsCountSuffix: string;
  emptyTitle: string;
  emptyDesc: string;
  noValidModels: string;
  cliNotSupported: string;
  blindModelLabel: string;
  blindHidden: string;
  blindVotePrompt: string;
  voteSlotWin: string;
  voteTie: string;
  voteBothBad: string;
  revealModels: string;
  winnerBadge: string;
  fastestBadge: string;
  pickWinner: string;
  pickedWinner: string;
  retrySlot: string;
  stopSlot: string;
  expandView: string;
  continueInChat: string;
  promotedToChat: string;
  temperature: string;
  temperatureDefault: string;
  temperatureReset: string;
  waiting: string;
  aborted: string;
  metricsSummary: string;
  metricsTimeOnly: string;
  metricsTtftTooltip: string;
  historyTitle: string;
  historySearchPlaceholder: string;
  historyEmpty: string;
  historyTurnsCount: string;
  historyLoadFail: string;
  historySaveFail: string;
  historyDeleteConfirm: string;
  historyDeleteSuccess: string;
  historyDeleteFail: string;
  historyRenameSuccess: string;
  historyRenameFail: string;
  exportReportTitle: string;
  exportReportMode: string;
  exportReportContext: string;
  exportReportModels: string;
  exportReportSummary: string;
  exportReportWins: string;
  exportReportAvgTime: string;
  exportReportTotalTokens: string;
  exportReportRound: string;
  exportReportPrompt: string;
  exportReportResult: string;
  proMaxSlotsNotice: string;
  proBlindNotice: string;
  proWinnerContextNotice: string;
  proExportNotice: string;
}

export interface TranslationBatchStudioRecipes {
  frontmatter: string;
  frontmatterDesc: string;
  autolink: string;
  autolinkDesc: string;
  summaryCallout: string;
  summaryCalloutDesc: string;
  customPrompt: string;
  customPromptDesc: string;
  folderMove: string;
  folderMoveDesc: string;
}

export interface TranslationBatchStudioTarget {
  sectionTitle: string;
  scopeVault: string;
  scopeFolder: string;
  folderPlaceholder: string;
  tagFilterPlaceholder: string;
  skipExistingFm: string;
  skipExistingCallout: string;
  skipExistingFolder: string;
  minCharsLabel: string;
  minCharsTooltip: string;
  folderRequiredHint: string;
  filteringSummary: string;
  matchedSummary: string;
  collapsedSummary: string;
  expandConfig: string;
  collapseConfig: string;
  orphanFilterLabel: string;
  orphanFilterAll: string;
  orphanFilterIsolated: string;
  orphanFilterNoBacklinks: string;
  applyHealthIgnoreRules: string;
  healthIgnoreSummary: string;
  healthIgnoreSummaryMore: string;
  showMatchedListBtn: string;
  hideMatchedListBtn: string;
}

export interface TranslationBatchStudioOptions {
  sectionTitle: string;
  modelLabel: string;
  modelAutoTask: string;
  noModelConfigured: string;
  localOnlyAutolinkNotice: string;
  generateTagsLabel: string;
  strictVaultTagsLabel: string;
  strictVaultTagsHint: string;
  generateDescriptionLabel: string;
  fmMergeModeLabel: string;
  fmModeEmptyOnly: string;
  fmModeMerge: string;
  fmModeOverwrite: string;
  fmNoFieldsNotice: string;
  calloutTitleLabel: string;
  calloutTitlePlaceholder: string;
  customPromptPlaceholder: string;
  outputModeLabel: string;
  outputFmKey: string;
  outputPrepend: string;
  outputAppend: string;
  outputReplace: string;
  fmKeyPlaceholder: string;
  insertVarHint: string;
  moveModeLabel: string;
  moveModeFixed: string;
  moveModeByTag: string;
  moveModeAiRoute: string;
  moveTargetFolderLabel: string;
  moveTargetFolderPlaceholder: string;
  moveFallbackFolderLabel: string;
  moveFallbackFolderPlaceholder: string;
  moveTagMappingsLabel: string;
  moveAddMappingBtn: string;
  moveTagPlaceholder: string;
  moveAiCandidatesLabel: string;
  moveAiCandidatesPlaceholder: string;
  moveAddCandidateBtn: string;
  moveConflictLabel: string;
  moveConflictRename: string;
  moveConflictSkip: string;
  moveCreateFolderLabel: string;
  moveNoTargetNotice: string;
  moveNoRulesNotice: string;
  moveNoCandidatesNotice: string;
  localOnlyMoveNotice: string;
}

export interface TranslationBatchStudioSample {
  sectionTitle: string;
  selectNote: string;
  runSampleBtn: string;
  runningSample: string;
  noTargetNotes: string;
  sampleResultTitle: string;
  sampleNoChanges: string;
  sampleError: string;
  previewOnlyHint: string;
}

export interface TranslationBatchStudioExecution {
  estimateSummary: string;
  estimateLocalOnly: string;
  snapshotNotice: string;
  startBtn: string;
  startBtnFreeLimited: string;
  cancelBtn: string;
  retryFailedBtn: string;
  resumeCancelledBtn: string;
  runLockedBtn: string;
  runQueuedBtn: string;
  completedNotice: string;
  completedAllSkippedNotice: string;
  completedFailedNotice: string;
  statusIdle: string;
  statusRunning: string;
  statusPaused: string;
  statusCompleted: string;
  progressSummary: string;
  rateLimitWaiting: string;
  alreadyRunningNotice: string;
  confirmOverwriteStaged: string;
  recipeGroupAria: string;
  clearResultsBtn: string;
  confirmClearResults: string;
}

export interface TranslationBatchStudioQueue {
  title: string;
  tabAll: string;
  tabStaged: string;
  tabApplied: string;
  tabRejected: string;
  tabSkipped: string;
  tabFailed: string;
  selectAll: string;
  deselectAll: string;
  emptyQueue: string;
  statusQueued: string;
  statusStaged: string;
  statusApplied: string;
  statusRejected: string;
  statusSkipped: string;
  statusFailed: string;
  statusLocked: string;
}

export interface TranslationBatchStudioInspector {
  title: string;
  emptySelection: string;
  openNoteBtn: string;
  beforeLabel: string;
  afterLabel: string;
  noChanges: string;
  queuedHint: string;
  runningHint: string;
  cancelledHint: string;
  conflictError: string;
  fileNotFoundError: string;
  applySingleSkippedNotice: string;
  applySingleFailedNotice: string;
  applyBatchSummaryWithIssues: string;
  applyBatchNoneApplied: string;
  skipReasonTooShort: string;
  skipReasonAlreadyFilled: string;
  skipReasonAlreadyHasCallout: string;
  skipReasonNoLinks: string;
  skipReasonTargetExists: string;
  skipReasonAlreadyInTarget: string;
  skipReasonNoMatchingTag: string;
  skipReasonNoMatchingFolder: string;
  skipReasonEmptyGeneration: string;
  tagsLabel: string;
  descriptionLabel: string;
  customKeyLabel: string;
  addTagPlaceholder: string;
  removeTagAria: string;
  undoRejectBtn: string;
  acceptSingleBtn: string;
  acceptAllSelectedBtn: string;
  appliedBadge: string;
  rejectedBadge: string;
  skippedBadge: string;
  errorTitle: string;
  applySuccessSingle: string;
  applySuccessBatch: string;
  moveFromLabel: string;
  moveToLabel: string;
  moveReasonLabel: string;
}

export interface TranslationBatchStudioHistory {
  emptyHistory: string;
  batchSummary: string;
  watchBadge: string;
  rollbackBtn: string;
  rollbackConfirm: string;
  rollbackDone: string;
  rollbackNoneRestored: string;
  rollingBackBtn: string;
  rolledBackBadge: string;
  snapshotsMissing: string;
  orphanBadge: string;
  healthBadge: string;
  trashedTag: string;
}

export interface TranslationBatchStudioOrphans {
  modeIsolated: string;
  modeIsolatedTooltip: string;
  modeNoBacklinks: string;
  modeNoBacklinksTooltip: string;
  graceDaysLabel: string;
  graceDaysTooltip: string;
  excludeCanvasLabel: string;
  excludeCanvasTooltip: string;
  emptyOnlyLabel: string;
  showIgnoredLabel: string;
  searchPlaceholder: string;
  folderPlaceholder: string;
  sortMtimeDesc: string;
  sortMtimeAsc: string;
  sortNameAsc: string;
  sortSizeAsc: string;
  sendToWorkspaceBtn: string;
  summaryCount: string;
  selectedBadge: string;
  scanning: string;
  emptyList: string;
  emptyBadge: string;
  ignoredBadge: string;
  bulkLinkBtn: string;
  bulkArchiveBtn: string;
  bulkMocBtn: string;
  bulkTrashBtn: string;
  bulkTrashConfirm: string;
  confirmTrashBtn: string;
  mocPathPlaceholder: string;
  mocTitlePlaceholder: string;
  mocGroupFolder: string;
  mocGroupTag: string;
  mocGroupNone: string;
  mocCreateBtn: string;
  emptySelection: string;
  archiveFolderPlaceholder: string;
  archiveBtn: string;
  trashBtn: string;
  ignoreBtn: string;
  unignoreBtn: string;
  recommendationsTitle: string;
  dirFromOrphan: string;
  dirToOrphan: string;
  dirFromOrphanHint: string;
  dirToOrphanHint: string;
  loadingRecommendations: string;
  noRecommendations: string;
  reasonRag: string;
  reasonKeyword: string;
  reasonRagTooltip: string;
  reasonKeywordTooltip: string;
  backlinkBadge: string;
  backlinkBadgeTooltip: string;
  insertLinkBtn: string;
  aiContextLinkBtn: string;
  insertTargetBadge: string;
  insertTargetTooltip: string;
  aiProposalTitle: string;
  applyProposalBtn: string;
  previewTitle: string;
  emptyBody: string;
  proBulkNotice: string;
  proAiLinkNotice: string;
  proMocNotice: string;
  ignoredNotice: string;
  unignoredNotice: string;
  linkAlreadyExists: string;
  linkInsertedNotice: string;
  archivedNotice: string;
  trashedNotice: string;
  bulkLinkDone: string;
  bulkLinkNone: string;
  mocSavedNotice: string;
  historyLinkAction: string;
  historyAiLinkAction: string;
  historyArchiveAction: string;
  historyTrashAction: string;
  historyMocAction: string;
  excludeRulesBtn: string;
  excludeFoldersLabel: string;
  excludeFolderPlaceholder: string;
  excludeTagsLabel: string;
  excludeTagPlaceholder: string;
  excludeEmptyHint: string;
}

export interface TranslationBatchStudioWatch {
  tabTitle: string;
  saveAsRuleBtn: string;
  saveAsRuleNeedFolderNotice: string;
  proNotice: string;
  proCardTitle: string;
  proCardDesc: string;
  proCardCta: string;
  deviceToggleLabel: string;
  deviceToggleDesc: string;
  mobileHint: string;
  dailyUsage: string;
  safeguardsTitle: string;
  dailyCapLabel: string;
  dailyCapUnit: string;
  dailyCapDesc: string;
  dailyCapTooltip: string;
  burstLimitLabel: string;
  burstLimitUnit: string;
  burstLimitDesc: string;
  burstLimitTooltip: string;
  addRuleBtn: string;
  emptyRules: string;
  ruleEditorTitleNew: string;
  ruleEditorTitleEdit: string;
  ruleNameLabel: string;
  ruleNamePlaceholder: string;
  sourceFolderLabel: string;
  sourceFolderPlaceholder: string;
  includeSubfoldersLabel: string;
  triggerModeLabel: string;
  triggerOnCreate: string;
  triggerOnCreateOrModify: string;
  triggerInterval: string;
  debounceSecLabel: string;
  debounceSecTooltip: string;
  intervalMinLabel: string;
  tagFilterLabel: string;
  recipesLabel: string;
  moveActionLabel: string;
  moveModeNone: string;
  executionModeLabel: string;
  execAutoStage: string;
  execAutoApply: string;
  rulesSectionTitle: string;
  badgeAutoStage: string;
  badgeAutoApply: string;
  saveRuleBtn: string;
  runNowBtn: string;
  runNowNotice: string;
  editBtn: string;
  validationSourceRequired: string;
  validationActionRequired: string;
  validationSelfLoop: string;
  validationInvalidFolder: string;
  approveConflictNotice: string;
  deleteRuleConfirm: string;
  stagedSectionTitle: string;
  stagedEmpty: string;
  approveBtn: string;
  rejectBtn: string;
  approveAllBtn: string;
  activitySectionTitle: string;
  activityEmpty: string;
  statusStaged: string;
  statusApplied: string;
  statusMoved: string;
  statusSkipped: string;
  statusFailed: string;
  statusBurstPaused: string;
  statusDailyCap: string;
  burstPausedNotice: string;
  statusBarActive: string;
  statusBarStaged: string;
  statusBarProcessing: string;
  conflictHint: string;
  restageBtn: string;
  restageStartedNotice: string;
  restageRuleMissingNotice: string;
  approveSuccessNotice: string;
  approveFailedNotice: string;
  approveAllSummaryNotice: string;
  approveAllSummaryWithIssuesNotice: string;
  runNowEmptyNotice: string;
  processingBanner: string;
  processingQueuedCount: string;
  stopProcessingBtn: string;
  stopProcessingNotice: string;
  diffShowAll: string;
  diffCollapse: string;
}

export interface TranslationBatchStudioMobile {
  backToListBtn: string;
  filtersToggleBtn: string;
}

export interface TranslationBatchStudio {
  title: string;
  commandTitle: string;
  openOrphansCommandTitle: string;
  folderMenuTitle: string;
  workspaceTab: string;
  recipes: TranslationBatchStudioRecipes;
  target: TranslationBatchStudioTarget;
  options: TranslationBatchStudioOptions;
  sample: TranslationBatchStudioSample;
  execution: TranslationBatchStudioExecution;
  queue: TranslationBatchStudioQueue;
  inspector: TranslationBatchStudioInspector;
  orphans: TranslationBatchStudioOrphans;
  watch: TranslationBatchStudioWatch;
  history: TranslationBatchStudioHistory;
  mobile: TranslationBatchStudioMobile;
  proCustomPromptNotice: string;
  proBulkApplyNotice: string;
  proInspectorTitle: string;
  proInspectorDesc: string;
  proInspectorCta: string;
  proCompletedBanner: string;
  proCompletedBannerCta: string;
}

export interface TranslationVoiceNote {
  title: string;
  studioTitle: string;
  cmdOpenStudio: string;
  cmdToggleRecord: string;
  cmdDailyJournal: string;
  cmdUploadAudio: string;
  cmdProcessPending: string;
  fileMenuTitle: string;
  settings: {
    recordMode: {
      name: string;
      desc: string;
      postProcess: string;
      liveInsert: string;
    };
    defaultTemplate: {
      name: string;
      desc: string;
      clean: string;
      meeting: string;
      verbatim: string;
      dailyJournal: string;
      custom: string;
    };
    outputTarget: {
      name: string;
      desc: string;
      auto: string;
      dailyNote: string;
    };
    dailyNoteHeading: {
      name: string;
      desc: string;
      placeholder: string;
    };
    customTemplatePath: {
      name: string;
      desc: string;
      placeholder: string;
    };
    audioStorage: {
      name: string;
      desc: string;
      vault: string;
      discard: string;
    };
    audioFolder: {
      name: string;
      desc: string;
      placeholder: string;
    };
    noteFolder: {
      name: string;
      desc: string;
      placeholder: string;
    };
    mobileCaptureMode: {
      name: string;
      desc: string;
      auto: string;
      deferToDesktop: string;
    };
    sttMode: {
      name: string;
      desc: string;
      auto: string;
      provider: string;
      localWhisper: string;
    };
    sttProvider: {
      name: string;
      desc: string;
      noneAvailable: string;
    };
    llmModel: {
      name: string;
      desc: string;
      autoOption: string;
    };
    localWhisperModel: {
      name: string;
      desc: string;
      tiny: string;
      base: string;
      small: string;
    };
    localWhisperWebgpu: {
      name: string;
      desc: string;
      fallbackNotice: string;
    };
    localWhisperNotice: string;
    autoWikiLink: {
      name: string;
      desc: string;
    };
    includeRawTranscript: {
      name: string;
      desc: string;
    };
    customVocabulary: {
      name: string;
      desc: string;
      placeholder: string;
    };
  };
  recorder: {
    title: string;
    recording: string;
    paused: string;
    captionsToggle: string;
    noCaptionsYet: string;
    liveSttErrorBanner: string;
    mobileScreenHint: string;
    recoverPrompt: string;
    recoverBtn: string;
    saveAudioOnlyBtn: string;
    discardRecoverBtn: string;
    freeLimitWarningBadge: string;
    freeLimitExtendedBadge: string;
    interruptedBanner: string;
  };
  progress: {
    stepStopping: string;
    stepSavingAudio: string;
    stepTranscribing: string;
    stepLinking: string;
    stepFormatting: string;
    loadingLocalModel: string;
    chunkProgress: string;
  };
  review: {
    applyBtn: string;
    reprocessLabel: string;
    rawOnlyBtn: string;
    undoBtn: string;
    appliedNotice: string;
    reformattedNotice: string;
    undoneNotice: string;
    wikiLinkHint: string;
    openTargetTooltip: string;
    targetNoteNotFound: string;
  };
  templates: {
    clean: string;
    meeting: string;
    verbatim: string;
    dailyJournal: string;
    custom: string;
  };
  output: {
    summaryTitle: string;
    rawTranscriptTitle: string;
  };
  notices: {
    micPermissionDenied: string;
    noAudioRecorded: string;
    noSttAvailable: string;
    noLlmAvailable: string;
    localWhisperMobileUnsupported: string;
    fileTooLargeDecodeError: string;
    transcribeFailed: string;
    liveCaptionFailed: string;
    recoveredSuccess: string;
    createdNote: string;
    audioSaved: string;
    customTemplateFallback: string;
    sessionAlreadyActive: string;
    recordingInterrupted: string;
    mobileAudioTooLargeForSplit: string;
    mobileLargeAudioDeferred: string;
  };
  deferred: {
    calloutPending: string;
    mobileDeferredHint: string;
    savedForDesktopNotice: string;
    localWhisperMobileInfo: string;
    bannerReady: string;
    bannerWaitingAudio: string;
    convertAllBtn: string;
    laterBtn: string;
    batchProgress: string;
    batchCompletedNotice: string;
    noPendingNotice: string;
    waitingAudioNotice: string;
    desktopOnlyNotice: string;
  };
  proMaxDurationReachedNotice: string;
  proFileTooLongNotice: string;
  proTemplateNotice: string;
  proSettingNotice: string;
  proLimitReviewHint: string;
  proLimitReviewCta: string;
  freeLimitWarning30sNotice: string;
  freeLimitExtendedNotice: string;
  freeLimitSavedAudioOnlyNotice: string;
  freeLimitDeferredCallout: string;
  studio: {
    subtitle: string;
    noLlmBanner: string;
    openStudioTooltip: string;
    inputCardTitle: string;
    deferredBadge: string;
    startRecordingBtn: string;
    uploadAudioBtn: string;
    vaultAudioBtn: string;
    dropHint: string;
    outputCardTitle: string;
    saveModeLabel: string;
    saveModeNew: string;
    saveModeDaily: string;
    saveModeExisting: string;
    noteTitleLabel: string;
    noteTitlePlaceholder: string;
    dailyNotePathFallback: string;
    noExistingNoteSelected: string;
    pickExistingNotePlaceholder: string;
    pickVaultAudioPlaceholder: string;
    audioDiscardShort: string;
    pathNoteLabel: string;
    pathAudioLabel: string;
    toggleCaptions: string;
    toggleRawTranscript: string;
    selectExistingNoteNotice: string;
    liveCaptionsTitle: string;
    segmentsUnit: string;
    captionsOffHint: string;
    memoLabel: string;
    memoPlaceholder: string;
    processingTitle: string;
    draftTitle: string;
    unsavedBadge: string;
    draftEditorPlaceholder: string;
    savedNoteBanner: string;
    appendedNoteBanner: string;
    confirmDiscardBtn: string;
    appliedReviewTitle: string;
    pendingListTitle: string;
    convertOneBtn: string;
    waitingAudioShort: string;
    templatePreviewTitle: string;
    previewMeetingSummary: string;
    previewMeetingAgenda: string;
    previewMeetingPoint: string;
    previewMeetingDecisions: string;
    previewMeetingDecisionItem: string;
    previewMeetingActions: string;
    previewMeetingActionItem: string;
    previewJournalTask: string;
    previewJournalNote: string;
    previewJournalReflection: string;
    previewVerbatimBody: string;
    previewCustomBody: string;
    previewCustomUnset: string;
    previewCleanSummary: string;
    previewCleanHeading: string;
    previewCleanBody: string;
    localLangLabel: string;
    localLangHint: string;
    localLangCustomOption: string;
    localLangCustomPlaceholder: string;
    overwriteDraftTitle: string;
    overwriteDraftMessage: string;
    unsavedDraftFloatingPrompt: string;
    returnToStudioBtn: string;
    quickInsertModeBadge: string;
    quickInsertLockedHint: string;
  };
  customTemplate: {
    pathLabel: string;
    pathPlaceholder: string;
    pickBtn: string;
    pickPlaceholder: string;
    createStarterBtn: string;
    createStarterShortBtn: string;
    starterCreatedNotice: string;
    switchToCleanBtn: string;
    errorMissing: string;
    errorInvalid: string;
    errorNotFound: string;
    sourceViewBtn: string;
    renderedViewBtn: string;
    starterHint: string;
    lockedProNotice: string;
    backToFreeBtn: string;
    supportedVarsLabel: string;
    copyVarTooltip: string;
    varCopied: string;
    frontmatterNewNoteHint: string;
    suppressAudioBadge: string;
    suppressTranscriptBadge: string;
    vars: {
      title: string;
      date: string;
      time: string;
      duration: string;
      audio: string;
      summary: string;
      transcript: string;
      timeline: string;
      user_notes: string;
    };
  };
}

export interface TranslationProUpgrade {
  commandTitle: string;
  toastAction: string;
  modalTitle: string;
  modalSubtitle: string;
  splitTitle: string;
  splitDesc: string;
  batchTitle: string;
  batchDesc: string;
  voiceTitle: string;
  voiceDesc: string;
  healthTitle: string;
  healthDesc: string;
  captureTitle: string;
  captureDesc: string;
  researchTitle: string;
  researchDesc: string;
  dailyTitle: string;
  dailyDesc: string;
  buyBtn: string;
  buyBtnWithPrice: string;
  buyBtnWithEarlyBirdPrice: string;
  trustOneTime: string;
  trustByok: string;
  trustOffline: string;
  trustAgentMcp: string;
  otherFeaturesHeading: string;
  includedFeaturesHeading: string;
  featurePreviewHint: string;
  contextBatchBulkAccept: string;
  contextBatchLocked: string;
  contextOrphanBulk: string;
  contextVoiceFileDuration: string;
  contextVoiceWikiLinkHint: string;
  contextCaptureMultiSource: string;
  contextCaptureTemplate: string;
  contextCaptureDocument: string;
  contextCaptureYoutubeLength: string;
  contextCapturePdfPages: string;
  contextCaptureRagHint: string;
  contextCaptureMocBacklink: string;
  contextCapturePlaylist: string;
  licenseHeading: string;
  licensePlaceholder: string;
  activateBtn: string;
  activatingBtn: string;
  activateSuccessNotice: string;
  alreadyActiveTitle: string;
  alreadyActiveDesc: string;
  manageLicenseBtn: string;
  openPortalLink: string;
  errorInvalidKey: string;
  errorActivationLimit: string;
  errorRevokedOrExpired: string;
  errorNetwork: string;
  errorConfigMissing: string;
  errorStorageUnavailable: string;
  errorUnknown: string;
  licenseEmptyNotice: string;
}

export interface TranslationVaultHealth {
  title: string;
  commandTitle: string;
  overviewTab: string;
  duplicatesTab: string;
  orphansTab: string;
  brokenLinksTab: string;
  tagsTab: string;
  staleTasksTab: string;
  scoreLabel: string;
  issuesCount: string;
  allClean: string;
  scanning: string;
  lastScanned: string;
  notScannedYet: string;
  totalNotesLabel: string;
  ragDisabledHint: string;
  openSideBySideBtn: string;
  proHealBtn: string;
  proMergeBtn: string;
  proBrokenLinkBtn: string;
  proBrokenLinkTooltip: string;
  proTagNormalizeBtn: string;
  proFrontmatterFillBtn: string;
  proFrontmatterFillCustomKeyBtn: string;
  proWeeklyReportBtn: string;
  phase2ComingNotice: string;
  tagCanonicalLabel: string;
  tagCanonicalHint: string;
  previewDiffBtn: string;
  tagApplyDone: string;
  tagNoChangesNotice: string;
  tagSubTabFragmented: string;
  tagSubTabFrontmatter: string;
  staleSubTabTasks: string;
  staleSubTabInbox: string;
  missingKeysLabel: string;
  staleDaysLabel: string;
  staleDaysTooltip: string;
  staleDaysBaseHint: string;
  inboxBadge: string;
  tasksCountLabel: string;
  loadTasksBtn: string;
  emptyCategory: string;
  proLockedReason: string;
  similarityLabel: string;
  occurrencesLabel: string;
  localCandidatesLabel: string;
  historyTagNormalizeAction: string;
  cardDuplicatesTitle: string;
  cardDuplicatesDesc: string;
  cardOrphansTitle: string;
  cardOrphansDesc: string;
  cardBrokenLinksTitle: string;
  cardBrokenLinksDesc: string;
  cardTagsTitle: string;
  cardTagsDesc: string;
  cardStaleTasksTitle: string;
  cardStaleTasksDesc: string;
  mergeGenerating: string;
  mergeKeepLabel: string;
  mergeArchiveFolderLabel: string;
  mergeBacklinksNotice: string;
  mergeBacklinksAutoKeptNotice: string;
  mergeBacklinksMixedNotice: string;
  mergeBacklinkAutoKeptTag: string;
  mergeApplyBtn: string;
  mergeAppliedNotice: string;
  mergeAppliedAutoKeptNotice: string;
  mergeAppliedMixedNotice: string;
  mergeDraftBtn: string;
  mergeDraftSavedBadge: string;
  mergeDiscardConfirmBtn: string;
  mergeRegenerateConfirmBtn: string;
  mergeSwapBtn: string;
  mergeKeepBadge: string;
  mergeAbsorbBadge: string;
  mergeRecommendedBadge: string;
  mergeBacklinkCount: string;
  mergeCleanupModeLabel: string;
  mergeCleanupArchive: string;
  mergeCleanupTrash: string;
  mergeTrashWarning: string;
  mergePreserveAliasLabel: string;
  mergePreserveAliasHint: string;
  mergePreserveAliasGenericHint: string;
  mergeApplyTrashBtn: string;
  mergeShowAllDiffBtn: string;
  mergeCollapseDiffBtn: string;
  mergeAffectedFilesTitle: string;
  mergeEmbedWarningBadge: string;
  mergeLostSubpathWarningBadge: string;
  mergeStaleCacheWarningBadge: string;
  mergeStaleConflictError: string;
  mergeRollbackRecoveredError: string;
  mergeRollbackPartialError: string;
  mergeTooLargeError: string;
  mergeTruncatedError: string;
  historyMergeAction: string;
  brokenLinkRagMatching: string;
  brokenLinkSelectTarget: string;
  brokenLinkApplyBtn: string;
  brokenLinkApplyDone: string;
  brokenLinkNoMatchNotice: string;
  brokenLinkRagBadge: string;
  historyBrokenLinkAction: string;
  gardenerGenerating: string;
  gardenerFolderLabel: string;
  gardenerDraftBtn: string;
  gardenerSaveBtn: string;
  gardenerSavedNotice: string;
  historyGardenerReportAction: string;
  inboxMoveBtn: string;
  inboxMoveFolderLabel: string;
  inboxMovedNotice: string;
  inboxWatchRuleBtn: string;
  inboxSelectHint: string;
  historyInboxMoveAction: string;
  settingsToggleBtn: string;
  staleDaysSettingLabel: string;
  staleDaysUnit: string;
  inboxFoldersSettingLabel: string;
  inboxFoldersAutoHint: string;
  requiredKeysSettingLabel: string;
  requiredKeysPlaceholder: string;
  requiredKeysEmptyHint: string;
  brokenLinkRagMatchingProgress: string;
  brokenLinkRagMatchCancelled: string;
  inboxAlreadyInFolderNotice: string;
  moreItemsCount: string;
  brokenLinkOpenFixBtn: string;
  brokenLinkOpenFixCountBtn: string;
  brokenLinkReviewTitle: string;
  brokenLinkBackToListBtn: string;
  brokenLinkSelectAllLabel: string;
  brokenLinkSelectHighConfidenceBtn: string;
  brokenLinkDeselectHighConfidenceBtn: string;
  brokenLinkRagMatchDoneNotice: string;
  brokenLinkRagAddedStatus: string;
  brokenLinkRagNoneFoundStatus: string;
  brokenLinkRagResetBtn: string;
  brokenLinkRagResetNotice: string;
  brokenLinkNoHighConfidenceNotice: string;
  brokenLinkReviewMappingTitle: string;
  brokenLinkReviewDiffTitle: string;
  brokenLinkExpandAllDiffBtn: string;
  brokenLinkCollapseAllDiffBtn: string;
  brokenLinkReplacedCount: string;
  brokenLinkReviewEmptyHint: string;
  brokenLinkSelectItemAria: string;
  brokenLinkSortLabel: string;
  brokenLinkSortRefsDesc: string;
  brokenLinkSortNoCandidatesFirst: string;
  brokenLinkSortScoreDesc: string;
  brokenLinkSortNameAsc: string;
  previewStaleConflictError: string;
  llmRequestCancelled: string;
  tagSuggestedSectionTitle: string;
  tagSuggestedSectionHint: string;
  tagSuggestedSelectFirst: string;
  showMoreBtn: string;
  brokenLinkSingleApplyBtn: string;
  brokenLinkSingleApplyingBtn: string;
  historyBrokenLinkSingleAction: string;
  brokenLinkSelectedSummary: string;
  waitingMetadataCache: string;
  inboxSelectAllLabel: string;
  frontmatterCustomKeyHint: string;
  duplicatesTopLimitHint: string;
}

export interface TranslationSourceCapture {
  title: string;
  studioTitle: string;
  subtitle: string;
  cmdOpenStudio: string;
  newCaptureBtn: string;
  confirmResetPrompt: string;
  confirmResetBtn: string;
  clipboardDetected: string;
  dismissBtn: string;
  inputZoneLabel: string;
  urlPlaceholder: string;
  pickVaultPdfBtn: string;
  pickVaultPdfPlaceholder: string;
  pickExternalPdfBtn: string;
  pickTemplateBtn: string;
  pickTemplatePlaceholder: string;
  pickMocPlaceholder: string;
  queueHeading: string;
  statusPrefetching: string;
  loadingPlaylist: string;
  waitPrefetchHint: string;
  moveUpLabel: string;
  moveDownLabel: string;
  captionLangLabel: string;
  pdfPageRangeLabel: string;
  pdfPageRangeSummary: string;
  runFreeLimitOnlyBtn: string;
  runReadyOnlyBtn: string;
  generateBtn: string;
  regenerateDraftBtn: string;
  confirmOverwriteDraftPrompt: string;
  confirmOverwriteDraftBtn: string;
  modelLabel: string;
  modelNoLlm: string;
  modelNotConfigured: string;
  saveBtn: string;
  appendDailyNoteBtn: string;
  savedLabel: string;
  appendedLabel: string;
  updateSavedBtn: string;
  saveAllBtn: string;
  saveRemainingBtn: string;
  allSavedLabel: string;
  appendAllDailyBtn: string;
  appendRemainingDailyBtn: string;
  allAppendedLabel: string;
  largeSourceWarn: string;
  applyMocBacklinksBtn: string;
  applyMocBacklinksAllBtn: string;
  askInChatBtn: string;
  askAllInChatBtn: string;
  undoBatchBtn: string;
  duplicateBadge: string;
  openExistingBtn: string;
  fileMenuTitle: string;
  editorMenuTitle: string;
  editorMenuUrlTitle: string;
  inlineSuggestName: string;
  pickVaultDocPlaceholder: string;
  emptyPreviewHint: string;
  mobileTabs: {
    sources: string;
    options: string;
  };
  batchMode: {
    synthesize: string;
    batch: string;
  };
  freeLimit: {
    multiSourceBadge: string;
    youtubeDurationBadge: string;
    pdfPagesBadge: string;
  };
  fallback: {
    noCaptions: string;
    fetchBlocked: string;
    fetchBlockedWithStatus: string;
    prompt: string;
    placeholder: string;
    youtubePlaceholder: string;
    webPlaceholder: string;
    retryYoutubeBtn: string;
    retryWebBtn: string;
    retryPdfBtn: string;
    useDescriptionBtn: string;
    pasteScriptBtn: string;
    pasteBodyBtn: string;
    youtubePasteGuide: string;
    youtubePasteGuideMobile: string;
    webPasteGuide: string;
    webPasteGuideMobile: string;
    openYoutubeBtn: string;
    openPageBtn: string;
    changeBtn: string;
    resolvedDescription: string;
    resolvedText: string;
    clipboardUrlOnlyNotice: string;
    resolveHint: string;
  };
  options: {
    template: string;
    customTemplatePath: string;
    switchToSummaryBtn: string;
    folder: string;
    folderPlaceholder: string;
    dailyNoteTarget: string;
    dailyNoteBatchHint: string;
    outputMode: string;
    modeNewNote: string;
    modeDailyNote: string;
    autoWikiLink: string;
    comparisonSingleSourceWarn: string;
    builtinTemplatesGroup: string;
    customTemplatesFolderGroup: string;
  };
  customVars: {
    title: string;
    source: string;
    author: string;
    date: string;
    time: string;
    published: string;
    duration: string;
    pages: string;
    type: string;
    thumbnail: string;
    summary: string;
    timeline: string;
    quotes: string;
    tags: string;
    links: string;
    content: string;
  };
  preview: {
    structureBadge: string;
    noLlmBadge: string;
    sourceViewBtn: string;
    renderedViewBtn: string;
    lockedProPreviewNotice: string;
    backToFreeBtn: string;
    starterHint: string;
    createStarterBtn: string;
    createStarterShortBtn: string;
    openTemplateBtn: string;
    supportedVarsLabel: string;
    copyVarTooltip: string;
    varCopied: string;
    toggleStructureBtn: string;
    draftTemplateChanged: string;
    regenerateWithTemplateBtn: string;
    sampleTitle: string;
    sampleSecondTitle: string;
    sampleAuthor: string;
    bodyClipping: string;
    summaryPoint1: string;
    summaryPoint2: string;
    bodyBullet: string;
    subTopic: string;
    bodyDetail: string;
    lectureThesis: string;
    lectureChapter1: string;
    lectureChapter2: string;
    reviewQuestion: string;
    actionGoal: string;
    actionStep1: string;
    actionStep2: string;
    paperProblem: string;
    paperMethod: string;
    paperResult: string;
    paperEvidence: string;
    paperLimitation: string;
    paperFuture: string;
    comparisonConsensus: string;
    comparisonCellA: string;
    comparisonCellB: string;
    comparisonDecision: string;
    atomicClaimTitle: string;
    atomicClaimBody: string;
    atomicBoundary: string;
    atomicSplitCandidate: string;
  };
  templates: {
    clipping: string;
    clippingDesc: string;
    summary: string;
    summaryDesc: string;
    lecture: string;
    lectureDesc: string;
    paper: string;
    paperDesc: string;
    comparison: string;
    comparisonDesc: string;
    actionItems: string;
    actionItemsDesc: string;
    atomic: string;
    atomicDesc: string;
    custom: string;
    customDesc: string;
  };
  progress: {
    extracting: string;
    extractingItem: string;
    assembling: string;
    generating: string;
    mapProgress: string;
    reduceCondensing: string;
    reduceGenerating: string;
    linking: string;
  };
  review: {
    previewTab: string;
    editModeBtn: string;
    frontmatterTab: string;
    frontmatterInvalidYaml: string;
    frontmatterSaveBlockedWarn: string;
    goToFrontmatterBtn: string;
    dailyNoteFrontmatterIgnoredNotice: string;
    linksTab: string;
    linksAdded: string;
    ragHint: string;
    noteTitleLabel: string;
    relatedNotesHeading: string;
    defaultMocSection: string;
    mapReduceBadge: string;
    truncatedSourceWarn: string;
    truncatedMapReduceWarn: string;
  };
  linkReview: {
    proHeading: string;
    proDesc: string;
    semanticHeading: string;
    noSemanticMatches: string;
    mocHeading: string;
    addMocBtn: string;
    mocDesc: string;
    mocSectionPlaceholder: string;
  };
  refine: {
    toggleBtn: string;
    shorter: string;
    shorterPrompt: string;
    detailed: string;
    detailedPrompt: string;
    customPlaceholder: string;
    applyBtn: string;
    restorePrevBtn: string;
    manualEditWarn: string;
  };
  notices: {
    saved: string;
    appendedDailyNote: string;
    updated: string;
    batchSaved: string;
    batchAppendedDailyNote: string;
    batchSavedInFolder: string;
    batchSavedMultiPath: string;
    vaultRootLabel: string;
    savedFileMissing: string;
    undone: string;
    mocBacklinkResult: string;
    mocApprovalOpened: string;
    playlistLoaded: string;
    unsavedChangesBadge: string;
    duplicateSkipped: string;
    allBatchAlreadySaved: string;
    restoredPreviousDraft: string;
    busyExternalEntry: string;
  };
  quickConnect: {
    hintToggle: string;
    desktopGuide: string;
    mobileGuide: string;
    copyBookmarkletBtn: string;
    copyUriBtn: string;
    bookmarkletCopied: string;
    uriCopied: string;
    invalidUrlNotice: string;
  };
  errors: {
    invalidUrl: string;
    playlistLater: string;
    playlistEmpty: string;
    pdfOnly: string;
    unsupportedFileExt: string;
    pdfParseFailed: string;
    emptySources: string;
    emptyExtractedText: string;
    noLlmProvider: string;
    webFetchFailed: string;
    unsupportedSource: string;
    maxProSources: string;
    customTemplateMissing: string;
    invalidPdfPageRange: string;
    customTemplateNotFound: string;
    aborted: string;
    urlEmpty: string;
    urlInvalidFormat: string;
    urlUnsupportedProtocol: string;
    urlPrivateHostBlocked: string;
    requestTimeout: string;
    webEmptyBody: string;
    webSpaOrLogin: string;
    webPdfUrl: string;
    webUnsupportedContentType: string;
    webAccessDenied: string;
    webHttpFailed: string;
    webTruncatedSuffix: string;
    fileNotFound: string;
    fileEmptySource: string;
    youtubeCaptionFailed: string;
    reasoningTokensExhausted: string;
    emptyNoteBody: string;
    mapChunksAllEmpty: string;
  };
  settings: {
    heading: string;
    defaultFolder: {
      name: string;
      desc: string;
    };
    defaultTemplate: {
      name: string;
      desc: string;
    };
    autoWikiLink: {
      name: string;
      desc: string;
    };
    dailyNoteHeading: {
      name: string;
      desc: string;
      placeholder: string;
    };
    llmModel: {
      name: string;
      desc: string;
      autoOption: string;
    };
    customTemplatePath: {
      name: string;
      desc: string;
    };
    customTemplateFolder: {
      name: string;
      desc: string;
    };
    customFrontmatterMode: {
      name: string;
      desc: string;
      merge: string;
      templateOnly: string;
    };
    filenamePattern: {
      name: string;
      desc: string;
    };
    externalUri: {
      name: string;
      desc: string;
    };
  };
}

export interface TranslationDeepResearch {
  title: string;
  studioTitle: string;
  cmdOpenStudio: string;
  newResearchBtn: string;
  confirmResetBtn: string;
  scope: {
    vault: string;
    vaultWeb: string;
    web: string;
  };
  vaultFilter: {
    all: string;
    project: string;
    activeProject: string;
    folder: string;
    changeFolder: string;
  };
  depth: {
    quick: string;
    standard: string;
    deep: string;
  };
  depthDesc: {
    quick: string;
    standard: string;
    deep: string;
    compareBtn: string;
    hideCompareBtn: string;
  };
  templates: {
    briefing: { label: string; desc: string };
    comprehensive: { label: string; desc: string };
    comparison: { label: string; desc: string };
    literatureReview: { label: string; desc: string };
    decisionMemo: { label: string; desc: string };
    custom: { label: string; desc: string };
    builtinGroup: string;
    customFolderGroup: string;
    customPathLabel: string;
    customPathPlaceholder: string;
    pickTemplateBtn: string;
    pickTemplatePlaceholder: string;
    createStarterBtn: string;
    createStarterShortBtn: string;
    switchToBriefingBtn: string;
    sectionCount: string;
    starter: {
      summaryHeading: string;
      summaryGuide: string;
      backgroundHeading: string;
      backgroundGuide: string;
      comparisonHeading: string;
      comparisonGuide: string;
      findingsHeading: string;
      findingsGuide: string;
      risksHeading: string;
      risksGuide: string;
      actionsHeading: string;
      actionsGuide: string;
    };
  };
  preview: {
    hideBtn: string;
    structureBadge: string;
    sourceViewBtn: string;
    renderedViewBtn: string;
    lockedProNotice: string;
    backToFreeBtn: string;
    starterHint: string;
    autoMetaNotice: string;
    sampleVaultNote: string;
    sampleWebSource: string;
    sampleBriefingSummary: string;
    sampleBriefingFinding: string;
    sampleBriefingDetail: string;
    sampleBriefingConclusion: string;
    sampleCompOverview: string;
    sampleCompOptionA: string;
    sampleCompOptionB: string;
    sampleCompTradeoff: string;
    sampleCompRec: string;
    sampleLitScope: string;
    sampleLitConsensus: string;
    sampleLitDebate: string;
    sampleLitOpen: string;
    sampleDecContext: string;
    sampleDecOptions: string;
    sampleDecRisks: string;
    sampleDecRec: string;
    sampleConflict: string;
    sampleGap: string;
    tableCriterion: string;
    tableOptionA: string;
    tableOptionB: string;
    tableFit: string;
    headings: {
      executiveSummary: string;
      keyFindings: string;
      supportingDetails: string;
      conclusion: string;
      backgroundContext: string;
      detailedAnalysis: string;
      synthesisTakeaways: string;
      compOverview: string;
      compMatrix: string;
      compBreakdown: string;
      compRecommendations: string;
      litScope: string;
      litConsensus: string;
      litDebates: string;
      litOpenQuestions: string;
      decContext: string;
      decOptions: string;
      decRisks: string;
      decRecommendation: string;
      references: string;
      vaultNotes: string;
      webSources: string;
      potentialConflicts: string;
      knowledgeGaps: string;
    };
  };
  start: {
    subheading: string;
    topicPlaceholder: string;
    topicRequiredHint: string;
    scopeLabel: string;
    folderPlaceholder: string;
    createPlanBtn: string;
    customInstructionsToggle: string;
    customInstructionsHide: string;
    customInstructionsLabel: string;
    customInstructionsPlaceholder: string;
    planningBtn: string;
    mobileDeepWarning: string;
    recentHeading: string;
    recentLimitHint: string;
  };
  webStatus: {
    vaultWebFallback: string;
    webOnlyBlocked: string;
    openWebSettingsBtn: string;
    switchToVaultBtn: string;
    connectedBadge: string;
    fallbackModalTitle: string;
    fallbackModalMessage: string;
    continueVaultOnlyBtn: string;
  };
  vaultStatus: {
    disabled: string;
    indexing: string;
    empty: string;
    openRagSettingsBtn: string;
  };
  plan: {
    heading: string;
    estLlm: string;
    estWeb: string;
    rerankerBadge: string;
    lowVaultWarning: string;
    enableWebHintBtn: string;
    vaultHits: string;
    preflightNotesHint: string;
    addQuestionBtn: string;
    questionPlaceholder: string;
    searchQueriesToggle: string;
    vaultQueryLabel: string;
    webQueryLabel: string;
    queryFallbackPlaceholder: string;
    subQuestionsLimitReached: string;
    startRunBtn: string;
    savedEvidenceBanner: string;
    synthesizeSavedBtn: string;
    fallbackQ1: string;
    fallbackQ2: string;
    fallbackQ3: string;
    fallbackNotice: string;
    draftTitleLabel: string;
    confirmBackBtn: string;
  };
  error: {
    heading: string;
    fallbackMessage: string;
    collectedHint: string;
    synthesizeNowBtn: string;
    retryBtn: string;
    backToPlanBtn: string;
  };
  progressMsg: {
    generatingPlan: string;
    reviewPlan: string;
    collectingRound: string;
    analyzingGapsRound: string;
    synthesizingReport: string;
    verifyingCitations: string;
    reportReady: string;
    vaultIndexEmpty: string;
    searchingVault: string;
    rerankingVault: string;
    webNotConfigured: string;
    searchingWeb: string;
    extractingPage: string;
    summarizingBatch: string;
    writingFinalReport: string;
    retryingTruncated: string;
    retryingEmpty: string;
    checkingInsights: string;
  };
  progress: {
    stepPlan: string;
    stepCollect: string;
    stepGap: string;
    stepSynthesize: string;
    stepVerify: string;
    stopAndWriteBtn: string;
    liveDraftLabel: string;
    logSummary: string;
  };
  evidence: {
    tabAll: string;
    tabVault: string;
    tabWeb: string;
    empty: string;
    status: {
      full: string;
      snippet: string;
      'blocked-fallback': string;
    };
    resynthesizeBtn: string;
    selectionLockedHint: string;
    confirmResynthOverwriteBtn: string;
    citedBadge: string;
    uncitedBadge: string;
    citedOnlyToggle: string;
  };
  report: {
    editTab: string;
    usedSources: string;
    strippedCitations: string;
    insightsSummary: string;
    conflictsHeading: string;
    gapsHeading: string;
    truncatedWarning: string;
    referencesReadonlyHint: string;
  };
  save: {
    titleLabel: string;
    titlePlaceholder: string;
    folderLabel: string;
    folderPlaceholder: string;
    pickMocBtn: string;
    pickMocPlaceholder: string;
    saveBtn: string;
    updateBtn: string;
    saveCopyBtn: string;
    savingBtn: string;
    savedNotice: string;
    updatedNotice: string;
    restoredPrevNotice: string;
    unsavedChangesBadge: string;
    openSaveTabBtn: string;
    askInChatBtn: string;
    applyMocBtn: string;
    mocApplyStatus: string;
    undoneNotice: string;
    undoDeleteBtn: string;
    confirmUndoDeleteBtn: string;
    undoDeleteTooltip: string;
    undoRestoreBtn: string;
    undoRestoreTooltip: string;
    undoBlockedModifiedNotice: string;
    overwriteModalTitle: string;
    overwriteModalMessage: string;
    overwriteConfirmBtn: string;
  };
  tabs: {
    report: string;
    sources: string;
  };
  pro: {
    depthLocked: string;
    templateLocked: string;
    subQuestionsLocked: string;
    mocLocked: string;
    downgradedSessionNotice: string;
  };
  errors: {
    noLlmProvider: string;
    noSelectedEvidence: string;
    customTemplateMissing: string;
    customTemplateInvalid: string;
    customTemplateNotFound: string;
    noEvidenceCollected: string;
    webSearchFailed: string;
    invalidSaveFolder: string;
    savedFileMissing: string;
  };
  settings: {
    defaultFolder: { name: string; desc: string };
    defaultScope: { name: string; desc: string };
    defaultDepth: { name: string; desc: string };
    defaultTemplate: { name: string; desc: string };
    llmModel: { name: string; desc: string; auto: string };
    customTemplatePath: { name: string; desc: string };
    customTemplateFolder: { name: string; desc: string };
    customTemplateGuide: string;
  };
}

// 최상위 Translation 타입
export interface TranslationDailyNote {
  cmdOpenHub: string;
  cmdMorningBriefing: string;
  cmdEveningWrapup: string;
  cmdPeriodicRollup: string;
  hub: {
    title: string;
    subtitle: string;
    tabBriefing: string;
    tabRollup: string;
    recommendedBadge: string;
    modelLabel: string;
    openSettingsBtn: string;
    noModelBanner: string;
  };
  common: {
    truncatedNotice: string;
    cancelledOnCloseNotice: string;
  };
  briefing: {
    targetNoteLabel: string;
    targetNoteAutoCreate: string;
    morningTitle: string;
    morningDesc: string;
    morningBtn: string;
    eveningTitle: string;
    eveningDesc: string;
    eveningBtn: string;
    generating: string;
    generatingWrapup: string;
    alreadyRunningNotice: string;
    emptyContext: string;
    appliedNotice: string;
    undoneNotice: string;
    undoneWrapupNotice: string;
    restoredNotice: string;
    restoredWrapupNotice: string;
    undoFailedNotice: string;
    duplicateConfirmMorningPrompt: string;
    duplicateConfirmEveningPrompt: string;
    replaceExistingBtn: string;
    insertAsNewBtn: string;
  };
  rollup: {
    presetWeekly: string;
    presetMonthly: string;
    presetCustom: string;
    proRangeNotice: string;
    startDate: string;
    endDate: string;
    foundNotes: string;
    emptyNotesHint: string;
    invalidDateRange: string;
    rangeExceedsMax: string;
    generateBtn: string;
    generating: string;
    progressChunk: string;
    progressReduce: string;
    progressMemory: string;
    memorySkippedNotice: string;
    noNotesFound: string;
    mapReduceBadge: string;
    titleLabel: string;
    titlePlaceholder: string;
    folderLabel: string;
    folderPlaceholder: string;
    savePathPreview: string;
    confirmRegeneratePrompt: string;
    confirmRegenerateBtn: string;
    contentLabel: string;
    editModeBtn: string;
    saveBtn: string;
    updateBtn: string;
    savedNotice: string;
    updatedNotice: string;
    memoryHeading: string;
    saveMemoryBtn: string;
    memorySavedNotice: string;
  };
  settings: {
    heading: string;
    lookbackDays: { name: string; desc: string };
    briefingHeading: { name: string; desc: string; placeholder: string };
    wrapupHeading: { name: string; desc: string; placeholder: string };
    includeMemory: { name: string; desc: string };
    rollupFolder: { name: string; desc: string; placeholder: string; pickPlaceholder: string };
    hierarchicalHeadingWarning: string;
    maxRecentNotes: { name: string; desc: string };
    llmModel: { name: string; desc: string; autoOption: string };
    customBriefingTemplate: { name: string; desc: string };
    customWrapupTemplate: { name: string; desc: string };
    customRollupTemplate: { name: string; desc: string };
    customTemplateStatusValid: string;
    customTemplateStatusMissing: string;
    customTemplateStatusInvalid: string;
    customTemplateGuide: string;
    createStarterShortBtn: string;
    starterCreatedNotice: string;
    proTemplateLocked: string;
    detectedPathLabel: string;
    detectedPathNotCreatedHint: string;
    detectedSourceDailyNotes: string;
    detectedSourcePeriodicNotes: string;
    detectedSourceDefault: string;
  };
  templates: {
    label: string;
    defaultLabel: string;
    pickBtn: string;
    createSampleBtn: string;
    createSampleTooltip: string;
    changeBtn: string;
    resetToDefaultBtn: string;
    missingBadge: string;
    pickPlaceholder: string;
    fallbackNotice: string;
    starter: {
      morningHeading1: string;
      morningGuide1: string;
      morningHeading2: string;
      morningGuide2: string;
      morningHeading3: string;
      morningGuide3: string;
      eveningHeading1: string;
      eveningGuide1: string;
      eveningHeading2: string;
      eveningGuide2: string;
      eveningHeading3: string;
      eveningGuide3: string;
      rollupHeading1: string;
      rollupGuide1: string;
      rollupHeading2: string;
      rollupGuide2: string;
      rollupHeading3: string;
      rollupGuide3: string;
      rollupHeading4: string;
      rollupGuide4: string;
    };
  };
}

export interface Translation {
  settings: TranslationSettings;
  errors: TranslationErrors;
  chat: TranslationChat;
  common: TranslationCommon;
  discovery: TranslationDiscovery;
  uiMessages: TranslationUiMessages;
  mcpServerTools: TranslationMcpServerTools;
  graph: TranslationGraph;
  canvas: TranslationCanvas;
  summarization: TranslationSummarization;
  projects: TranslationProjects;
  modal: TranslationModal;
  splitChat: TranslationSplitChat;
  batchStudio: TranslationBatchStudio;
  voiceNote: TranslationVoiceNote;
  proUpgrade: TranslationProUpgrade;
  vaultHealth: TranslationVaultHealth;
  sourceCapture: TranslationSourceCapture;
  deepResearch: TranslationDeepResearch;
  dailyNote: TranslationDailyNote;
}

// DeepPartial 타입
export type DeepPartial<T> = T extends object ? {
  [P in keyof T]?: DeepPartial<T[P]>;
} : T;

// dot-notation TranslationKeys
type DotPrefix<T extends string> = T extends "" ? "" : `.${T}`;

export type DotNestedKeys<T> = (
  T extends object
    ? { [K in Exclude<keyof T, symbol>]: `${K}${DotPrefix<DotNestedKeys<T[K]>>}` }[Exclude<keyof T, symbol>]
    : ""
) extends infer D ? Extract<D, string> : never;

export type TranslationKeys = DotNestedKeys<Translation>;