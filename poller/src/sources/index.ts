import { Octokit } from '@octokit/rest'
import { ClaudeBuiltinSkillsSource } from './claude-builtin-skills.js'
import { ClaudePluginsSource } from './claude-plugins.js'
import { GrokBuildBuiltinCommandsSource } from './grokbuild-builtin-commands.js'
import { GrokBuildMarketplaceSource } from './grokbuild-marketplace.js'
import type { Source } from './types.js'

export function registerSources(octokit: Octokit): Source[] {
  return [
    new ClaudePluginsSource(octokit),
    new ClaudeBuiltinSkillsSource(),
    new GrokBuildMarketplaceSource(),
    new GrokBuildBuiltinCommandsSource(),
  ]
}

export * from './types.js'
