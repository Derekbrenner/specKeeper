/** The project: where it is, its settings and `init` (NEW-01). */
export {
  CONFIG_PATH,
  ConfigError,
  DEFAULT_EXCLUDE,
  DEFAULT_MODEL,
  DEFAULT_REVIEW_MODE,
  DEFAULT_SPEC_ROOT,
  DEFAULT_TIMEOUT_SECONDS,
  EVIDENCE_DIR,
  LOCAL_DIR,
  ModelNameSchema,
  ProjectConfigSchema,
  REVIEW_MODES,
  RelativePathSchema,
  STATE_DIR,
  parseProjectConfig,
  redactionPattern,
  relativePathProblem,
  renderProjectConfig,
} from "./config.ts";
export type { ProjectConfig, ReviewMode } from "./config.ts";
export { globReachesInto, globsCover, isExcluded, matchesAnyGlob, matchesGlob } from "./glob.ts";
export { findConfiguredRoot, loadProject } from "./project.ts";
export type { ModelSettings, Project, RedactSettings, TagDimension } from "./project.ts";
