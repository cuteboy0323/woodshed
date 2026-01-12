import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { input } from "@inquirer/prompts";
import {
  NAME_PATTERN,
  SKILL_BASELINE,
  SKILL_EXPERIMENT,
  SKILL_SILLY,
  FIXTURE_PROMPT,
  FIXTURE_EVAL,
  ASSET_CHARS,
} from "./example.js";

function validateName(value: string): boolean | string {
  if (!value) return "Name is required";
  if (!NAME_PATTERN.test(value)) {
    return "Use lowercase letters, numbers, and hyphens only (max 64 chars)";
  }
  return true;
}

export async function initProject(targetDir: string): Promise<void> {
  const fixtureName = await input({
    message: "Fixture name:",
    default: "my-fixture",
    validate: validateName,
  });

  const skillName = await input({
    message: "Skill name:",
    default: "my-skill",
    validate: validateName,
  });

  // Create directory structure
  const dirs = [
    join(targetDir, "fixtures", fixtureName),
    join(targetDir, "skills", skillName, "baseline"),
    join(targetDir, "skills", skillName, "experiment"),
    join(targetDir, "skills", skillName, "silly"),
    join(targetDir, "assets"),
    join(targetDir, "results"),
  ];

  for (const dir of dirs) {
    await mkdir(dir, { recursive: true });
  }

  // Create shared asset
  await writeFile(join(targetDir, "assets", "chars.txt"), ASSET_CHARS);

  // Create fixture
  await writeFile(
    join(targetDir, "fixtures", fixtureName, "prompt.md"),
    FIXTURE_PROMPT([skillName], ["chars.txt"]),
  );
  await writeFile(
    join(targetDir, "fixtures", fixtureName, "eval.md"),
    FIXTURE_EVAL,
  );

  // Create skill variants
  await writeFile(
    join(targetDir, "skills", skillName, "baseline", "SKILL.md"),
    SKILL_BASELINE(skillName),
  );
  await writeFile(
    join(targetDir, "skills", skillName, "experiment", "SKILL.md"),
    SKILL_EXPERIMENT(skillName),
  );
  await writeFile(
    join(targetDir, "skills", skillName, "silly", "SKILL.md"),
    SKILL_SILLY(skillName),
  );

  // Create README
  const readmeContent = `# ${targetDir}

A/B test for the \`${skillName}\` skill.

## Run

\`\`\`
npx woodshed
\`\`\`

## Structure

- \`fixtures/${fixtureName}/\` - test prompt and evaluation criteria
- \`skills/${skillName}/\` - skill variants to compare
- \`assets/\` - shared files available to all runs
- \`results/\` - output from test runs
`;
  await writeFile(join(targetDir, "README.md"), readmeContent);

  // Print instructions
  const cyan = (s: string) => `\x1B[36m${s}\x1B[0m`;

  console.log("");
  console.log(`Created ${targetDir}/`);
  console.log(`  fixtures/${fixtureName}/`);
  console.log(`    prompt.md`);
  console.log(`    eval.md`);
  console.log(`  skills/${skillName}/`);
  console.log(`    baseline/`);
  console.log(`    experiment/`);
  console.log(`    silly/`);
  console.log(`  assets/`);
  console.log(`    chars.txt`);
  console.log("");
  console.log("Next steps:");
  console.log(`  ${cyan(`cd ${targetDir}`)}`);
  console.log(`  ${cyan("npx woodshed")}`);
  console.log("");
}
