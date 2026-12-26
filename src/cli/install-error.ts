// A user-facing failure: rendered as a clean themed line (never a Node stack
// trace), with an optional actionable hint. Everything that can fail during an
// apply throws one of these so the installer fails gracefully.
// Its text gets printed: name the file and the entry, but never put in what a parser or
// another program said, because that can repeat a line with a key.
export class InstallError extends Error {
  hint?: string;
  constructor(message: string, hint?: string) {
    super(message);
    this.name = 'InstallError';
    this.hint = hint;
  }
}

/**
 * What an error says, if that is safe to print: our own text, or a failed file operation,
 * which Node describes by its code and path. Undefined for any other.
 */
export function printableCause(error: unknown): string | undefined {
  if (error instanceof InstallError) {
    return error.hint ? `${error.message} ${error.hint}` : error.message;
  }
  if (!(error instanceof Error)) return undefined;
  const { code, syscall, path } = error as NodeJS.ErrnoException;
  return code && syscall && path && !syscall.startsWith('spawn')
    ? `${code} for ${path}.`
    : undefined;
}

/**
 * Why a JSON file could not be read or changed, as fixed text. The parser's own message
 * repeats a piece of the file, which can be a key.
 */
export function jsonFileProblem(error: unknown): string {
  if (error instanceof SyntaxError) return 'It is not valid JSON.';
  return printableCause(error) ?? 'Its content is not in the expected form.';
}
