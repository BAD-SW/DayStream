// Types
export type { Tenant } from './types/tenant';
export type { Business } from './types/business';
export type { User, UserRole, Persona } from './types/user';
export type { ApiResponse, ApiError } from './types/api';
export type { ConfigDefinition, FeatureFlag, PaginatedResult } from './types/config';
export type {
  QueryExecuteRequest,
  QueryExecuteResponse,
  ColumnInfo,
  SchemaTable,
  SavedQueryDTO,
  QueryHistoryDTO,
} from './types/query-editor';
export type {
  ContextLevel,
  ActiveContext,
  SwitchableContext,
  ContextSwitchAuditEntry,
  ContextState,
} from './types/context';
export type {
  ReportColumn,
  ReportColumnType,
  ReportColumnAlign,
  ReportRunMeta,
  ReportRunResult,
  ReportSection,
  ReportExportFormat,
} from './reports/types';
export type {
  ThemeScope,
  BuiltInThemeId,
  CfgTheme,
  ThemeListItem,
  ResolvedTheme,
  CreateThemeDto,
  UpdateThemeDto,
  ApplyThemeDto,
  ApplyThemeResponse,
} from './types/theme';
export type {
  DocumentPlaceholder,
  DocumentFieldKey,
  DocumentArtifactType,
  DocumentTableRow,
  DocumentDetailsTable,
} from './documents/catalog';

// Constants
export { USER_ROLES, PERSONAS } from './constants/roles';
export { ERROR_CODES } from './constants/error-codes';
export { CONFIG_KEYS } from './constants/config-keys';
export {
  SUPPORTED_LANGUAGES, TRANSLATED_LANGUAGES, languageLocale, SUPPORTED_CURRENCIES, DEFAULT_LANGUAGE, LANGUAGE_DETAILS, LANGUAGE_LABELS, LANGUAGE_OPTIONS,
  isSupportedLanguage, languageFromText, supportedLanguagesText,
} from './constants/supported';
export type { SupportedLanguage, TranslatedLanguage, SupportedCurrency } from './constants/supported';
export { COUNTRIES, countryNameToIso2, countryNameToDialCode, iso2ToCountry } from './constants/countries';
export type { CountryInfo } from './constants/countries';
export {
  LIFECYCLE_STAGES, LIFECYCLE_STAGE_LABELS, lifecycleStageLabel,
  PERSON_SOURCE_LABELS, personSourceLabel, PEOPLE_VIEWS,
  LEAD_SOURCE_LABELS, LEAD_SOURCES, DEFAULT_LEAD_STAGES,
} from './constants/people';
export type { LifecycleStageValue } from './constants/people';

// Document branding catalog
export {
  DOCUMENT_ARTIFACT_TYPES,
  getArtifactType,
  isKnownArtifactType,
  DETAILS_TABLE_TOKEN,
} from './documents/catalog';

// Campaign templates (Phase 43)
export {
  CAMPAIGN_CHANNELS, isCampaignChannel, CAMPAIGN_PLACEHOLDERS, CAMPAIGN_PLACEHOLDER_TOKENS, CAMPAIGN_LINK_TOKENS,
  CAMPAIGN_RULES, measureSms,
} from './campaigns/catalog';
export type { CampaignChannel, CampaignPlaceholder, CampaignPlaceholderGroup, SmsMeasure } from './campaigns/catalog';
export { CRITERIA, CRITERION_GROUPS, LOOKUP_KINDS, criterionSpec, validateCriteria, MAX_CRITERIA, AUDIENCE_EXCLUSIONS } from './campaigns/criteria';
export type { Criterion, CriterionSpec, CriterionGroup, CriterionProblem, FieldSpec, LookupKind, AudienceExclusion } from './campaigns/criteria';
// Forms (spec 51)
export {
  FORM_ITEM_TYPES,
  validateFormDefinition,
  validateFormAnswers,
  isSignedForm,
  entriesByColumn,
  MAX_FORM_COLUMNS,
  MAX_FORM_OPTIONS,
} from './forms/definition';
export type {
  FormItem,
  FormItemType,
  FormDefinition,
  FormApplies,
  FormAnswer,
  FormValidationIssue,
} from './forms/definition';

// Check-in screen wording (spec 51, gap 3)
export {
  CHECK_IN_TEXT_KEYS, CHECK_IN_TEXT_FIELDS, CHECK_IN_TEXT_PLACEHOLDERS, CHECK_IN_TEXT_DEFAULTS, EDITABLE_CHECK_IN_TEXT_KEYS,
  checkInTextFor, fillText, fillCheckInTexts,
} from './checkin/text';
export type { CheckInText, CheckInTextKey, CheckInTextField } from './checkin/text';
// Utilities
export { formatCurrency } from './utils/currency';
export { formatDate, formatDateTime } from './utils/date';
export { generateSlug } from './utils/slug';

// Phase 44: comparing translation files with English (the translation command and the checks)
export { placeholdersOf, pluralForms, neededKeys, compareBundles } from './i18n/check';
export type { TranslationBundle, BundleProblems } from './i18n/check';

// Phase 44: a business's languages and the offering texts it translates (requirements 8 and 9)
export { TRANSLATABLE_FIELDS, TRANSLATABLE_ENTITIES, isTranslatableEntity, businessLanguages } from './i18n/offerings';
export type { TranslatableEntity, TranslatableField, TranslationFields } from './i18n/offerings';
