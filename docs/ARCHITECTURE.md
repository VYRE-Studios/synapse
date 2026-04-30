# Synapse Architecture

## Boundary

Synapse is independent from Aura. It does not import Aura runtime concepts, memory files, UI routes, or identity assumptions.

The current prototype has one job: make voice dialogue feel responsive while establishing the durable harness boundary.

```text
Human voice
  -> Tauri/Svelte voice surface
  -> Local turn manager
  -> Synapse voice runtime
  -> Rust permission and provenance core
  -> OpenAI Realtime model
```

## Runtime Contracts

### User

The user is the only authority for actions with side effects.

### Synapse Runtime

The runtime owns:

- Event ledger
- Permission decisions
- Ephemeral session creation
- Future memory promotion
- Future behavioral adaptation
- Future verification state

### Model

The model owns:

- Speech understanding
- Reasoning
- Speech generation

Model output is not memory by itself. It becomes memory only after a Synapse-controlled promotion path.

## Voice Turn-Taking

The prototype uses OpenAI Realtime semantic VAD with low eagerness:

```json
{
  "type": "semantic_vad",
  "eagerness": "low",
  "create_response": true,
  "interrupt_response": true
}
```

Synapse also keeps a local deterministic turn snapshot:

```text
idle
listening
human_speaking
human_paused
human_turn_complete
synapse_thinking
synapse_speaking
interrupted
```

This is the first version of the Synapse principle:

> Do not answer when sound stops. Answer when the human turn is meaningfully complete.

The current local pause profile is:

```text
short pause under 500ms -> never respond
500ms-1500ms -> wait unless semantic completion is high
1500ms-3000ms -> respond only if sentence seems complete
3000ms+ -> respond or softly prompt
```

## Ledger

The ledger is append-only JSONL. Current events include:

- `voice.session.requested`
- `voice.turn.transition`
- `voice.transcript.recorded`
- `permission.external_call`
- `voice.session.connected`
- `voice.session.error`
- `voice.session.stopped`

Every future memory, behavioral adjustment, permission decision, and verification result should also be ledger-backed.

## Next Components

1. Memory candidate extractor
2. Typed memory store
3. Soul adjustment records
4. Conflict resolution and supersession
5. Prompt compiler
6. Tool permission gate
7. Verification layer
