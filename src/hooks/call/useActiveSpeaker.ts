import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ParticipantInfo, PeerView } from "../../services/webrtc/MeshClient";

interface SpeakerVoice { speaking: boolean; startedAt: number | null }
interface Selection { id: string; startedAt: number; selectedAt: number }
const MIN_DISPLAY_MS = 800;

/** 카드가 이미 측정하는 음성 상태를 모은다. 분석 결과나 추가 오디오 분석기는 사용하지 않는다. */
export function useActiveSpeaker(self: ParticipantInfo | null, peers: PeerView[]) {
  const ids = useMemo(() => new Set([...(self ? [self.id] : []), ...peers.map((peer) => peer.info.id)]), [self, peers]);
  const liveIds = useRef(ids);
  liveIds.current = ids;
  const [voices, setVoices] = useState<Record<string, SpeakerVoice>>({});
  const [selection, setSelection] = useState<Selection | null>(null);
  const onVoiceChange = useCallback((id: string, speaking: boolean, startedAt: number | null) => {
    if (!liveIds.current.has(id)) return;
    setVoices((previous) => {
      const voice = { speaking, startedAt: startedAt ?? previous[id]?.startedAt ?? null };
      if (previous[id]?.speaking === voice.speaking && previous[id]?.startedAt === voice.startedAt) return previous;
      return { ...previous, [id]: voice };
    });
  }, []);

  useEffect(() => {
    setVoices((previous) => Object.keys(previous).some((id) => !ids.has(id))
      ? Object.fromEntries(Object.entries(previous).filter(([id]) => ids.has(id))) : previous);
  }, [ids]);

  let candidate: { id: string; startedAt: number } | null = null;
  for (const id of ids) {
    const startedAt = voices[id]?.startedAt;
    if (startedAt != null && (!candidate || startedAt > candidate.startedAt)) candidate = { id, startedAt };
  }
  const candidateId = candidate?.id;
  const candidateStart = candidate?.startedAt;
  const selectedIsPresent = selection !== null && ids.has(selection.id);
  useEffect(() => {
    if (candidateId === undefined || candidateStart === undefined) {
      if (!selectedIsPresent) setSelection(null);
      return;
    }
    if (selectedIsPresent && selection && selection.startedAt >= candidateStart) return;
    const choose = () => setSelection({ id: candidateId, startedAt: candidateStart, selectedAt: performance.now() });
    const remaining = selectedIsPresent && selection ? MIN_DISPLAY_MS - (performance.now() - selection.selectedAt) : 0;
    if (remaining <= 0) { choose(); return; }
    const timer = window.setTimeout(choose, remaining);
    return () => clearTimeout(timer);
  }, [candidateId, candidateStart, selectedIsPresent, selection]);

  const id = selectedIsPresent ? selection!.id : candidateId ?? peers[0]?.info.id ?? self?.id ?? null;
  return { id, speaking: id !== null && !!voices[id]?.speaking, onVoiceChange };
}
