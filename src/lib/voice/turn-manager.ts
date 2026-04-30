export type TurnPhase =
  | 'idle'
  | 'listening'
  | 'human_speaking'
  | 'human_paused'
  | 'human_turn_complete'
  | 'synapse_thinking'
  | 'synapse_speaking'
  | 'interrupted';

export type TurnSignal =
  | 'session_started'
  | 'session_stopped'
  | 'human_speech_started'
  | 'human_speech_stopped'
  | 'human_transcript_completed'
  | 'response_started'
  | 'response_speech_started'
  | 'response_done'
  | 'interruption';

export type TurnSnapshot = {
  phase: TurnPhase;
  humanTurnStartedAt: number | null;
  humanLastSpeechAt: number | null;
  synapseStartedAt: number | null;
  lastPauseMs: number | null;
  interruptionCount: number;
  turnCount: number;
  shouldWait: boolean;
  reason: string;
};

const now = () => Date.now();

export class TurnManager {
  private snapshot: TurnSnapshot = {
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

  get current() {
    return { ...this.snapshot };
  }

  apply(signal: TurnSignal, metadata: Record<string, unknown> = {}) {
    const previous = this.snapshot.phase;
    const stamp = now();

    switch (signal) {
      case 'session_started':
        this.patch({
          phase: 'listening',
          shouldWait: true,
          reason: 'session connected; waiting for human speech'
        });
        break;
      case 'session_stopped':
        this.patch({
          phase: 'idle',
          humanTurnStartedAt: null,
          humanLastSpeechAt: null,
          synapseStartedAt: null,
          lastPauseMs: null,
          shouldWait: true,
          reason: 'session stopped'
        });
        break;
      case 'human_speech_started':
        this.patch({
          phase: this.snapshot.phase === 'synapse_speaking' ? 'interrupted' : 'human_speaking',
          humanTurnStartedAt: this.snapshot.humanTurnStartedAt ?? stamp,
          humanLastSpeechAt: stamp,
          synapseStartedAt: null,
          shouldWait: true,
          reason:
            this.snapshot.phase === 'synapse_speaking'
              ? 'human interrupted Synapse; stop and listen'
              : 'human is speaking'
        });
        if (previous === 'synapse_speaking') {
          this.snapshot.interruptionCount += 1;
        }
        break;
      case 'human_speech_stopped': {
        const pauseMs = this.snapshot.humanLastSpeechAt ? stamp - this.snapshot.humanLastSpeechAt : null;
        this.patch({
          phase: 'human_paused',
          lastPauseMs: pauseMs,
          shouldWait: true,
          reason: this.pauseReason(pauseMs)
        });
        break;
      }
      case 'human_transcript_completed':
        this.patch({
          phase: 'human_turn_complete',
          lastPauseMs:
            this.snapshot.humanLastSpeechAt === null ? null : stamp - this.snapshot.humanLastSpeechAt,
          shouldWait: false,
          reason: 'semantic transcript completed by realtime model'
        });
        break;
      case 'response_started':
        this.patch({
          phase: 'synapse_thinking',
          synapseStartedAt: stamp,
          humanTurnStartedAt: null,
          humanLastSpeechAt: null,
          shouldWait: false,
          reason: 'response has started'
        });
        break;
      case 'response_speech_started':
        this.patch({
          phase: 'synapse_speaking',
          synapseStartedAt: this.snapshot.synapseStartedAt ?? stamp,
          shouldWait: false,
          reason: 'Synapse is speaking'
        });
        break;
      case 'response_done':
        this.patch({
          phase: 'listening',
          synapseStartedAt: null,
          lastPauseMs: null,
          turnCount: this.snapshot.turnCount + 1,
          shouldWait: true,
          reason: 'response done; listening again'
        });
        break;
      case 'interruption':
        this.patch({
          phase: 'interrupted',
          interruptionCount: this.snapshot.interruptionCount + 1,
          shouldWait: true,
          reason: String(metadata.reason ?? 'interruption detected')
        });
        break;
    }

    return {
      previous,
      current: this.current,
      changed: previous !== this.snapshot.phase
    };
  }

  private patch(next: Partial<TurnSnapshot>) {
    this.snapshot = { ...this.snapshot, ...next };
  }

  private pauseReason(pauseMs: number | null) {
    if (pauseMs === null) {
      return 'speech stopped; waiting for semantic completion';
    }
    if (pauseMs < 500) {
      return 'short breath; keep waiting';
    }
    if (pauseMs < 1500) {
      return 'brief pause; wait unless semantic completion arrives';
    }
    if (pauseMs < 3000) {
      return 'longer pause; waiting for semantic confidence';
    }
    return 'extended pause; ready for a soft response if semantic completion arrives';
  }
}
