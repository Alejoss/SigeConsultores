import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const root = resolve(import.meta.dirname, '../..');
const dockerfile = readFileSync(resolve(root, 'Dockerfile'), 'utf8');
const runner = dockerfile.split(' AS runner')[1];
const deploy = readFileSync(resolve(root, 'scripts/deploy-prod.sh'), 'utf8');

describe('Production bootstrap packaging and readiness', () => {
  it('copies every relative ESM dependency of the annual bootstrap into the final image', () => {
    const copied = new Set([...runner.matchAll(/^COPY --from=builder \/app\/(\S+) /gm)].map(match => match[1]));
    const visited = new Set<string>();
    const inspect = (relative: string) => {
      if (visited.has(relative)) return;
      visited.add(relative);
      expect(copied.has(relative), `Missing runtime file ${relative}`).toBe(true);
      const source = readFileSync(resolve(root, relative), 'utf8');
      for (const match of source.matchAll(/from\s+['"](\.[^'"]+)['"]/g)) {
        const dependency = resolve(root, relative, '..', match[1]).slice(root.length + 1);
        inspect(dependency);
      }
    };
    inspect('scripts/annual-additive-schema.mjs');
    inspect('scripts/operational-reports-additive-schema.mjs');
    inspect('scripts/course-interactive-additive-schema.mjs');
    expect(visited.has('scripts/finding-tasks-additive-schema.mjs')).toBe(true);
  });

  it('resolves bootstrap imports in the final image at build time without invoking the CLI or SQL', () => {
    const check = runner.split('\n').find(line => line.startsWith('RUN node --input-type=module -e '));
    expect(check).toBeDefined();
    for (const name of ['annual-additive-schema', 'course-reading-additive-schema', 'operational-reports-additive-schema', 'course-interactive-additive-schema']) expect(check).toContain(`await import('./scripts/${name}.mjs')`);
    const source = readFileSync(resolve(root, 'scripts/annual-additive-schema.mjs'), 'utf8');
    expect(source).toContain('process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href');
  });

  it('preserves backup-before-restart and requires HTTP health before reporting success', () => {
    const backup = deploy.indexOf('echo "Pre-deployment backup verified."');
    const restart = deploy.indexOf('"${COMPOSE[@]}" up -d app');
    const health = deploy.indexOf('echo "Application HTTP health verified."');
    const finished = deploy.indexOf('echo "Deployment finished');
    expect(backup).toBeGreaterThan(-1);
    expect(restart).toBeGreaterThan(backup);
    expect(health).toBeGreaterThan(restart);
    expect(finished).toBeGreaterThan(health);
    expect(deploy.slice(restart, health)).toContain('if [ "$APP_READY" -ne 1 ]; then');
    expect(deploy.slice(restart, health)).toContain('exit 1');
    expect(deploy.slice(restart, health)).toContain('/api/auth/session/me');
    expect(deploy).not.toMatch(/docker\s+(?:compose\s+down|volume\s+(?:rm|prune))/);
  });
});
