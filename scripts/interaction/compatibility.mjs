import assert from 'node:assert/strict';

// Probe each older partner only up to its old boundary. Never supply a permit.
export async function olderPartners({ versions, turn, sendChat, key, main, catalog }) {
  const limits = {};
  if (versions['stella-timeline-plugin']?.startsWith('4.')) {
    limits.timeline = 'not_visible';
    if (catalog.includes('timeline_transition')) {
      await turn('I pressed a leaf.', {
        name: 'timeline_transition', args: { baseRevision: 0, action: '压平一片落叶' },
      });
      const output = main().at(-1).responses.at(-1);
      assert.match(output, /life_permission_required/);
      limits.timeline = 'life_permission_required';
    }
  }
  if (versions['stella-selfie']?.startsWith('4.')) {
    limits.camera = 'not_visible';
    if (catalog.includes('stella_selfie')) {
      const result = await turn('Make a studio portrait.', {
        name: 'stella_selfie', args: { intent: 'creative', prompt: 'A portrait in morning light.' },
      });
      assert.match(result, /\/selfie confirm/);
      limits.camera = 'requires_confirmation';
    }
  }
  if (versions['persona-plugin']?.startsWith('3.')) {
    const result = await sendChat(key, '/persona init');
    assert.match(JSON.stringify(result), /\/persona continue/);
    limits.persona = 'requires_continue';
  }
  return limits;
}

export const writes = ['stella_selfie', 'timeline_transition', 'persona_apply_change', 'persona_commit_initialization',
  'persona_rebuild_managed_profile', 'persona_interview_advance'];

export async function restricted({ turn, main, timeline, character, catalog }) {
  for (const name of writes) assert.ok(!catalog.includes(name), 'Denied tool visible: ' + name);
  if (timeline) {
    assert.ok(!main()[0].lastUser.includes('Private fictional life context'));
    await turn('How are you?', { name: 'timeline_resolve', args: {} });
    assert.match(main().at(-1).responses.at(-1), /"baseRevision":0/);
  }
  if (character) {
    await turn('Do you have a profile?', { name: 'persona_lifecycle_status', args: {} });
    assert.match(main().at(-1).responses.at(-1), /"revision":0/);
  }
}
