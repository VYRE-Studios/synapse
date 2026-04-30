# Synapse

Synapse is a separate voice-first sidecar prototype built with Rust, Tauri, and SvelteKit.

The model is treated as a reasoning component. The harness owns turn-taking, memory, provenance, permissions, and verification.

## Current Prototype

- Tauri desktop shell
- SvelteKit voice control surface
- Rust append-only JSONL event ledger
- Rust broker for OpenAI Realtime ephemeral sessions
- WebRTC microphone/audio loop
- Semantic VAD configured for slower, more human turn-taking
- Local deterministic turn manager
- Completed transcript records written to the ledger

## Requirements

- Node.js
- Rust and Cargo
- An OpenAI API key with Realtime access

## Run

```powershell
cd C:\local-projects\synapse
npm install
$env:OPENAI_API_KEY="sk-your-key"
npm run tauri dev
```

Optional:

```powershell
$env:SYNAPSE_REALTIME_MODEL="gpt-4o-realtime-preview"
$env:SYNAPSE_REALTIME_VOICE="verse"
```

## First Build Target

The first meaningful build target is not "chat with memory." It is a responsive voice sidecar that:

1. Waits for semantic turn completion rather than raw silence.
2. Lets the user interrupt naturally.
3. Logs every session boundary and external call to an append-only ledger.
4. Logs completed transcript records as provenance for future memory.
5. Keeps API keys out of the frontend.
6. Makes future memory and behavioral adaptation reconstructable from events.

## Data

The ledger is stored in the app local data directory as `events.jsonl`. The current path is visible in the runtime status command and can be exposed in the UI later.
