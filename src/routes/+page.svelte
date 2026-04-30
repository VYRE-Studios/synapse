<script lang="ts">
  import { onMount } from 'svelte';
  import { invoke } from '@tauri-apps/api/core';
  import { SynapseRealtimeVoice, type VoiceState } from '$lib/voice/realtime';
  import type { TurnSnapshot } from '$lib/voice/turn-manager';
  import './styles.css';

  type RuntimeStatus = {
    ledger_path: string;
    event_count: number;
    has_openai_key: boolean;
    realtime_model: string;
    realtime_voice: string;
  };

  type Line = {
    speaker: 'human' | 'synapse' | 'system';
    text: string;
  };

  let status: RuntimeStatus | null = null;
  let voice: SynapseRealtimeVoice;
  let voiceState: VoiceState = 'idle';
  let turn: TurnSnapshot = {
    phase: 'idle',
    humanTurnStartedAt: null,
    humanLastSpeechAt: null,
    synapseStartedAt: null,
    lastPauseMs: null,
    interruptionCount: 0,
    turnCount: 0,
    shouldWait: true,
    reason: 'session idle'
  };
  let error = '';
  let lines: Line[] = [
    {
      speaker: 'system',
      text: 'Synapse is ready for voice. Press Start and speak naturally.'
    }
  ];

  const instructions = [
    'You are Synapse, a voice-first human sidecar.',
    'Do not claim to be alive, conscious, sentient, or AGI.',
    'Speak like a present companion: warm, direct, and concise.',
    'Use natural vocal expression when appropriate: gentle laugh for jokes, softer tone for serious moments, brief pauses before sensitive answers.',
    'Do not answer every breath or hesitation. Wait until the human turn is semantically complete.',
    'If the human interrupts you, stop and listen.',
    'When uncertain, ask one short clarifying question.',
    'Treat memory and behavioral adaptation as external system records, not hidden beliefs.'
  ].join('\n');

  onMount(async () => {
    voice = new SynapseRealtimeVoice({
      onState: (state) => {
        voiceState = state;
      },
      onTranscript: (speaker, text) => {
        lines = [...lines, { speaker, text }].slice(-8);
      },
      onTurn: (snapshot) => {
        turn = snapshot;
      },
      onLedgerEvent: () => {
        if (status) {
          status = { ...status, event_count: status.event_count + 1 };
        }
      },
      onError: (message) => {
        error = message;
      }
    });

    await refreshStatus();
  });

  async function refreshStatus() {
    status = await invoke<RuntimeStatus>('runtime_status');
  }

  async function toggleVoice() {
    error = '';
    if (voiceState === 'idle' || voiceState === 'error') {
      await voice.start(instructions);
    } else {
      await voice.stop();
    }
    await refreshStatus();
  }
</script>

<svelte:head>
  <title>Synapse</title>
</svelte:head>

<main class="shell">
  <section class="left">
    <div class="brand">
      <span class="mark"></span>
      <div>
        <h1>Synapse</h1>
        <p>Voice-first sidecar runtime</p>
      </div>
    </div>

    <button class:active={voiceState !== 'idle' && voiceState !== 'error'} on:click={toggleVoice}>
      {voiceState === 'idle' || voiceState === 'error' ? 'Start voice' : 'Stop voice'}
    </button>

    <div class="status-grid">
      <div>
        <span>State</span>
        <strong>{voiceState.replaceAll('_', ' ')}</strong>
      </div>
      <div>
        <span>Turn</span>
        <strong>{turn.phase.replaceAll('_', ' ')}</strong>
      </div>
      <div>
        <span>Wait</span>
        <strong>{turn.shouldWait ? 'yes' : 'no'}</strong>
      </div>
      <div>
        <span>Model</span>
        <strong>{status?.realtime_model ?? 'checking'}</strong>
      </div>
      <div>
        <span>Voice</span>
        <strong>{status?.realtime_voice ?? 'checking'}</strong>
      </div>
      <div>
        <span>Ledger</span>
        <strong>{status?.event_count ?? 0} events</strong>
      </div>
      <div>
        <span>Pauses</span>
        <strong>{turn.lastPauseMs === null ? 'none' : `${turn.lastPauseMs} ms`}</strong>
      </div>
      <div>
        <span>Cuts</span>
        <strong>{turn.interruptionCount}</strong>
      </div>
    </div>

    <p class="turn-reason">{turn.reason}</p>

    {#if status && !status.has_openai_key}
      <p class="warning">Set OPENAI_API_KEY before starting a realtime session.</p>
    {/if}

    {#if error}
      <p class="error">{error}</p>
    {/if}
  </section>

  <section class="conversation" aria-label="Voice transcript">
    {#each lines as line}
      <article class={line.speaker}>
        <span>{line.speaker}</span>
        <p>{line.text}</p>
      </article>
    {/each}
  </section>
</main>
