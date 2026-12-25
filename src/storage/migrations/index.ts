import { questionnaireOperations } from './155-questionnaire-operations';
import { questionnaireGroupAccess } from './154-questionnaire-group-access';
import { birthdayDelivery } from './153-birthday-delivery';
import { birthdaySources } from './152-birthday-sources';
import { commandRequests } from './151-command-requests';
import { memoryRetiredSources } from './150-memory-retired-sources';
import { memoryReflections } from './149-memory-reflections';
import { memoryEvidence } from './148-memory-evidence';
import { mastraWorkflows } from './147-mastra-workflows';
import { chatIntroductions } from './146-chat-introductions';
import { routingReasons } from './145-routing-reasons';
import { authorReserve } from './144-author-reserve';
import { questionnaireDeletionRevision } from './143-questionnaire-deletion-revision';
import { submittedQuestionnairePicture } from './142-submitted-questionnaire-picture';
import { questionnaireCompletionEvidence } from './141-questionnaire-completion-evidence';
import { memberEvents } from './140-member-events';
import { submittedQuestionnaires } from './139-submitted-questionnaires';
import { cabinetReminderPrivacy } from './138-cabinet-reminder-privacy';
import { cabinetOperationResults } from './137-cabinet-operation-results';
import { authorWorkControl } from './136-author-work-control';
import { taskUploadDeadline } from './135-task-upload-deadline';
import { tokenBreakdown } from './134-token-breakdown';
import { questionnairePicture } from './133-questionnaire-picture';
import { drawingArchive } from './132-drawing-archive';
import { participantRecheck } from './131-participant-recheck';
import { toolActivity } from './130-tool-activity';
import { muteWarnings } from './129-mute-warnings';
import { groupReminderWording } from './128-group-reminder-wording';
import { chatRestrictions } from './127-chat-restrictions';
import { cabinetPins } from './126-cabinet-pin-requests';
import { cabinetPolls } from './125-cabinet-polls';
import { cabinetControlRequests } from './124-cabinet-control-requests';
import { productConditions } from './121-product-conditions';
import { personaWordings } from './122-persona-wordings';
import { documentQuotaExceptions } from './123-document-quota-exceptions';
import { messageReferences } from './120-message-references';
import { memeScenes } from './119-meme-scenes';
import { taskChoice } from './118-task-choice';
import { recapCheckpoints } from './117-recap-checkpoints';
import { longTasks } from './116-long-tasks';
import { delegationOperations } from './115-delegation-operations';
import { privateContexts } from './114-private-contexts';
import { reminderDestination } from './112-reminder-destination';
import { shownSelections } from './107-shown-selections';
import { replyCards } from './111-reply-cards';
import { replyActions } from './110-reply-actions';
import { pinRequests } from './109-pin-requests';
import { chatPolls } from './108-chat-polls';
import { messageAttachments } from './106-message-attachments';
import { recordingTranscripts } from './113-recording-transcripts';
import { searchResearch } from './105-search-research';
import { productPositions } from './104-product-positions';
import { ownerVkRouting } from './103-owner-vk-routing';
import { choiceObservation } from './102-choice-observation';
import { forwardedSources } from './101-forwarded-sources';
import { privateTurnDeadline } from './100-private-turn-deadline';
import { routingDiagnostics } from './099-routing-diagnostics';
import { replyReviews } from './098-reply-reviews';
import { groupChoices } from './097-group-choices';
import { pendingWebPhotos } from './096-pending-web-photos';
import { participantActivity } from './093-participant-activity';
import { cabinetLive } from './095-cabinet-live';
import { participantHistory } from './094-participant-history';
import { mediaTokenMetrics } from './092-media-token-metrics';
import { cabinetOperationMetrics } from './091-cabinet-operation-metrics';
import { cabinetImageLimit } from './090-cabinet-image-limit';
import { cabinetResets } from './089-cabinet-resets';
import { cabinetRequestMetrics } from './088-cabinet-request-metrics';
import { vkPrivateBridge } from './087-vk-private-bridge';
import { ownerCommandRequests } from './086-owner-command-requests';
import { ownerServiceNotices } from './085-owner-service-notices';
import { reminderListDisclosure } from './081-reminder-list-disclosure';
import { groupReminders } from './080-group-reminders';
import { messagePhotos } from './073-message-photos';
import { imageGeneration } from './078-image-generation';
import { webAnswerSources } from './079-web-answer-sources';
import { documentRequestFiles } from './082-document-request-files';
import { documentProcessingQuota } from './083-document-processing-quota';
import { documentPrompts } from './084-document-prompts';
import { documentRequests } from './077-document-requests';
import { messageDocuments } from './076-message-documents';
import { speechJobs } from './075-speech-jobs';
import { messageVoiceRecordings } from './074-message-voice-recordings';
import { semanticHistory } from './072-semantic-history';
import { recapRequests } from './071-recap-requests';
import { reminderClarificationPrompts } from './070-reminder-clarification-prompts';
import { conversationTopics } from './069-conversation-topics';
import { chatRequestMetrics } from './049-chat-request-metrics';
import { llmRecovery } from './048-llm-recovery';
import { questionnairePresentation } from './047-questionnaire-presentation';
import { questionnaireHistory } from './046-questionnaire-history';
import { questionnaireProfile } from './045-questionnaire-profile';
import { starterPersonas } from './044-starter-personas';
import { summaryBudget } from './043-summary-budget';
import { chatSummaries } from './042-chat-summaries';
import { questionnaireProgress } from './036-questionnaire-progress';
import { participantDepartures } from './037-participant-departures';
import { questionnaireDelivery } from './038-questionnaire-delivery';
import { profileInferenceRejections } from './041-profile-inference-rejections';
import { profileUpdateBudget } from './040-profile-update-budget';
import { profileUpdateQueue } from './039-profile-update-queue';
import { questionnaireTemplate } from './035-questionnaire-template';
import { chatPassport } from './034-chat-passport';
import { profileCommands } from './032-profile-commands';
import { questionnaireInvitations } from './033-questionnaire-invitations';
import { memberGreetings } from './031-member-greetings';
import { toolAnswerSubjects } from './030-tool-answer-subjects';
import { profileFactEvents } from './029-profile-fact-events';
import { delegationFinalBudget } from './028-delegation-final-budget';
import { addressPreferences } from './027-address-preferences';
import { participantRegistry } from './026-participant-registry';
import { personalReminders } from './024-personal-reminders';
import { personalData } from './025-personal-data';
import { autonomousReplies } from './023-autonomous-replies';
import { chatAuthorLabels } from './022-chat-author-labels';
import { connectionPauseReason } from './021-connection-pause-reason';
import { chatTokenBudget } from './020-chat-token-budget';
import { responseRateAndFlood } from './019-response-rate-and-flood';
import { chatHistoryRetention } from './018-chat-history-retention';
import { chatControl } from './016-chat-control';
import { chatLimits } from './017-chat-limits';
import { adminRecovery } from './015-admin-recovery';
import { chatDisclosure } from './014-chat-disclosure';
import { membershipSignalDeduplication } from './013-membership-signal-deduplication';
import { responseTraces } from './012-response-traces';
import { removeLegacyChatPrompt } from './011-remove-legacy-chat-prompt';
import { contextOrderIndex } from './010-context-order-index';
import { contextInput } from './009-context-input';
import { messageRouting } from './008-message-routing';
import { chatQueue } from './007-chat-queue';
import { versionedContent } from './006-versioned-content';
import { chatConnectionLifecycle } from './005-chat-connection-lifecycle';
import { botAdministration } from './004-bot-administration';
import { journalAndChats } from './001-journal-and-chats';
import { messagesFts } from './002-messages-fts';
import { participantsAndProfiles } from './003-participants-and-profiles';
export interface Migration {
  readonly version: number;
  readonly name: string;
  readonly sql: string;
}
import { recapClarifications } from './055-recap-clarifications';
import { explicitPassportEditors } from './056-explicit-passport-editors';
import { personalDisputes } from './058-personal-disputes';
import { connectionRecovery } from './059-connection-recovery';
import { reminderConfirmationRecovery } from './060-reminder-confirmation-recovery';
import { questionnairePublicAnswers } from './061-questionnaire-public-answers';
import { questionnaireInvitationDelivery } from './062-questionnaire-invitation-delivery';
import { groupReplyGate } from './063-group-reply-gate';
import { chatSummaryRetry } from './064-chat-summary-retry';
import { recapHistoryRecovery } from './065-recap-history-recovery';
import { recapSourceExclusions } from './066-recap-source-exclusions';
import { pollCheckpoints } from './067-poll-checkpoints';
import { pollRecovery } from './068-poll-recovery';
import { controlCommandOrigin } from './057-control-command-origin';
import { questionnaireReplacement } from './054-questionnaire-replacement';
import { pausedResetRequests } from './053-paused-reset-requests';
import { questionnaireRemoval } from './052-questionnaire-removal';
import { questionnaireAnswerEdits } from './051-questionnaire-answer-edits';
import { questionnaireCompletion } from './050-questionnaire-completion';

