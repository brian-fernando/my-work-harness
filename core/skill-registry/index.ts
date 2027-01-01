import { join } from 'node:path';
import { z } from 'zod';
import { SkillDefinition } from '../contracts/index.ts';
import { checksum, type DiscoveryProblem, listFolders, readDefinitionFile } from '../shared/definition-files.ts';
import { HarnessError, messageOf } from '../shared/errors.ts';

export interface Skill extends SkillDefinition {
  category: string;
  instructions: string;
  checksum: string;
}

/** Loads skills/<category>/<skill-id>/ with skill.json and SKILL.md. */
export class SkillRegistry {
  readonly #root: string;
  #skills = new Map<string, Skill>();
  #problems: DiscoveryProblem[] = [];

  constructor(root: string) {
    this.#root = root;
  }

  refresh(): void {
    const skills = new Map<string, Skill>();
    const problems: DiscoveryProblem[] = [];
    for (const category of listFolders(this.#root)) {
      let folders: string[] = [];
      try {
        folders = listFolders(join(this.#root, category));
      } catch (error) {
        problems.push({ path: join(this.#root, category), reason: messageOf(error) });
      }
      for (const folder of folders) {
        const path = join(this.#root, category, folder);
        try {
          const json = readDefinitionFile(join(path, 'skill.json'));
          const instructions = readDefinitionFile(join(path, 'SKILL.md'));
          const parsed = SkillDefinition.safeParse(JSON.parse(json));
          if (!parsed.success) throw new Error(z.prettifyError(parsed.error));
          const definition = parsed.data;
          if (definition.id !== folder) throw new Error(`id "${definition.id}" must match its folder name`);
          const existing = skills.get(definition.id);
          if (existing) throw new Error(`id is already used in category "${existing.category}"`);
          skills.set(definition.id, { ...definition, category, instructions, checksum: checksum([json, instructions]) });
        } catch (error) {
          problems.push({ path, reason: messageOf(error) });
        }
      }
    }
    this.#skills = skills;
    this.#problems = problems;
  }

  list(): Skill[] {
    return [...this.#skills.values()];
  }

  find(id: string): Skill | undefined {
    return this.#skills.get(id);
  }

  get(id: string): Skill {
    const skill = this.#skills.get(id);
    if (!skill) throw new HarnessError('NOT_FOUND', `skill "${id}" does not exist`);
    return skill;
  }

  problems(): readonly DiscoveryProblem[] {
    return this.#problems;
  }
}
