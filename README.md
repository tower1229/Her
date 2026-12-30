# Her · A timeline for OpenClaw

**English** · [简体中文](README_ZH.md) · [Documentation](docs/README.md) · [Install and upgrade](docs/install.md) · [Interaction Preferences v1](docs/protocols/interaction-preferences/v1/README.md)

<img src="assets/icon.png" alt="Her" width="80" height="80" align="right">

> “You went for a walk earlier. Are you back yet?”

To answer, an agent needs to know when the walk started, how long it was meant to last and whether anything changed. Her keeps a timeline across conversations. The agent can pick up a scene where it left off and keep those details in the background when you ask for help with code.

With Zhuang-Yan and Stella-Selfie, Her checks [city identity and timezone](assets/cities.md) and supplies an event's outfit, light and macro phase. A first message such as “Send me a selfie” can establish a scene. After checking the avatar, Stella asks Her to reuse an active event or fill a gap from the persona, local time and recent history. Follow-up answers share that event. Historical shots remain read-only. Missing travel locations stay unknown. See the [integration contract](docs/tri-component-contract-v2.md).

[Enable the native camera](docs/install.md#启用原生自拍) for a private photo in the current chat. Go shopping, wait for arrival, try on a coat and take a mirror selfie. After leaving the shop, a front-camera shot follows the new scene. Recalling the fitting leaves the current location unchanged.

## Try a conversation

| Say this | What to look for |
| --- | --- |
| `/timeline` | Inspect the current scene, longer event and recent count without a model call. An empty timeline is fine on a fresh install. |
| “Let's take a half-hour walk.” | The agent can record the change with `timeline_transition`. Check the [activity and time](docs/timeline-consumption-protocol.md#用一次散步验证读写) again. |
| “What were you doing a moment ago?” | The agent can answer from recent context. Older history or a phase of a long event may need `timeline_resolve`. |
| “Translate this paragraph into English.” | The agent can get straight to work without describing the room or its outfit. |

Scenes belong to the agent's narrative. A generated scene cannot establish what the user did. See the [consumption guide](docs/timeline-consumption-protocol.md) for the difference between a lookup and a generated detail.

## Install this checkout

Her runs independently. Use OpenClaw `>=2026.12.21`. Host `2026.12.21` requires Node.js `>=24.16.0 <25 || >=26.1.0`. Back up the configuration, state and workspace. Review the source and requested capabilities, run these commands from the repository root and replace the sample workspace with the target agent's path.

```sh
npm ci --ignore-scripts
npm run verify
npm pack --offline --ignore-scripts
openclaw plugins install ./stella-timeline-plugin-3.0.0.tgz --accept-capabilities
openclaw plugins enable stella-timeline-plugin
node bin/openclaw-timeline-setup.mjs --workspace "$HOME/.openclaw/workspace"
node bin/openclaw-timeline-doctor.mjs --workspace "$HOME/.openclaw/workspace"
openclaw plugins list
```

Restart the Gateway if prompted. Check that `stella-timeline-plugin` is enabled and send `/timeline`. Greetings are off on fresh installs. See [installation and upgrades](docs/install.md) for ClawHub, existing installations and alternate configuration paths.

## Optional greetings

After consent and verification of the host automation and private recipient, Her can contribute a greeting instruction. OpenClaw handles delivery. See [setup, pause and recovery](docs/proactive-greeting.md).

You, a third-party settings app or [Zhuang-Yan](https://github.com/tower1229/Zhuang-Yan) can provide this section in the target workspace's `USER.md`. Edit the existing field if the section is already present.

```markdown
- Support reception mode:
  - closeness_preference: reserved
```

`reserved` increases the waiting time and leaves space for the recipient. Expressiveness and emotional intensity affect wording only. The next eligible check reads the change. Preferences never enable contact.

## With Zhuang-Yan

- **Initialization** supplies a stable [persona profile](docs/PERSONA_PROFILE.md). A successful initialization or rebuild can seed the first scene. Interview turns skip current-scene generation and background extraction. Slash-command interviews require the run marker from the updated persona plugin.
- **Conversation** uses up to five preferences in the owner's private chat through Zhuang-Yan. Her contributes timeline context and uses just three preferences for authorized greetings.
- **Long-term changes** such as a confirmed move can travel in one of six restricted patches. Zhuang-Yan validates changes to the managed profile. Editing SOUL or MEMORY does not synchronize PROFILE.

A third-party app can start with [one field and the offline examples](docs/protocols/interaction-preferences/v1/README.md). Profile changes and visual scenes have [separate interfaces](docs/tri-component-contract-v2.md).
