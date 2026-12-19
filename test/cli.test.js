import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, test } from 'node:test'
import { fileURLToPath } from 'node:url'

const CLI = fileURLToPath(new URL('../bin/cli.js', import.meta.url))

let cwd

before(() => {
  cwd = mkdtempSync(join(tmpdir(), 'bestikk-changelog-cli-'))
})

after(() => {
  rmSync(cwd, { recursive: true, force: true })
})

// Runs the CLI outside of any git repository, with a deterministic author, so the git-based
// inference (author, previous tag, repo URL) can't leak the host environment into the output.
function cli(...args) {
  return cliIn(cwd, ...args)
}

function cliIn(dir, ...args) {
  return spawnSync(process.execPath, [CLI, ...args], {
    cwd: dir,
    encoding: 'utf8',
    env: { ...process.env, GITHUB_ACTOR: 'octocat', GIT_CEILING_DIRECTORIES: tmpdir() },
  })
}

test('release rolls the Unreleased section of the given file', () => {
  writeFileSync(join(cwd, 'CHANGELOG.md'), '# Changelog\n\n## [Unreleased]\n\n### Added\n\n- Something\n')
  const { status, stderr } = cli('release', '1.0.0', '--file', 'CHANGELOG.md', '--date', '2024-01-15')
  assert.equal(stderr, '')
  assert.equal(status, 0)
  assert.equal(
    readFileSync(join(cwd, 'CHANGELOG.md'), 'utf8'),
    '# Changelog\n\n## [Unreleased]\n\n## [1.0.0] - 2024-01-15\n\n### Added\n\n- Something\n',
  )
})

