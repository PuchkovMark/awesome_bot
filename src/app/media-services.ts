import type { QueueHandlerInput } from '../core/chat-queue/types';
import { mediaCapabilities } from './media-capabilities';
import { imageGeneration } from './image-generation';
import { openAiImageGenerator } from '../images/openai';
import { readDocument } from '../documents/reader';
import { createDocumentConverter, type DocumentConverter } from '../documents/converter';
import { weatherService } from '../weather/session';
import { webSearch, type WebSearch } from '../web-search/search';
import { searxng } from '../web-search/marketplaces/searxng';
import { serper } from '../web-search/serper';
import { tavily, tavilyExtract, tavilyResearch } from '../web-search/tavily';
import { documentAccess } from './document-tools';
import { documentQuotaPolicy } from '../storage/document-request-store';
import type { ConnectionScope, ChannelAdapter } from '../contracts';
import type { createChatOnboarding } from '../core/chat-onboarding/service';
import type { Storage } from '../storage';
import type { SafeLogger } from '../logger';
import type { ApplicationConfig } from '../config/application';

export interface MediaDependencies {
  readonly generateImage?: import('../contracts/image-generation').GenerateImage;
  readonly weather?: ReturnType<typeof weatherService>;
  readonly webSearch?: WebSearch;
  readonly documentConverter?: DocumentConverter;
}

type Disclosure = Pick<
  ReturnType<typeof createChatOnboarding>,
  | 'configureDocuments'
  | 'configureImageGeneration'
  | 'configureWeather'
  | 'weatherDisclosed'
  | 'configureWebSearch'
  | 'imageGenerationDisclosed'
  | 'webSearchDisclosed'
  | 'documentDisclosed'
>;

interface MediaSetup {
  storage: Storage;
  channel: ChannelAdapter;
  onboarding: Disclosure;
  config: Pick<ApplicationConfig, 'images' | 'documents' | 'webSearch' | 'databasePath'>;
  dependencies: MediaDependencies;
  logger: Pick<SafeLogger, 'event'>;
  group: (chatId: ConnectionScope['chatId']) => boolean;
}

/** Порты создаются один раз, раскрытие и возможности проверяются в текущем обращении. */
export function createMediaServices({
  storage,
  channel,
  onboarding,
  config,
  dependencies,
  logger,
  group,
}: MediaSetup) {
  if (config.documents) onboarding.configureDocuments();
  const generateImage =
    dependencies.generateImage ?? (config.images && openAiImageGenerator(config.images.apiKey));
  if (generateImage) onboarding.configureImageGeneration();
  const imageDisclosed = (work: { scope: ConnectionScope; disclosureVersion?: number }) =>
    onboarding.imageGenerationDisclosed(work.scope, work.disclosureVersion);
  const imageService = generateImage && imageGeneration(storage, generateImage, imageDisclosed);
  const createWeather = dependencies.weather ?? (config.webSearch && weatherService());
  if (createWeather) onboarding.configureWeather();
  const weather = createWeather && {
    create: createWeather,
    disclosed: (work: QueueHandlerInput) =>
      onboarding.weatherDisclosed(work.scope, work.disclosureVersion),
    observe: (outcome: import('../tools/weather').WeatherOutcome, durationMs: number) =>
      logger.event({ event: 'get_weather', outcome, durationMs }, 'info'),
  };
  const searchService =
    dependencies.webSearch ??
    (config.webSearch &&
      webSearch({
        market: searxng(),
        ...(config.webSearch.serper && { serper: serper(config.webSearch.serper) }),
        ...(config.webSearch.tavily && { tavily: tavily(config.webSearch.tavily) }),
        ...(config.webSearch.tavily &&
          config.webSearch.extract && { extract: tavilyExtract(config.webSearch.tavily) }),
        ...(config.webSearch.tavily &&
          config.webSearch.research && {
            research: tavilyResearch(config.webSearch.tavily, config.webSearch.research),
          }),
        observe: (provider, outcome, durationMs, mode, depth) =>
          logger.event(
            {
              event: 'web_search',
              provider,
              outcome,
              durationMs,
              mode,
              ...(depth && { depth }),
            },
            'info',
          ),
      }));
  if (searchService) onboarding.configureWebSearch();
  const searchDisclosed = (work: { scope: ConnectionScope; disclosureVersion?: number }) =>
    onboarding.webSearchDisclosed(work.scope, work.disclosureVersion);
  const converter = config.documents && createDocumentConverter();
  const documents = converter
    ? {
        reader: readDocument,
        create: converter.create,
        converter: dependencies.documentConverter ?? converter,
        disclosed: (work: { scope: ConnectionScope; disclosureVersion?: number }) =>
          onboarding.documentDisclosed(work.scope, work.disclosureVersion),
      }
    : undefined;
  const describeMedia = (
    work: { scope: ConnectionScope; disclosureVersion?: number },
    caps: import('../contracts/capabilities').CapabilitySnapshot,
  ) => {
    const disclosed = !!documents?.disclosed(work);
    return mediaCapabilities(
      caps,
      !!imageService && imageDisclosed(work),
      disclosed,
      group(work.scope.chatId),
      disclosed && caps.support.uploadDocument === 'supported'
        ? documentQuotaPolicy(storage, work.scope)
        : 'standard',
    );
  };
  const mediaHelp = async (work: QueueHandlerInput) =>
    describeMedia(work, await channel.capabilities({ chatId: work.scope.chatId }));
  const selectDocument = documents && documentAccess(storage, channel);
  return {
    imageService,
    imageDisclosed,
    weather,
    searchService,
    searchDisclosed,
    documents,
    describeMedia,
    mediaHelp,
    selectDocument,
  };
}
