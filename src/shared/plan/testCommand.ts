// How a plan's work is tested, worked out so nobody has to type it: what the project itself says, else what the plan
// says it will be tested with, else the usual command for the language it is written in. The builder is told the
// command and makes it pass, so in a new project the first task sets it up.

/** The runners a plan may name, each with the one command it stands for. Only these are ever run: nothing written in a
 *  plan becomes a command itself. */
const RUNNERS: readonly [RegExp, string][] = [
  [/`(?:npm (?:run )?test)\b/gi, 'npm test'],
  [/`pnpm (?:run )?test\b/gi, 'pnpm test'],
  [/`yarn (?:run )?test\b/gi, 'yarn test'],
  [/`bun (?:run )?test\b/gi, 'bun test'],
  [/`deno (?:task )?test\b/gi, 'deno test'],
  [/`(?:python3? -m |uv run |poetry run )?pytest\b/gi, 'pytest'],
  [/`cargo test\b/gi, 'cargo test'],
  [/`go test\b/gi, 'go test ./...'],
  [/`dotnet test\b/gi, 'dotnet test'],
  [/`mvn (?:-\w+ )*(?:test|verify)\b/gi, 'mvn test'],
  [/`flutter test\b/gi, 'flutter test'],
  [/`dart test\b/gi, 'dart test'],
  [/`mix test\b/gi, 'mix test']
]

/** The runner the plan names most often, or '' when it names none. */
export function testInPlan(plan: string): string {
  let best = ''
  let most = 0
  for (const [name, command] of RUNNERS) {
    const n = plan.match(name)?.length ?? 0
    if (n > most) [best, most] = [command, n]
  }
  return best
}

/** The usual command for a project with these files at its top, when neither it nor its plan says. */
function usualFor(files: readonly string[]): string {
  const has = (p: RegExp): boolean => files.some((f) => p.test(f))
  if (has(/^package\.json$/i)) return 'npm test'
  if (has(/^(requirements.*\.txt|setup\.(py|cfg)|Pipfile|manage\.py)$|\.py$/i)) return 'pytest'
  if (has(/\.(sln|slnx|csproj|fsproj)$/i)) return 'dotnet test'
  if (has(/^pom\.xml$/i)) return 'mvn test'
  if (has(/^pubspec\.yaml$/i)) return 'flutter test'
  if (has(/^mix\.exs$/i)) return 'mix test'
  return 'npm test'
}

/** `detected` is what the project itself says ('' when nothing), `files` the names at its top. */
export const planTestCommand = (detected: string, plan: string, files: readonly string[]): string => detected || testInPlan(plan) || usualFor(files)
