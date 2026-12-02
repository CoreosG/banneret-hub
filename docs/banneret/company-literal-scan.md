# Company literal scanner

Run `node scripts/banneret/company-literals.mjs` with Node.js 24 and Git. The scanner finds its
checkout relative to the script. It reads tracked and non-ignored untracked text files under
`apps/`, `packages/` and `docs/banneret/`. It skips test files, test and fixture directories,
symbolic links, binary files and files that are invalid UTF-8.

| Environment variable           | Input                                                                                      |
| ------------------------------ | ------------------------------------------------------------------------------------------ |
| `BANNERET_LITERALS_FILE`       | UTF-8 text with one literal per line. Blank lines and lines starting with `#` are ignored. |
| `BANNERET_LITERALS_ALLOW_FILE` | Optional UTF-8 JSON array of counted allowances.                                           |

Resolve input paths from the command's working directory. Keep both inputs in private configuration
and run the scanner from a trusted checkout. Matching is case-insensitive. Surrounding whitespace is
trimmed from list entries. Punctuation, underscores, hyphens and camelCase transitions mark token
boundaries. A literal that includes a separator can still match as a whole. Multiple occurrences
on the same line count separately.

An allowance has the form `{"path":"apps/sample/index.ts","token":"exampleco","count":2}`. Use
an exact repository-relative path with forward slashes, a listed literal and a positive integer.
The pair of path and case-insensitive literal must be unique. Each allowance must be used exactly
as many times as it specifies.

| Exit code | Output                                                                                                                                                                       |
| --------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `0`       | `no literal list supplied` when the variable is unset. Otherwise the summary reports a passing scan.                                                                         |
| `1`       | Match diagnostics give the SHA-256 of the repository-relative UTF-8 path and the one-based line number. Unused allowances give the same path digest and the remaining count. |
| `2`       | Input or checkout error, including an empty literal list. The diagnostic names the failed operation.                                                                         |

The scan summary reports unexpected matches, allowed matches and unused allowance counts.
Diagnostics omit the literal, the source line and the raw path.
