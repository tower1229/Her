import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { harness, NOW } from '../testing/timeline';
import { timelineResolve } from '../tools/timeline_resolve';
import { buildPersonaContractFromProfile } from '../persona/build_persona_contract_from_profile';
import { parsePersonaProfileMarkdown } from '../persona/read_persona_profile';

function sample(file: string, format: string) {
  const doc = readFileSync(resolve(__dirname, '../..', file), 'utf8').replaceAll('\r\n', '\n');
  const start = doc.split('```' + format + '\n')[1];
  if (!start) throw new Error('Missing example in ' + file);
  return start.split('\n```')[0]!;
}

it('runs every event in the published example against the actual commit and recall paths', async () => {
  const { store, write } = harness();
  const events = JSON.parse(sample('docs/timeline-consumption-protocol.md', 'json'));
  expect(events.length).toBeGreaterThan(1);
  for (const args of events) {
    const result = await write(args, String(args.baseRevision), NOW + args.baseRevision);
    if (!result.ok) throw new Error(result.code);
    expect(await timelineResolve({ kind: 'current', eventId: result.eventId }, store, NOW + args.baseRevision))
      .toMatchObject({ consumption: { scene: { activity: args.action } } });
  }
});

it('reads the standalone hand-written profile example', () => {
  const profile = parsePersonaProfileMarkdown(sample('docs/PERSONA_PROFILE.md', 'markdown'));
  expect(buildPersonaContractFromProfile(profile).identity.occupation_style).toBe('Independent editor');
});
