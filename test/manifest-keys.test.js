// Pins the manifest names and keys the product ships under, and the links between the manifest,
// the source and SKILL.md that must not drift apart.
import { readFileSync } from 'fs';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { LABEL_SIGNED_OFF } from '../src/lib/service.js';

const manifest = parse(readFileSync('manifest.yml', 'utf8'));
const modules = manifest.modules;

describe('module keys and names', () => {
  it('uses the Old Hand keys', () => {
    expect(modules['jira:issuePanel'].map((m) => m.key)).toEqual(['oldhand-panel']);
    expect(modules['jira:adminPage'].map((m) => m.key)).toEqual(['oldhand-admin']);
    expect(modules['jira:projectPage'].map((m) => m.key)).toEqual(['oldhand-fleet']);
    expect(modules.trigger.map((m) => m.key)).toEqual(['oldhand-issue-created']);
  });

  it('names the MCP server and the Rovo agent', () => {
    expect(modules['rovo:mcp']).toHaveLength(1);
    expect(modules['rovo:mcp'][0].key).toBe('oldhand-mcp');
    expect(modules['rovo:mcp'][0].name).toBe('Old Hand MCP');
    expect(modules['rovo:agent']).toHaveLength(1);
    expect(modules['rovo:agent'][0].key).toBe('oldhand-triage-agent');
    expect(modules['rovo:agent'][0].name).toBe('Old Hand');
  });
});

describe('installation', () => {
  it('Jira and Confluence share one installation: Jira required, Confluence optional', () => {
    expect(manifest.app.compatibility).toEqual({ jira: { required: true }, confluence: { required: false } });
  });
});

describe('links that must not drift', () => {
  it('the sign-off action description names the label the code writes', () => {
    const action = modules.action.find((a) => a.key === 'log-diagnostic-signoff');
    expect(action.description).toContain(LABEL_SIGNED_OFF);
  });

  it('SKILL.md frontmatter name is oldhand-triage', () => {
    const front = readFileSync('SKILL.md', 'utf8').split('---')[1];
    expect(parse(front).name).toBe('oldhand-triage');
  });

  it('every icon points at a resource that exists', () => {
    const resourceKeys = manifest.resources.map((r) => r.key);
    const withIcon = Object.values(modules).flat().filter((m) => m && m.icon);
    expect(withIcon.length).toBeGreaterThan(0);
    for (const m of withIcon) {
      const key = String(m.icon).replace(/^resource:/, '').split(';')[0];
      expect(resourceKeys).toContain(key);
    }
  });
});
