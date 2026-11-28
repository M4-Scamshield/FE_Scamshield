import { useEffect, useState } from "react";

let sharedContext: AudioContext | null = null;
let monitors = 0;

export interface VoiceState {
  speaking: boolean;
  level: number;
  /** 짧은 소음을 제외하고 250ms 이상 소리가 이어진 발화의 시작 시각. */
  startedAt: number | null;
}
const SILENT: VoiceState = { speaking: false, level: 0, startedAt: null };

/** 실제 입력 음량으로 발화를 감지하고, 짧은 말 사이의 공백은 이어서 표시한다. */
export function useSpeaking(stream: MediaStream | null): VoiceState {
  const [voice, setVoice] = useState<VoiceState>(SILENT);

  useEffect(() => {
    setVoice(SILENT);
    if (!stream || !stream.getAudioTracks().some((track) => track.readyState === "live")) return;

    const context = sharedContext ??= new AudioContext();
    monitors += 1;
    void context.resume().catch(() => {});
    const source = context.createMediaStreamSource(stream);
    const analyser = context.createAnalyser();
    analyser.fftSize = 1024;
    source.connect(analyser);
    const samples = new Float32Array(analyser.fftSize);
    let active = false;
    let displayedLevel = 0;
    let lastVoiceAt = -Infinity;
    let lastSampleAt = -Infinity;
    let candidateSince: number | null = null;
    let startedAt: number | null = null;
    let reportedStart: number | null = null;
    let frame = 0;

    const sample = (now: number) => {
      frame = requestAnimationFrame(sample);
      if (now - lastSampleAt < 50) return;
      lastSampleAt = now;
      analyser.getFloatTimeDomainData(samples);
      let energy = 0;
      for (const value of samples) energy += value * value;
      const level = Math.sqrt(energy / samples.length);
      const hasLiveAudio = stream.getAudioTracks().some((track) => track.readyState === "live" && track.enabled && !track.muted);
      const audible = hasLiveAudio && level >= (active ? 0.012 : 0.02);
      if (audible) {
        lastVoiceAt = now;
        candidateSince ??= now;
        if (startedAt === null && now - candidateSince >= 250) startedAt = candidateSince;
      } else {
        candidateSince = null;
      }
      const next = hasLiveAudio && now - lastVoiceAt < 250;
      if (!next) startedAt = null;
      // 작은 목소리도 보이도록 증폭하되, 밝기는 매번 측정한 음량에 맞춘다.
      const strength = next ? Math.round(Math.min(1, Math.sqrt(Math.max(0, level - 0.006) / 0.1)) * 20) / 20 : 0;
      if (next !== active || strength !== displayedLevel || startedAt !== reportedStart) {
        active = next;
        displayedLevel = strength;
        reportedStart = startedAt;
        setVoice({ speaking: next, level: strength, startedAt });
      }
    };
    frame = requestAnimationFrame(sample);

    return () => {
      cancelAnimationFrame(frame);
      source.disconnect();
      analyser.disconnect();
      monitors -= 1;
      if (monitors === 0) {
        sharedContext = null;
        void context.close().catch(() => {});
      }
    };
  }, [stream]);

  return stream !== null ? voice : SILENT;
}
