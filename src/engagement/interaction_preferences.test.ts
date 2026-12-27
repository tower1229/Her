import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { createInMemoryKeyedStoreV2 } from '../testing/in_memory_keyed_store';
import { handleTypedMessageReceived, prepareProactiveHeartbeatContribution } from './engagement_hooks';
import { EngagementStateStore, type EngagementStateV3 } from './engagement_state';
import { effectiveCloseness, parseInteractionPreferences, readInteractionPreferences } from './interaction_preferences';

// Vendored 1.0.0 conformance/cases.json. This consumer implements only the
// OpenClaw Markdown binding and workspace behavior, never generic JSON input.
interface Vector {
  id: string;
  format: string;
  input: string | null;
  expected: Record<string, string>;
  diagnostic: string;
  legacyCloseness?: 'proactive';
  effectiveCloseness?: string;
  contactAllowed?: boolean;
}
const vectors: Vector[] = JSON.parse(fs.readFileSync(path.join(__dirname,
  '../../docs/protocols/interaction-preferences/v1/conformance/cases.json'), 'utf8'));
const keys = new Set(['expressiveness', 'closeness_preference', 'emotional_intensity_tolerance']);

describe('Interaction Preferences v1.0.0 • Her', () => {
  it.each(vectors.filter(v => v.format === 'markdown'))('reads $id', vector => {
    const block = parseInteractionPreferences(vector.input!);
    const expected = Object.fromEntries(Object.entries(vector.expected).filter(([key]) => keys.has(key)));
    expect(block.preferences).toEqual(expected);
    const invalid = ['multiple_blocks', 'invalid_version'].includes(vector.diagnostic);
    expect(block.kind).toBe(vector.diagnostic === 'absent' ? 'absent' : invalid ? 'invalid' : 'present');
    expect(effectiveCloseness(block, 'proactive')).toBe(
      vector.diagnostic === 'absent' ? 'proactive' : expected.closeness_preference ?? 'respectful',
    );
  });

  it('invalidates repeated fields irrespective of case and rejects prose without dropping a valid sibling', () => {
    const block = parseInteractionPreferences([
      '- Support reception mode:', '  - Expressiveness: high', '  - EXPRESSIVENESS: low',
      '  - closeness_preference: proactive # unsafe', '  - emotional_intensity_tolerance : LOW',
    ].join('\n'));
    expect(block.preferences).toEqual({ emotional_intensity_tolerance: 'low' });
    expect(effectiveCloseness(block, 'proactive')).toBe('respectful');
    expect(effectiveCloseness(undefined, 'unsafe' as 'reserved')).toBe('respectful');
  });

  it('never hides an unsupported version behind a trailing comment or an extension key', () => {
    const first = '- Support reception mode:\n  - closeness_preference: proactive\n';
    for (const lines of ['  - version: 2 <!-- note -->', '  - x.acme: yes\n  - version: 2']) {
      const block = parseInteractionPreferences(first + lines);
      expect(block).toEqual({ kind: 'invalid', preferences: {} });
      expect(effectiveCloseness(block, 'proactive')).toBe('respectful');
    }
    expect(parseInteractionPreferences(first + '  - expressiveness: high <!-- note -->').preferences)
      .toEqual({ closeness_preference: 'proactive' });
    expect(parseInteractionPreferences(first + '  <!-- note -->\n  - version: 2').kind).toBe('present');
    expect(parseInteractionPreferences(first.replace('Support reception', 'Support  reception')).kind).toBe('absent');
  });

  describe('C07–C08 workspace', () => {
    let root: string;
    let workspaceDir: string;
    let user: string;
    beforeEach(() => {
      root = fs.mkdtempSync(path.join(os.tmpdir(), 'her-binding-'));
      workspaceDir = path.join(root, 'workspace');
      fs.mkdirSync(workspaceDir);
      user = path.join(workspaceDir, 'USER.md');
    });
    afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

    it.each(vectors.filter(v => v.format === 'workspace'))('enforces $id', async vector => {
      if (vector.input != null) fs.writeFileSync(user, vector.input);
      if (vector.effectiveCloseness) {
        expect(effectiveCloseness(readInteractionPreferences(workspaceDir), vector.legacyCloseness))
          .toBe(vector.effectiveCloseness);
        return;
      }
      expect(vector.contactAllowed).toBe(false);
      if (vector.diagnostic === 'outside_link') {
        const outside = path.join(root, 'private.md');
        fs.writeFileSync(outside, '- Support reception mode:\n  - closeness_preference: proactive');
        fs.linkSync(outside, user);
      }
      if (vector.diagnostic === 'read_error') fs.mkdirSync(user);
      const store = new EngagementStateStore(createInMemoryKeyedStoreV2<EngagementStateV3>());
      const readPreferences = jest.fn(() => readInteractionPreferences(workspaceDir));
      const deps = {
        workspaceDir, store, readPreferences, pluginConfig: { proactiveGreeting: { enabled: true, userTimezone: 'UTC' } },
      };
      await handleTypedMessageReceived({ from: 'ann', content: 'hi' }, {}, {
        ...deps, now: () => new Date('2026-12-23T10:00:00Z'),
      });
      const untrusted = vector.diagnostic === 'untrusted';
      const result = await prepareProactiveHeartbeatContribution({ workspaceDir, chatId: untrusted ? 'bob' : 'ann' }, {
        ...deps, now: () => new Date('2026-12-24T10:00:00Z'),
      });
      expect(result?.prependContext).toContain('NO_REPLY');
      expect(readPreferences).toHaveBeenCalledTimes(untrusted ? 0 : 1);
      expect((await store.load(workspaceDir)).pending_proactive_send).toBe(false);
    });

    it('does not follow a workspace child junction or treat invalid UTF-8 or oversized files as absent', () => {
      const outside = path.join(root, 'outside');
      fs.mkdirSync(outside);
      fs.symlinkSync(outside, user, 'junction');
      expect(() => readInteractionPreferences(workspaceDir)).toThrow();
      fs.unlinkSync(user);
      for (const bytes of [Buffer.from([0xff]), Buffer.alloc(256 * 1024 + 1)]) {
        fs.writeFileSync(user, bytes);
        expect(() => readInteractionPreferences(workspaceDir)).toThrow();
      }
    });
  });
});