test('notes accepts "--option=value" and options before the command', () => {
  writeFileSync(join(cwd, 'NOTES.md'), '## [Unreleased]\n\n## [1.0.0] - 2024-01-15\n\n### Added\n\n- Something\n')
  const { status, stdout } = cli('--file=NOTES.md', 'notes', '1.0.0')
  assert.equal(status, 0)
  assert.match(stdout, /Released on: 2024-01-15\nReleased by: octocat/)
  assert.match(stdout, /### Added\n\n- Something/)
})

test('notes accepts "--published-by", and omits the line when it is empty', () => {
  writeFileSync(join(cwd, 'PUBLISHED.md'), '## [1.0.0] - 2024-01-15\n\n### Added\n\n- Something\n')
  const custom = cli('notes', '1.0.0', '--file', 'PUBLISHED.md', '--published-by', 'GitLab CI')
  assert.equal(custom.status, 0)
  assert.match(custom.stdout, /\nPublished by: GitLab CI\n/)
  const omitted = cli('notes', '1.0.0', '--file', 'PUBLISHED.md', '--published-by=')
  assert.equal(omitted.status, 0)
  assert.doesNotMatch(omitted.stdout, /Published by/)
})

test('notes infers the repository URL from an "origin" remote with a trailing slash', () => {
  const repo = join(cwd, 'repo')
  mkdirSync(repo)
  execFileSync('git', ['init', '-q'], { cwd: repo })
  execFileSync('git', ['remote', 'add', 'origin', 'https://github.com/octocat/hello-world.git/'], { cwd: repo })
  writeFileSync(join(repo, 'CHANGELOG.md'), '## [1.0.0] - 2024-01-15\n\n### Added\n\n- Something\n')
  const { status, stdout } = cliIn(repo, 'notes', '1.0.0', '--file', 'CHANGELOG.md', '--previous-tag', 'v0.9.0')
  assert.equal(status, 0)
  assert.match(stdout, /\[full diff]\(https:\/\/github\.com\/octocat\/hello-world\/compare\/v0\.9\.0\.\.\.v1\.0\.0\)/)
})

test('notes mentions each "--contributor" on a "Contributors" line', () => {
  writeFileSync(join(cwd, 'CONTRIBUTORS.md'), '## [1.0.0] - 2024-01-15\n\n### Added\n\n- Something\n')
  const { status, stdout } = cli(
    'notes',
    '1.0.0',
    '--file',
    'CONTRIBUTORS.md',
    '--contributor',
    'a',
    '--contributor=@b',
  )
  assert.equal(status, 0)
  assert.match(stdout, /\nContributors: @a, @b\n/)
})

test('notes refuses a "--contributor" that is not a GitHub user name', () => {
  writeFileSync(join(cwd, 'BAD-CONTRIBUTOR.md'), '## [1.0.0] - 2024-01-15\n\n### Added\n\n- Something\n')
  const { status, stdout, stderr } = cli('notes', '1.0.0', '--file', 'BAD-CONTRIBUTOR.md', '--contributor', 'John Doe')
  assert.equal(status, 1)
  assert.equal(stdout, '')
  assert.match(stderr, /Invalid contributor "John Doe"/)
})

test('notes has no "Contributors" line without "--contributor"', () => {
  writeFileSync(join(cwd, 'NO-CONTRIBUTORS.md'), '## [1.0.0] - 2024-01-15\n\n### Added\n\n- Something\n')
  const { status, stdout } = cli('notes', '1.0.0', '--file', 'NO-CONTRIBUTORS.md')
  assert.equal(status, 0)
  assert.doesNotMatch(stdout, /Contributors/)
})

// Makes a git repository with one commit for each tag, in the given order, and an "origin" remote.
function repoWithTags(name, tags) {
  const repo = join(cwd, name)
  mkdirSync(repo)
  const git = (...args) =>
    execFileSync('git', ['-c', 'user.name=octocat', '-c', 'user.email=octocat@example.com', ...args], { cwd: repo })
  git('init', '-q')
  git('remote', 'add', 'origin', 'https://github.com/octocat/hello-world.git')
  for (const tag of tags) {
    git('commit', '-q', '--allow-empty', '-m', tag)
    git('tag', tag)
  }
  writeFileSync(
    join(repo, 'CHANGELOG.md'),
    '## [1.0.0] - 2024-01-15\n\n- Final\n\n## [1.0.0-rc.2] - 2024-01-10\n\n- Second\n\n## [1.0.0-rc.1] - 2024-01-05\n\n- First\n',
  )
  return repo
}

test('notes of a stable release links the full diff from the previous stable tag', () => {
  const repo = repoWithTags('stable', ['v0.9.0', 'v1.0.0-rc.1', 'v1.0.0-rc.2', 'v1.0.0'])
  const { status, stdout } = cliIn(repo, 'notes', '1.0.0', '--file', 'CHANGELOG.md')
  assert.equal(status, 0)
  assert.ok(stdout.includes('(https://github.com/octocat/hello-world/compare/v0.9.0...v1.0.0)'), stdout)
})

test('notes of a stable release uses the nearest stable tag of the history, not the highest one', () => {
  const repo = repoWithTags('nearest', ['v2024.1', 'v0.9.0', 'verified', 'v1.0.0-rc.1', 'v1.0.0'])
  const { status, stdout } = cliIn(repo, 'notes', '1.0.0', '--file', 'CHANGELOG.md')
  assert.equal(status, 0)
  assert.ok(stdout.includes('(https://github.com/octocat/hello-world/compare/v0.9.0...v1.0.0)'), stdout)
})

test('notes of a pre-release links the full diff from the tag before it', () => {
  const repo = repoWithTags('prerelease', ['v0.9.0', 'v1.0.0-rc.1', 'v1.0.0-rc.2'])
  const { status, stdout } = cliIn(repo, 'notes', '1.0.0-rc.2', '--file', 'CHANGELOG.md')
  assert.equal(status, 0)
  assert.ok(stdout.includes('(https://github.com/octocat/hello-world/compare/v1.0.0-rc.1...v1.0.0-rc.2)'), stdout)
})

test('notes of a stable release without a previous stable tag links the full diff from the tag before it', () => {
  const repo = repoWithTags('first-stable', ['v1.0.0-rc.1', 'v1.0.0'])
  const { status, stdout } = cliIn(repo, 'notes', '1.0.0', '--file', 'CHANGELOG.md')
  assert.equal(status, 0)
  assert.ok(stdout.includes('(https://github.com/octocat/hello-world/compare/v1.0.0-rc.1...v1.0.0)'), stdout)
})

test('"--previous-tag" overrides the previous stable tag', () => {
  const repo = repoWithTags('override', ['v0.9.0', 'v1.0.0-rc.1', 'v1.0.0'])
  const { status, stdout } = cliIn(repo, 'notes', '1.0.0', '--file', 'CHANGELOG.md', '--previous-tag', 'v1.0.0-rc.1')
  assert.equal(status, 0)
  assert.ok(stdout.includes('(https://github.com/octocat/hello-world/compare/v1.0.0-rc.1...v1.0.0)'), stdout)
})

test('release and notes accept custom heading templates', () => {
  writeFileSync(join(cwd, 'CUSTOM.md'), '# Changelog\n\n## TBD\n\n### Added\n\n- Something\n')
  const templates = ['--unreleased-heading', 'TBD', '--release-heading', 'Release {version} ({date})']
  const release = cli('release', '2.0.0', '--file', 'CUSTOM.md', '--date', '2024-02-01', ...templates)
  assert.equal(release.status, 0)
  assert.equal(
    readFileSync(join(cwd, 'CUSTOM.md'), 'utf8'),
    '# Changelog\n\n## TBD\n\n## Release 2.0.0 (2024-02-01)\n\n### Added\n\n- Something\n',
  )
  const notes = cli('notes', '2.0.0', '--file', 'CUSTOM.md', ...templates)
  assert.equal(notes.status, 0)
  assert.match(notes.stdout, /Released on: 2024-02-01\n/)
})

test('reports an invalid release heading template as a one-line error with exit code 1', () => {
  writeFileSync(join(cwd, 'INVALID.md'), '## Unreleased\n')
  const { status, stderr } = cli('release', '1.0.0', '--file', 'INVALID.md', '--release-heading', 'v{version}')
  assert.equal(status, 1)
  assert.equal(stderr, 'bestikk-changelog: Release heading template "v{version}" must contain a "{date}" placeholder\n')
})

test('--help prints the usage and exits successfully', () => {
  const { status, stdout } = cli('--help')
  assert.equal(status, 0)
  assert.match(stdout, /^Usage:/)
})

for (const [description, args, message] of [
  ['a trailing option without value', ['notes', '1.0.0', '--file'], /Option '--file <value>' argument missing/],
  [
    'an option followed by another option',
    ['notes', '1.0.0', '--file', '--format', 'md'],
    /'--file' argument is ambiguous/,
  ],
  ['an unknown option', ['notes', '1.0.0', '--bogus'], /Unknown option '--bogus'/],
  ['an unknown command', ['publish', '1.0.0'], /Unknown command: publish/],
  ['a missing command', [], /Missing command/],
  ['a missing version', ['release'], /Missing <version> for the "release" command/],
  ['an extra argument', ['release', '1.0.0', '2.0.0'], /Unexpected argument: 2\.0\.0/],
  [
    '--style with --release-heading',
    ['notes', '1.0.0', '--style', 'title-paren', '--release-heading', '{version} {date}'],
    /--style and --release-heading cannot be used together/,
  ],
  [
    '--unreleased-heading without --release-heading',
    ['release', '1.0.0', '--unreleased-heading', 'TBD'],
    /--unreleased-heading requires --release-heading/,
  ],
]) {
  test(`rejects ${description} with exit code 9 and the usage`, () => {
    const { status, stdout, stderr } = cli(...args)
    assert.equal(status, 9)
    assert.equal(stdout, '')
    assert.match(stderr, message)
    assert.match(stderr, /Usage:/)
    assert.doesNotMatch(stderr, /\n\s+at /)
  })
}

test('reports a missing changelog file as a one-line error with exit code 1', () => {
  const { status, stderr } = cli('notes', '1.0.0', '--file', 'MISSING.adoc')
  assert.equal(status, 1)
  assert.equal(stderr, `bestikk-changelog: Changelog file not found: ${join(cwd, 'MISSING.adoc')}\n`)
})

test('reports a library error (e.g. section not found) as a one-line error with exit code 1', () => {
  writeFileSync(join(cwd, 'NO-UNRELEASED.md'), '# Changelog\n\n## [1.0.0] - 2024-01-15\n')
  const { status, stderr } = cli('release', '2.0.0', '--file', 'NO-UNRELEASED.md')
  assert.equal(status, 1)
  assert.equal(stderr, 'bestikk-changelog: "## [Unreleased]" section not found in changelog\n')
})
