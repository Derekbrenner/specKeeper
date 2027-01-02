import type { ClaudeConnector } from "../connect/index.ts";
import type { RepositoryCreator } from "../repository/index.ts";
import type { TrackResult } from "../projects/track.ts";

/** What a command may touch besides the file system. Tests substitute their own. */
export interface CliIo {
  readonly cwd: string;
  readonly stdout: (text: string) => void;
  readonly stderr: (text: string) => void;
  /** Asks the person a yes or no question. Absent when nobody can answer, as in a script. */
  readonly ask?: (question: string) => Promise<boolean>;
  /** The environment a command that starts another program gives it. Absent: the process's own. A test passes its stand-in's. */
  readonly env?: NodeJS.ProcessEnv;
  /** Looks at and changes the user's Claude Code setup, which is outside the project. Absent, as in tests: it is left alone. */
  readonly claudeCode?: ClaudeConnector;
  /** Makes a folder without Git a repository, on GitHub too. Absent, as in tests: none is made. */
  readonly repositories?: RepositoryCreator;
  /** Puts a project on the user's list of tracked projects, which is outside the project. Absent, as in tests: the list is left alone. */
  readonly track?: (projectRoot: string) => TrackResult;
}

/** Exit codes shared by every command (REV-06). */
export const EXIT_OK = 0;
/** Validation errors or a failed run. */
export const EXIT_FAILED = 1;
/** The command line itself was wrong. */
export const EXIT_USAGE = 2;

export class UsageError extends Error {}

export interface Command {
  readonly name: string;
  readonly usage: string;
  readonly summary: string;
  /** Returns the process exit code. */
  readonly run: (args: readonly string[], io: CliIo) => Promise<number>;
}