export const migrations: readonly Migration[] = [
  journalAndChats,
  messagesFts,
  participantsAndProfiles,
  botAdministration,
  chatConnectionLifecycle,
  versionedContent,
  chatQueue,
  messageRouting,
  contextInput,
  contextOrderIndex,
  removeLegacyChatPrompt,
  responseTraces,
  membershipSignalDeduplication,
  chatDisclosure,
  adminRecovery,
  chatControl,
  chatLimits,
  chatHistoryRetention,
  responseRateAndFlood,
  chatTokenBudget,
  connectionPauseReason,
  chatAuthorLabels,
  autonomousReplies,
  personalReminders,
  personalData,
  participantRegistry,
  addressPreferences,
  delegationFinalBudget,
  profileFactEvents,
  toolAnswerSubjects,
  memberGreetings,
  profileCommands,
  questionnaireInvitations,
  chatPassport,
  questionnaireTemplate,
  questionnaireProgress,
  participantDepartures,
  questionnaireDelivery,
  profileUpdateQueue,
  profileUpdateBudget,
  profileInferenceRejections,
  chatSummaries,
  summaryBudget,
  starterPersonas,
  questionnaireProfile,
  questionnaireHistory,
  questionnairePresentation,
  llmRecovery,
  chatRequestMetrics,
  questionnaireCompletion,
  questionnaireAnswerEdits,
  questionnaireRemoval,
  pausedResetRequests,
  questionnaireReplacement,
  recapClarifications,
  explicitPassportEditors,
  controlCommandOrigin,
  personalDisputes,
  connectionRecovery,
  reminderConfirmationRecovery,
  questionnairePublicAnswers,
  questionnaireInvitationDelivery,
  groupReplyGate,
  chatSummaryRetry,
  recapHistoryRecovery,
  recapSourceExclusions,
  pollCheckpoints,
  pollRecovery,
  conversationTopics,
  reminderClarificationPrompts,
  recapRequests,
  semanticHistory,
  messagePhotos,
  messageVoiceRecordings,
  speechJobs,
  messageDocuments,
  documentRequests,
  imageGeneration,
  webAnswerSources,
  groupReminders,
  reminderListDisclosure,
  documentRequestFiles,
  documentProcessingQuota,
  documentPrompts,
  ownerServiceNotices,
  ownerCommandRequests,
  vkPrivateBridge,
  cabinetRequestMetrics,
  cabinetResets,
  cabinetImageLimit,
  cabinetOperationMetrics,
  mediaTokenMetrics,
  participantActivity,
  participantHistory,
  cabinetLive,
  pendingWebPhotos,
  groupChoices,
  replyReviews,
  routingDiagnostics,
  privateTurnDeadline,
  forwardedSources,
  choiceObservation,
  ownerVkRouting,
  productPositions,
  searchResearch,
  messageAttachments,
  shownSelections,
  chatPolls,
  pinRequests,
  replyActions,
  replyCards,
  reminderDestination,
  recordingTranscripts,
  privateContexts,
  delegationOperations,
  longTasks,
  recapCheckpoints,
  taskChoice,
  memeScenes,
  messageReferences,
  productConditions,
  personaWordings,
  documentQuotaExceptions,
  cabinetControlRequests,
  cabinetPolls,
  cabinetPins,
  chatRestrictions,
  groupReminderWording,
  muteWarnings,
  toolActivity,
  participantRecheck,
  drawingArchive,
  questionnairePicture,
  tokenBreakdown,
  taskUploadDeadline,
  authorWorkControl,
  cabinetOperationResults,
  cabinetReminderPrivacy,
  submittedQuestionnaires,
  memberEvents,
  questionnaireCompletionEvidence,
  submittedQuestionnairePicture,
  questionnaireDeletionRevision,
  authorReserve,
  routingReasons,
  chatIntroductions,
  mastraWorkflows,
  memoryEvidence,
  memoryReflections,
  memoryRetiredSources,
  commandRequests,
  birthdaySources,
  birthdayDelivery,
  questionnaireGroupAccess,
  questionnaireOperations,
];
