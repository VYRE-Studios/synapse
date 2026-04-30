import { invoke } from '@tauri-apps/api/core';
import { TurnManager, type TurnSignal, type TurnSnapshot } from './turn-manager';

type RealtimeSession = {
  client_secret: string;
  model: string;
  voice: string;
  expires_at: number | null;
};

type SynapseEvent = {
  id: string;
  timestamp: string;
  kind: string;
  source: string;
  payload: Record<string, unknown>;
};

export type VoiceState =
  | 'idle'
  | 'requesting_session'
  | 'connecting'
  | 'listening'
  | 'speaking'
  | 'error';

export type VoiceRuntimeEvents = {
  onState?: (state: VoiceState) => void;
  onTranscript?: (speaker: 'human' | 'synapse', text: string) => void;
  onTurn?: (snapshot: TurnSnapshot) => void;
  onEvent?: (event: unknown) => void;
  onError?: (message: string) => void;
  onLedgerEvent?: (event: SynapseEvent) => void;
};

const realtimeUrl = 'https://api.openai.com/v1/realtime';

export class SynapseRealtimeVoice {
  private peer?: RTCPeerConnection;
  private channel?: RTCDataChannel;
  private localStream?: MediaStream;
  private remoteAudio?: HTMLAudioElement;
  private events: VoiceRuntimeEvents;
  private state: VoiceState = 'idle';
  private turn = new TurnManager();
  private responseTranscript = '';

  constructor(events: VoiceRuntimeEvents = {}) {
    this.events = events;
  }

  get currentState() {
    return this.state;
  }

  async start(instructions: string) {
    if (this.state !== 'idle' && this.state !== 'error') {
      return;
    }

    try {
      this.setState('requesting_session');
      await this.log('voice.session.requested', { instructions_length: instructions.length });

      const session = await invoke<RealtimeSession>('create_realtime_session', {
        request: { instructions }
      });

      this.setState('connecting');
      this.peer = new RTCPeerConnection();
      this.channel = this.peer.createDataChannel('oai-events');
      this.channel.onmessage = (message) => this.handleRealtimeEvent(message.data);

      this.localStream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true
        }
      });

      for (const track of this.localStream.getTracks()) {
        this.peer.addTrack(track, this.localStream);
      }

      this.remoteAudio = new Audio();
      this.remoteAudio.autoplay = true;
      this.peer.ontrack = (event) => {
        if (!this.remoteAudio) {
          return;
        }
        this.remoteAudio.srcObject = event.streams[0];
      };

      const offer = await this.peer.createOffer();
      await this.peer.setLocalDescription(offer);

      const answer = await fetch(`${realtimeUrl}?model=${encodeURIComponent(session.model)}`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${session.client_secret}`,
          'Content-Type': 'application/sdp'
        },
        body: offer.sdp
      });

      if (!answer.ok) {
        throw new Error(`Realtime SDP exchange failed with ${answer.status}: ${await answer.text()}`);
      }

      await this.peer.setRemoteDescription({
        type: 'answer',
        sdp: await answer.text()
      });

      this.setState('listening');
      await this.applyTurn('session_started');
      await this.log('voice.session.connected', {
        model: session.model,
        voice: session.voice,
        expires_at: session.expires_at
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.setState('error');
      this.events.onError?.(message);
      await this.log('voice.session.error', { message });
    }
  }

  async stop() {
    this.channel?.close();
    this.peer?.close();
    this.localStream?.getTracks().forEach((track) => track.stop());
    this.remoteAudio?.pause();

    this.channel = undefined;
    this.peer = undefined;
    this.localStream = undefined;
    this.remoteAudio = undefined;

    this.setState('idle');
    await this.applyTurn('session_stopped');
    await this.log('voice.session.stopped', {});
  }

  sendClientEvent(type: string, payload: Record<string, unknown> = {}) {
    if (!this.channel || this.channel.readyState !== 'open') {
      return;
    }
    this.channel.send(JSON.stringify({ type, ...payload }));
  }

  private handleRealtimeEvent(raw: string) {
    let event: Record<string, unknown>;
    try {
      event = JSON.parse(raw) as Record<string, unknown>;
    } catch {
      this.events.onEvent?.(raw);
      return;
    }

    this.events.onEvent?.(event);

    const type = String(event.type ?? '');
    if (type.includes('input_audio_buffer.speech_started')) {
      this.setState('listening');
      void this.applyTurn('human_speech_started');
    }
    if (type.includes('input_audio_buffer.speech_stopped')) {
      void this.applyTurn('human_speech_stopped');
    }
    if (type === 'response.created' || type === 'response.output_item.added') {
      void this.applyTurn('response_started');
    }
    if (type.includes('response.audio.delta')) {
      this.setState('speaking');
      void this.applyTurn('response_speech_started');
    }
    if (type.includes('response.done')) {
      this.setState('listening');
      void this.applyTurn('response_done');
    }

    this.captureCompletedTranscript(event, type);
  }

  private extractTranscript(event: Record<string, unknown>) {
    const direct = event.transcript;
    if (typeof direct === 'string' && direct.trim()) {
      return direct.trim();
    }

    const delta = event.delta;
    if (typeof delta === 'string' && delta.trim()) {
      return delta.trim();
    }

    return null;
  }

  private captureCompletedTranscript(event: Record<string, unknown>, type: string) {
    if (type.includes('input_audio_transcription.completed')) {
      const transcript = this.extractTranscript(event);
      if (transcript) {
        this.events.onTranscript?.('human', transcript);
        void this.logTranscript('human', transcript, type);
        void this.applyTurn('human_transcript_completed', { transcript_length: transcript.length });
      }
      return;
    }

    if (type.includes('response.audio_transcript.delta')) {
      const delta = this.extractTranscript(event);
      if (delta) {
        this.responseTranscript += delta;
      }
      return;
    }

    if (type.includes('response.audio_transcript.done')) {
      const transcript = this.extractTranscript(event) ?? this.responseTranscript.trim();
      this.responseTranscript = '';
      if (transcript) {
        this.events.onTranscript?.('synapse', transcript);
        void this.logTranscript('synapse', transcript, type);
      }
    }
  }

  private setState(state: VoiceState) {
    this.state = state;
    this.events.onState?.(state);
  }

  private async log(kind: string, payload: Record<string, unknown>) {
    try {
      const event = await invoke<SynapseEvent>('append_event', {
        request: {
          kind,
          source: 'synapse.voice',
          payload
        }
      });
      this.events.onLedgerEvent?.(event);
    } catch {
      // Voice should remain usable even if the local ledger temporarily fails.
    }
  }

  private async applyTurn(signal: TurnSignal, metadata: Record<string, unknown> = {}) {
    const result = this.turn.apply(signal, metadata);
    this.events.onTurn?.(result.current);

    if (!result.changed) {
      return;
    }

    await this.log('voice.turn.transition', {
      signal,
      previous_phase: result.previous,
      current_phase: result.current.phase,
      should_wait: result.current.shouldWait,
      reason: result.current.reason,
      last_pause_ms: result.current.lastPauseMs,
      interruption_count: result.current.interruptionCount,
      turn_count: result.current.turnCount
    });
  }

  private async logTranscript(speaker: 'human' | 'synapse', text: string, realtimeEventType: string) {
    await this.log('voice.transcript.recorded', {
      speaker,
      text,
      realtime_event_type: realtimeEventType,
      char_count: text.length
    });
  }
}
